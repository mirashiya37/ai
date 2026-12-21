import * as fs from 'node:fs';
import * as path from 'node:path';
import type { z } from 'zod';
import {
	CORE_SECRET_KEYS,
	formatConfigValidationError,
	normalizeEnvValue,
} from './helpers.js';

export class ConfigValidationError extends Error {
	public readonly issues: readonly z.core.$ZodIssue[];

	constructor(message: string, issues: readonly z.core.$ZodIssue[]) {
		super(message);
		this.name = 'ConfigValidationError';
		this.issues = issues;
	}
}

export interface LoadConfigOptions {
	/** 環境変数ソース(既定: process.env) */
	env?: Readonly<Record<string, string | undefined>> | undefined;
	/** フォールバック用 config.json のパス(省略時は baseDir/config.json) */
	configJsonPath?: string | null | undefined;
	/** 相対パスの基準ディレクトリ(既定: process.cwd()) */
	baseDir?: string | undefined;
	/** エラー時に値を秘匿するキー集合 */
	secretKeys?: ReadonlySet<string> | undefined;
}

function readConfigJsonIfExists(filePath: string): Record<string, unknown> {
	if (!fs.existsSync(filePath)) return {};
	let rawText: string;
	try {
		rawText = fs.readFileSync(filePath, 'utf-8');
	} catch (err) {
		const code = (err as NodeJS.ErrnoException)?.code ?? 'UNKNOWN';
		throw new Error(`Failed to read config.json (${filePath}): ${code}`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch {
		throw new Error(`Failed to parse config.json (${filePath}): invalid JSON`);
	}
	if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error(`Invalid config.json (${filePath}): root must be a JSON object`);
	}
	// 現行互換のため、config.json 内の null 値は未設定(undefined)として扱う
	const cleaned: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
		if (v !== null) {
			cleaned[k] = v;
		}
	}
	return cleaned;
}

/**
 * 環境変数 > config.json(存在時のみ) > Zod 既定値 の優先順位で設定を読み込み検証する。
 * 環境変数が空文字・空白のみの場合は未設定とみなし、config.json や既定値を上書きしない。
 */
export function loadMergedConfig<TSchema extends z.ZodType>(
	schema: TSchema,
	envMap: Readonly<Record<string, string>>,
	options: LoadConfigOptions = {},
): z.infer<TSchema> {
	const baseDir = options.baseDir ?? process.cwd();
	const env = options.env ?? process.env;
	const jsonPath =
		options.configJsonPath === null
			? null
			: path.resolve(baseDir, options.configJsonPath ?? 'config.json');

	const merged: Record<string, unknown> = jsonPath ? readConfigJsonIfExists(jsonPath) : {};

	for (const [envKey, configKey] of Object.entries(envMap)) {
		const normalized = normalizeEnvValue(env[envKey]);
		if (normalized !== undefined) {
			merged[configKey] = normalized;
		}
	}

	const result = schema.safeParse(merged);
	if (!result.success) {
		const msg = formatConfigValidationError(result.error, options.secretKeys ?? CORE_SECRET_KEYS);
		throw new ConfigValidationError(msg, result.error.issues);
	}

	return result.data;
}
