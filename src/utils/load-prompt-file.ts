import * as fs from 'node:fs';
import * as path from 'node:path';
import log from '@/utils/log.js';

export const MAX_PROMPT_FILE_BYTES = 100 * 1024;

export type ResolvePromptOptions = {
	/** ログに出す設定項目名(例: 'promptFile') */
	label?: string;
	/** 相対パスの基準ディレクトリ(既定: process.cwd()) */
	baseDir?: string;
	/** 読み込むファイルサイズの上限バイト数(既定: 100KB) */
	maxBytes?: number;
	/** 警告ログ出力関数(既定: log) */
	logger?: (msg: string) => void;
};

/**
 * 設定されたプロンプトファイルからテキストを読み込む。
 * ファイル未指定・読み込み失敗・サイズ超過・空ファイルのときは fallback を返す。
 */
export function resolvePromptFromFile(
	filePath: unknown,
	fallback: string | undefined,
	options: ResolvePromptOptions = {},
): string | undefined {
	const label = options.label ?? 'promptFile';
	const maxBytes = options.maxBytes ?? MAX_PROMPT_FILE_BYTES;
	const logger = options.logger ?? log;

	if (filePath == null) return fallback;
	if (typeof filePath !== 'string') {
		logger(`[config] ${label} is not a string; falling back`);
		return fallback;
	}

	const trimmedPath = filePath.trim();
	if (trimmedPath === '') return fallback;

	const resolvedPath = path.resolve(options.baseDir ?? process.cwd(), trimmedPath);
	let content: string;
	try {
		const stat = fs.statSync(resolvedPath);
		if (stat.isFile() && stat.size > maxBytes) {
			logger(`[config] ${label} (${trimmedPath}) exceeds ${maxBytes} bytes; falling back`);
			return fallback;
		}
		content = fs.readFileSync(resolvedPath, 'utf-8');
	} catch (err) {
		const code = (err as NodeJS.ErrnoException)?.code ?? 'UNKNOWN';
		logger(`[config] Failed to read ${label} (${trimmedPath}): ${code}; falling back`);
		return fallback;
	}

	const trimmedContent = content.replace(/^\uFEFF/, '').trim();
	if (trimmedContent === '') {
		logger(`[config] ${label} (${trimmedPath}) is empty; falling back`);
		return fallback;
	}

	return trimmedContent;
}
