import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { LogFn } from '../types/common.js';

/** IPADIC 互換トークン列: [表層形, 品詞, 細分類1, 細分類2, 細分類3, 活用型, 活用形, 原形, 読み?] */
export type MorphToken = string[];

export interface MorphTokenizeOptions {
	readonly priority?: 'interactive' | 'background' | undefined;
	readonly chunkSize?: number | undefined;
}

export interface MorphAnalyzerStats {
	readonly mode: 'resident' | 'oneshot';
	readonly residentAlive: boolean;
	readonly interactiveQueueLength: number;
	readonly backgroundQueueLength: number;
	readonly restartCount: number;
	readonly unexpectedExitCount: number;
}

export interface MorphAnalyzer {
	tokenize(texts: readonly string[], options?: MorphTokenizeOptions): Promise<MorphToken[][]>;
	getStats?(): MorphAnalyzerStats;
	dispose?(): void;
}

export const MORPH_MAX_TEXT_LENGTH = 5000;
const DEFAULT_CHUNK_SIZE = 100;
const DEFAULT_TIMEOUT_MS = 60_000;
const KATAKANA_READING = /^[ァ-ヶー・]+$/;

/**
 * Sudachi へ渡す前に 1 件 5000 文字へ切り詰め、改行・空白・タブを半角スペースへ正規化する。
 * (EOS 境界のズレおよび Sudachi の超長文エラーを防止)
 */
export function normalizeMorphInput(text: string): string {
	return text.slice(0, MORPH_MAX_TEXT_LENGTH).replace(/[\n\s\t]/g, ' ');
}

/**
 * Sudachi (-a) の標準出力行を IPADIC 互換トークン配列へ変換する(現行 sudachi.ts と完全一致)。
 */
export function parseSudachiLines(lines: readonly string[]): MorphToken[][] {
	const results: MorphToken[][] = [];
	let tokens: MorphToken[] = [];

	for (const line of lines) {
		if (line === 'EOS') {
			results.push(tokens);
			tokens = [];
			continue;
		}
		if (line === '') continue;

		const parts = line.split('\t');
		const surface = parts[0] ?? '';
		const pos = parts[1] ?? '';
		const dictionaryForm = parts[3] ?? '';
		const reading = parts[4];

		const isOov = line.endsWith('\t(OOV)');
		const validReading = !isOov && reading !== undefined && KATAKANA_READING.test(reading) ? reading : undefined;

		const token: MorphToken = [surface, ...pos.split(','), dictionaryForm];
		if (validReading !== undefined) token.push(validReading);
		tokens.push(token);
	}

	return results;
}

export interface SudachiMorphServiceOptions {
	command?: string | undefined;
	dict?: 'small' | 'core' | 'full' | undefined;
	mode?: 'resident' | 'oneshot' | undefined;
	timeoutMs?: number | undefined;
	defaultChunkSize?: number | undefined;
	logger?: LogFn | undefined;
}

interface PendingRequest {
	expectedEos: number;
	lines: string[];
	eosCount: number;
	timer: ReturnType<typeof setTimeout>;
	resolve: (result: MorphToken[][]) => void;
	reject: (err: Error) => void;
}

interface QueuedChunk {
	texts: readonly string[];
	onExecute: () => Promise<void>;
	onReject: (err: Error) => void;
	isCancelled: () => boolean;
}

/**
 * Sudachi (SudachiDict full) による形態素解析サービス。
 * - resident モード(既定): PYTHONUNBUFFERED=1 で単一プロセスを常駐させ、
 *   既定100件チャンク分割＋interactive 優先 / background 通常の2レーンで直列解析する
 *   (interactive が常に優先されるため、会話中の応答が大量バッチに塞がれない)。
 *   タイムアウトや異常終了時はプロセスを破棄し、次回リクエストで自動再起動する。
 *   ※常駐子プロセスがイベントループを生かし続けるため、Bot 終了時(SIGTERM 等)に必ず dispose() を呼ぶこと。
 * - oneshot モード: 現行 sudachi.ts と同じく 1 バッチごとにプロセス起動して解析する。
 */
export class SudachiMorphService implements MorphAnalyzer {
	private readonly command: string;
	private readonly dict: 'small' | 'core' | 'full';
	private readonly mode: 'resident' | 'oneshot';
	private readonly timeoutMs: number;
	private readonly defaultChunkSize: number;
	private readonly logger: LogFn;

