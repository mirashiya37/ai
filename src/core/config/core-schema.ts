import { z } from 'zod';
import { normalizeEnvValue } from './helpers.js';

const optionalNonEmptyString = z.preprocess(
	(val) => (typeof val === 'string' ? normalizeEnvValue(val) : val),
	z.string().min(1).optional(),
);

/**
 * Core 層が最低限必要とする設定スキーマ。
 * Builtin / Extensions 固有の設定はここに含めず、上位(src/v2-config.ts)で合成する。
 */
export const coreConfigBaseSchema = z.object({
	host: z.preprocess(
		(val) => (typeof val === 'string' ? val.trim() : val),
		z
			.url({
				protocol: /^https?$/,
				error: 'host (AI_HOST) must be a valid URL starting with http:// or https://',
			})
			.transform((url) => url.replace(/\/+$/, '')),
	),
	i: z.string({ error: 'i (AI_TOKEN) is required' }).trim().min(1, { error: 'i (AI_TOKEN) must not be empty' }),
	master: optionalNonEmptyString,
	serverName: z.preprocess(
		(val) => (typeof val === 'string' ? normalizeEnvValue(val) : val),
		z.string().min(1).default('このサーバー'),
	),
	memoryDir: z.preprocess(
		(val) => (typeof val === 'string' ? normalizeEnvValue(val) : val),
		z.string().min(1).default('data'),
	),
	sudachi: z.preprocess(
		(val) => (typeof val === 'string' ? normalizeEnvValue(val) : val),
		z.string().min(1).default('sudachipy'),
	),
});

export type CoreConfigRaw = z.infer<typeof coreConfigBaseSchema>;

export type CoreConfig = CoreConfigRaw & {
	wsUrl: string;
	apiUrl: string;
};

export function attachDerivedUrls<T extends { host: string }>(config: T): T & { wsUrl: string; apiUrl: string } {
	return {
		...config,
		wsUrl: config.host.replace(/^http/, 'ws'),
		apiUrl: `${config.host}/api`,
	};
}

export const CORE_ENV_MAP: Readonly<Record<string, keyof CoreConfigRaw>> = {
	AI_HOST: 'host',
	AI_TOKEN: 'i',
	AI_MASTER: 'master',
	AI_SERVER_NAME: 'serverName',
	AI_DATA_DIR: 'memoryDir',
	AI_SUDACHI_CMD: 'sudachi',
};
