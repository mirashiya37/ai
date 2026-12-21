import * as fs from 'node:fs';
import * as path from 'node:path';
import type { z } from 'zod';
import type { LogFn } from '../types/common.js';

export const MAX_PROMPT_FILE_BYTES = 100 * 1024;

export const INVALID_BOOLEAN_SENTINEL = Symbol.for('invalid-boolean');
export const INVALID_NUMBER_SENTINEL = Symbol.for('invalid-number');
export const INVALID_STRING_ARRAY_SENTINEL = Symbol.for('invalid-string-array');

/**
 * Core 層が知るべき秘密キーのみを定義する。
 * Builtin / Extensions の秘密キーは上位層(src/v2-config.ts)から secretKeys オプションで渡す。
 */
export const CORE_SECRET_KEYS: ReadonlySet<string> = new Set<string>(['i', 'AI_TOKEN']);

/**
 * 環境変数の空文字・空白のみを「未設定(undefined)」として正規化する。
 */
export function normalizeEnvValue(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	return trimmed === '' ? undefined : trimmed;
}

/**
 * Boolean 値を厳格に解釈する(z.coerce.boolean() は "false" を true にするため使用しない)。
 * 受理値: boolean、または文字列の true / false / 1 / 0 (大小文字無視・前後空白トリム)。
 */
export function parseStrictBoolean(value: unknown): boolean | undefined | symbol {
	if (value === undefined || value === null) return undefined;
	if (typeof value === 'boolean') return value;
	if (typeof value === 'string') {
		const lower = value.trim().toLowerCase();
		if (lower === '') return undefined;
		if (lower === 'true' || lower === '1') return true;
		if (lower === 'false' || lower === '0') return false;
	}
	return INVALID_BOOLEAN_SENTINEL;
}

export function isInvalidBoolean(value: unknown): boolean {
	return value === INVALID_BOOLEAN_SENTINEL;
}

/**
 * 数値または数値文字列を有限数へ変換する。空文字・null は undefined。
 */
export function parseNumericInput(value: unknown): number | undefined | symbol {
	if (value === undefined || value === null) return undefined;
	if (typeof value === 'number') {
		return Number.isFinite(value) ? value : INVALID_NUMBER_SENTINEL;
	}
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (trimmed === '') return undefined;
		const parsed = Number(trimmed);
		return Number.isFinite(parsed) ? parsed : INVALID_NUMBER_SENTINEL;
	}
	return INVALID_NUMBER_SENTINEL;
}

/**
 * 0〜1 の確率値をパースする。現行仕様どおり、パース失敗や範囲外は fallback を返す。
 */
export function parseRateWithFallback(value: unknown, fallback: number): number {
	const parsed = parseNumericInput(value);
	if (typeof parsed !== 'number') return fallback;
	if (parsed < 0 || parsed > 1) return fallback;
	return parsed;
}

/**
 * 文字列配列をパースする。
 * 環境変数(カンマ区切り文字列)と config.json(string[]) の両方を受理し、前後空白トリム・空要素除外する。
 */
export function parseStringArrayInput(value: unknown): string[] | undefined | symbol {
	if (value === undefined || value === null) return undefined;
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (trimmed === '') return [];
		return trimmed
			.split(',')
			.map((item) => item.trim())
			.filter((item) => item.length > 0);
	}
	if (Array.isArray(value)) {
		if (!value.every((item) => typeof item === 'string')) {
			return INVALID_STRING_ARRAY_SENTINEL;
		}
		return value.map((item) => item.trim()).filter((item) => item.length > 0);
	}
	return INVALID_STRING_ARRAY_SENTINEL;
}

/**
 * ZodError を人間が読める安全な文字列へ整形する。
 * 秘密キーの入力値は一切出力せず、パスと理由のみを表示する。
 */
export function formatConfigValidationError(
	error: z.ZodError,
	secretKeys: ReadonlySet<string> = CORE_SECRET_KEYS,
): string {
	const lines = error.issues.map((issue) => {
		const field = issue.path.length > 0 ? issue.path.join('.') : '(root)';
		const isSecret = issue.path.some((seg) => secretKeys.has(String(seg)));
		const message = isSecret ? 'invalid or missing secret value (value redacted)' : issue.message;
		return `  - ${field}: ${message}`;
	});
	return `Invalid configuration:\n${lines.join('\n')}`;
}

export interface ResolvePromptOptions {
	label?: string | undefined;
	baseDir?: string | undefined;
	maxBytes?: number | undefined;
	logger?: LogFn | undefined;
}

/**
 * 設定されたプロンプトファイルからテキストを読み込む(現行 load-prompt-file.ts と完全互換)。
 * ファイル未指定・読み込み失敗・サイズ超過・空ファイルのときは fallback を返す。
 */
export function resolvePromptFromFile(
	filePath: unknown,
	fallback: string | undefined,
	options: ResolvePromptOptions = {},
): string | undefined {
	const label = options.label ?? 'promptFile';
	const maxBytes = options.maxBytes ?? MAX_PROMPT_FILE_BYTES;
	const logger = options.logger ?? ((msg: string) => console.warn(msg));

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
