import type { CoreConfig } from '../../core/index.js';

/**
 * Builtin 標準モジュールが参照する設定項目。
 * src/v2-config.ts の builtinConfigSchema と構造的に一致する。
 */
export interface BuiltinConfig {
	readonly notingEnabled: boolean;
	readonly chartEnabled: boolean;
	readonly keywordEnabled: boolean;
	readonly reversiEnabled: boolean;
	readonly serverMonitoring: boolean;
	readonly checkEmojisEnabled: boolean;
	readonly geminiProApiKey?: string | undefined;
	readonly pLaMoApiKey?: string | undefined;
	readonly prompt?: string | undefined;
	readonly aichatRandomTalkEnabled: boolean;
	readonly aichatRandomTalkProbability: number;
	readonly aichatRandomTalkIntervalMinutes: number;
	readonly aichatGroundingWithGoogleSearchAlwaysEnabled: boolean;
}

export type BuiltinRuntimeConfig = CoreConfig & BuiltinConfig;
