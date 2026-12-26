import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { LogFn } from '../types/common.js';

/** IPADIC 互換トークン列: [表層形, 品詞, 細分類1, 細分類2, 細分類3, 活用型, 活用形, 原形, 読み?] */
export type MorphToken = string[];

export interface MorphAnalyzer {
	tokenize(texts: readonly string[]): Promise<MorphToken[][]>;
	dispose?(): void;
}

export const MORPH_MAX_TEXT_LENGTH = 5000;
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
	logger?: LogFn | undefined;
	spawnFn?: typeof spawn | undefined;
}

interface PendingRequest {
	expectedEos: number;
	lines: string[];
	eosCount: number;
	timer: ReturnType<typeof setTimeout>;
	resolve: (result: MorphToken[][]) => void;
	reject: (err: Error) => void;
}

/**
 * Sudachi (SudachiDict full) による形態素解析サービス。
 * - resident モード(既定): PYTHONUNBUFFERED=1 で単一プロセスを常駐させ、排他キューで直列解析する。
 *   タイムアウトや異常終了時はプロセスを破棄し、次回リクエストで自動再起動する。
 *   ※常駐子プロセスがイベントループを生かし続けるため、Bot 終了時(SIGTERM 等)に必ず dispose() を呼ぶこと。
 * - oneshot モード: 現行 sudachi.ts と同じく 1 バッチごとにプロセス起動して解析する。
 */
export class SudachiMorphService implements MorphAnalyzer {
	private readonly command: string;
	private readonly dict: 'small' | 'core' | 'full';
	private readonly mode: 'resident' | 'oneshot';
	private readonly timeoutMs: number;
	private readonly logger: LogFn;
	private readonly spawnFn: typeof spawn;

	private child: ChildProcessWithoutNullStreams | null = null;
	private stdoutRemainder = '';
	private activeRequest: PendingRequest | null = null;
	private queue: Promise<void> = Promise.resolve();

	constructor(options: SudachiMorphServiceOptions = {}) {
		this.command = options.command ?? 'sudachipy';
		this.dict = options.dict ?? 'full';
		this.mode = options.mode ?? 'resident';
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.logger = options.logger ?? (() => {});
		this.spawnFn = options.spawnFn ?? spawn;
	}

	async tokenize(texts: readonly string[]): Promise<MorphToken[][]> {
		if (texts.length === 0) return [];
		const normalized = texts.map(normalizeMorphInput);
		if (this.mode === 'oneshot') {
			return this.runOneshot(normalized);
		}
		return this.enqueueResident(normalized);
	}

	dispose(): void {
		this.resetChild(new Error('SudachiMorphService disposed'));
	}

	private runOneshot(normalizedTexts: readonly string[]): Promise<MorphToken[][]> {
		const input = `${normalizedTexts.join('\n')}\n`;
		return new Promise((resolve, reject) => {
			const child = this.spawnFn(this.command, ['tokenize', '-m', 'C', '-a', '-s', this.dict], {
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

	private enqueueResident(normalizedTexts: readonly string[]): Promise<MorphToken[][]> {
		let resolveOuter!: (val: MorphToken[][]) => void;
		let rejectOuter!: (err: unknown) => void;
		const resultPromise = new Promise<MorphToken[][]>((res, rej) => {
			resolveOuter = res;
			rejectOuter = rej;
		});

		this.queue = this.queue
			.catch(() => {})
			.then(async () => {
				try {
					const out = await this.executeResidentBatch(normalizedTexts);
					resolveOuter(out);
				} catch (err) {
					rejectOuter(err);
				}
			});

		return resultPromise;
	}

	private ensureResidentChild(): ChildProcessWithoutNullStreams {
		if (this.child && !this.child.killed && this.child.exitCode === null) {
			return this.child;
		}
		this.stdoutRemainder = '';
		const child = this.spawnFn(this.command, ['tokenize', '-m', 'C', '-a', '-s', this.dict], {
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
			this.resetChild(err);
		});

		child.on('close', (code, signal) => {
			if (this.child !== child) return;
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