	private child: ChildProcessWithoutNullStreams | null = null;
	private stdoutRemainder = '';
	private activeRequest: PendingRequest | null = null;
	private readonly interactiveQueue: QueuedChunk[] = [];
	private readonly backgroundQueue: QueuedChunk[] = [];
	private draining = false;
	private disposed = false;
	private hasSpawnedResident = false;
	private restartCount = 0;
	private unexpectedExitCount = 0;

	constructor(options: SudachiMorphServiceOptions = {}) {
		this.command = options.command ?? 'sudachipy';
		this.dict = options.dict ?? 'full';
		this.mode = options.mode ?? 'resident';
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.defaultChunkSize = Math.max(1, options.defaultChunkSize ?? DEFAULT_CHUNK_SIZE);
		this.logger = options.logger ?? (() => {});
	}

	async tokenize(texts: readonly string[], options?: MorphTokenizeOptions): Promise<MorphToken[][]> {
		if (texts.length === 0) return [];
		const normalized = texts.map(normalizeMorphInput);
		if (this.mode === 'oneshot') {
			return this.runOneshot(normalized);
		}
		return this.enqueueResident(normalized, options);
	}

	dispose(): void {
		const reason = new Error('SudachiMorphService disposed');
		this.disposed = true;
		const pending = [
			...this.interactiveQueue.splice(0, this.interactiveQueue.length),
			...this.backgroundQueue.splice(0, this.backgroundQueue.length),
		];
		for (const item of pending) {
			item.onReject(reason);
		}
		this.resetChild(reason);
	}

	private runOneshot(normalizedTexts: readonly string[]): Promise<MorphToken[][]> {
		const input = `${normalizedTexts.join('\n')}\n`;
		return new Promise((resolve, reject) => {
			const child = spawn(this.command, ['tokenize', '-m', 'C', '-a', '-s', this.dict], {
				timeout: this.timeoutMs,
				env: { ...process.env, PYTHONUNBUFFERED: '1' },
			});
			const chunks: Buffer[] = [];
			child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
			child.stderr.resume();
			child.stdin.on('error', () => {});
			child.on('error', reject);
			child.on('close', (code, signal) => {
				if (code === 0) {
					const lines = Buffer.concat(chunks).toString('utf8').split(/\r?\n/);
					resolve(parseSudachiLines(lines));
				} else {
					reject(new Error(`${this.command} exited with ${signal ?? `code ${code}`}`));
				}
			});
			child.stdin.end(input);
		});
	}

	private enqueueResident(
		normalizedTexts: readonly string[],
		options?: MorphTokenizeOptions,
	): Promise<MorphToken[][]> {
		if (this.disposed) {
			return Promise.reject(new Error('SudachiMorphService disposed'));
		}
		const priority = options?.priority ?? 'background';
		const chunkSize = Math.max(1, options?.chunkSize ?? this.defaultChunkSize);
		const targetQueue = priority === 'interactive' ? this.interactiveQueue : this.backgroundQueue;

		const chunks: (readonly string[])[] = [];
		for (let i = 0; i < normalizedTexts.length; i += chunkSize) {
			chunks.push(normalizedTexts.slice(i, i + chunkSize));
		}

		return new Promise<MorphToken[][]>((resolve, reject) => {
			const combined: MorphToken[][] = new Array(normalizedTexts.length);
			let remaining = chunks.length;
			let failed = false;

			const rejectOnce = (err: unknown) => {
				if (!failed) {
					failed = true;
					reject(err);
				}
			};

			for (let c = 0; c < chunks.length; c++) {
				const chunkTexts = chunks[c]!;
				const offset = c * chunkSize;
				targetQueue.push({
					texts: chunkTexts,
					isCancelled: () => failed || this.disposed,
					onReject: (err) => rejectOnce(err),
					onExecute: async () => {
						if (failed || this.disposed) return;
						try {
							const out = await this.executeResidentBatch(chunkTexts);
							if (failed || this.disposed) return;
							for (let j = 0; j < out.length; j++) {
								combined[offset + j] = out[j]!;
							}
							remaining--;
							if (remaining === 0) {
								resolve(combined);
							}
						} catch (err) {
							rejectOnce(err);
						}
					},
				});
			}

			this.drainQueue();
		});
	}

	private drainQueue(): void {
		if (this.draining) return;
		this.draining = true;

		void (async () => {
			try {
				while (this.interactiveQueue.length > 0 || this.backgroundQueue.length > 0) {
					const next = this.interactiveQueue.shift() ?? this.backgroundQueue.shift();
					if (!next || next.isCancelled()) continue;
					await next.onExecute();
				}
			} finally {
				this.draining = false;
				if (this.interactiveQueue.length > 0 || this.backgroundQueue.length > 0) {
					this.drainQueue();
				}
			}
		})();
	}

	getStats(): MorphAnalyzerStats {
		return {
			mode: this.mode,
			residentAlive: this.child !== null && !this.child.killed && this.child.exitCode === null,
			interactiveQueueLength: this.interactiveQueue.length,
			backgroundQueueLength: this.backgroundQueue.length,
			restartCount: this.restartCount,
			unexpectedExitCount: this.unexpectedExitCount,
		};
	}

	private ensureResidentChild(): ChildProcessWithoutNullStreams {
		if (this.child && !this.child.killed && this.child.exitCode === null) {
			return this.child;
		}
		if (this.hasSpawnedResident) {
			this.restartCount++;
		}
		this.hasSpawnedResident = true;
		this.stdoutRemainder = '';
		const child = spawn(this.command, ['tokenize', '-m', 'C', '-a', '-s', this.dict], {
			env: { ...process.env, PYTHONUNBUFFERED: '1' },
		});
		this.child = child;
		child.stderr.resume();
		child.stdin.on('error', () => {});
		// チャンク境界で UTF-8 マルチバイト文字が分割されても U+FFFD に化けないよう StringDecoder を有効化
		child.stdout.setEncoding('utf8');

		child.stdout.on('data', (chunk: string | Buffer) => {
			if (this.child !== child) return;
			this.handleStdoutChunk(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
		});

		child.on('error', (err) => {
			if (this.child !== child) return;
			if (!this.disposed) {
				this.unexpectedExitCount++;
				this.logger(`[morph] Resident Sudachi error: ${String(err)}`);
			}
			this.resetChild(err);
		});

		child.on('close', (code, signal) => {
			if (this.child !== child) return;
			if (!this.disposed) {
				this.unexpectedExitCount++;
				this.logger(`[morph] Resident Sudachi exited unexpectedly with ${signal ?? `code ${code}`}`);
			}
			this.resetChild(new Error(`${this.command} exited unexpectedly with ${signal ?? `code ${code}`}`));
		});

		return child;
	}

	private handleStdoutChunk(text: string): void {
		const combined = this.stdoutRemainder + text;
		const lines = combined.split(/\r?\n/);
		this.stdoutRemainder = lines.pop() ?? '';

		const req = this.activeRequest;
		if (!req) return;

		for (const line of lines) {
			req.lines.push(line);
			if (line === 'EOS') {
				req.eosCount++;
				if (req.eosCount >= req.expectedEos) {
					clearTimeout(req.timer);
					this.activeRequest = null;
					req.resolve(parseSudachiLines(req.lines));
					return;
				}
			}
		}
	}

	private executeResidentBatch(normalizedTexts: readonly string[]): Promise<MorphToken[][]> {
		const child = this.ensureResidentChild();
		const input = `${normalizedTexts.join('\n')}\n`;

		return new Promise<MorphToken[][]>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.logger(`[morph] Resident Sudachi timed out after ${this.timeoutMs}ms; restarting`);
				this.resetChild(new Error(`${this.command} timed out after ${this.timeoutMs}ms`));
			}, this.timeoutMs);

			this.activeRequest = {
				expectedEos: normalizedTexts.length,
				lines: [],
				eosCount: 0,
				timer,
				resolve,
				reject,
			};

			child.stdin.write(input, 'utf8', (err) => {
				if (err && this.activeRequest) {
					this.resetChild(err);
				}
			});
		});
	}

	private resetChild(reason: Error): void {
		const req = this.activeRequest;
		this.activeRequest = null;
		if (req) {
			clearTimeout(req.timer);
			req.reject(reason);
		}
		const child = this.child;
		this.child = null;
		this.stdoutRemainder = '';
		if (child) {
			try {
				child.kill('SIGTERM');
			} catch {
				// ignore kill errors
			}
		}
	}
}
