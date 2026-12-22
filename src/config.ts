import { z } from 'zod';
import {
	attachDerivedUrls,
	CORE_ENV_MAP,
	coreConfigBaseSchema,
} from './core/config/core-schema.js';
import {
	CORE_SECRET_KEYS,
	isInvalidBoolean,
	INVALID_NUMBER_SENTINEL,
	INVALID_STRING_ARRAY_SENTINEL,
	normalizeEnvValue,
	parseNumericInput,
	parseRateWithFallback,
	parseStrictBoolean,
	parseStringArrayInput,
	resolvePromptFromFile,
} from './core/config/helpers.js';
import { loadMergedConfig, type LoadConfigOptions } from './core/config/loader.js';
import type { LogFn } from './core/types/common.js';

function strictBooleanField(defaultValue: boolean) {
	return z.preprocess(
		(val) => parseStrictBoolean(val),
		z
			.custom<boolean>((val) => typeof val === 'boolean' && !isInvalidBoolean(val), {
				error: 'must be a boolean (true/false/1/0)',
			})
			.default(defaultValue),
	);
}

function strictNumberField(defaultValue: number, opts?: { min?: number; max?: number }) {
	let numSchema = z.number().finite();
	if (opts?.min !== undefined) numSchema = numSchema.min(opts.min);
	if (opts?.max !== undefined) numSchema = numSchema.max(opts.max);
	return z.preprocess(
		(val) => {
			const parsed = parseNumericInput(val);
			return parsed === INVALID_NUMBER_SENTINEL ? val : parsed;
		},
		numSchema.default(defaultValue),
	);
}

function rateWithFallbackField(defaultValue: number) {
	return z.preprocess(
		(val) => parseRateWithFallback(val, defaultValue),
		z.number().min(0).max(1),
	);
}

function stringArrayField() {
	return z.preprocess(
		(val) => {
			const parsed = parseStringArrayInput(val);
			return parsed === INVALID_STRING_ARRAY_SENTINEL ? val : parsed;
		},
		z.array(z.string()).default([]),
	);
}

const optionalTrimmedString = z.preprocess(
	(val) => (typeof val === 'string' ? normalizeEnvValue(val) : val),
	z.string().min(1).optional(),
);

/** Builtin 標準モジュールの設定スキーマ断片 */
export const builtinConfigSchema = z.object({
	v2BaseOnly: strictBooleanField(false),
	notingEnabled: strictBooleanField(true),
	chartEnabled: strictBooleanField(true),
	keywordEnabled: strictBooleanField(false),
	reversiEnabled: strictBooleanField(false),
	serverMonitoring: strictBooleanField(false),
	checkEmojisEnabled: strictBooleanField(false),
	geminiProApiKey: optionalTrimmedString,
	pLaMoApiKey: optionalTrimmedString,
	prompt: optionalTrimmedString,
	aichatRandomTalkEnabled: strictBooleanField(false),
	aichatRandomTalkProbability: strictNumberField(0.02, { min: 0, max: 1 }),
	aichatRandomTalkIntervalMinutes: strictNumberField(720, { min: 1 }),
	aichatGroundingWithGoogleSearchAlwaysEnabled: strictBooleanField(false),
});

/** Extensions 独自拡張の設定スキーマ断片 */
export const extensionsConfigSchema = z.object({
	keywordProperRate: rateWithFallbackField(0.6),
	trendIgnoredKeywords: stringArrayField(),
	geminiModel: z.preprocess(
		(val) => (typeof val === 'string' ? normalizeEnvValue(val) : val),
		z.string().min(1).default('gemini-3.5-flash-lite'),
	),
	geminiProModel: z.preprocess(
		(val) => (typeof val === 'string' ? normalizeEnvValue(val) : val),
		z.string().min(1).default('gemini-3.8-flash'),
	),
	geminiCustomEmojiEnabled: strictBooleanField(false),
	geminiCustomEmojiCategories: stringArrayField(),
	geminiCustomEmojiIgnoredCategories: stringArrayField(),
	promptFile: optionalTrimmedString,
	aichatLocalOnly: strictBooleanField(false),
	notingGeminiEnabled: strictBooleanField(false),
	notingGeminiRate: rateWithFallbackField(0.3),
	notingGeminiPrompt: optionalTrimmedString,
	notingGeminiPromptFile: optionalTrimmedString,
	notingTipsEnabled: strictBooleanField(true),
	notingTipsRate: rateWithFallbackField(0.15),
	masterNicknameNames: stringArrayField(),
	masterNicknameNotify: z.enum(['off', 'mention', 'chat']).default('off'),
	masterNicknameMentionVisibility: z.enum(['public', 'home', 'specified']).default('public'),
	masterNicknameUpdateName: strictBooleanField(false),
	masterNicknamePerUserDaily: strictNumberField(1, { min: 0 }),
	masterNicknameIntervalMinutes: strictNumberField(180, { min: 0 }),
	masterRenameEnabled: strictBooleanField(false),
	masterRenameMode: z.enum(['approval', 'immediate']).default('approval'),
	masterRenameApprovalMinutes: strictNumberField(60, { min: 1 }),
});

/** Core + Builtin + Extensions 合成スキーマ(未知キー・廃止キーは strip で無視) */
export const v2ConfigSchema = coreConfigBaseSchema
	.extend(builtinConfigSchema.shape)
	.extend(extensionsConfigSchema.shape);

export type V2ConfigRaw = z.infer<typeof v2ConfigSchema>;
export type V2Config = V2ConfigRaw & {
	wsUrl: string;
	apiUrl: string;
};

export const V2_ENV_MAP: Readonly<Record<string, keyof V2ConfigRaw>> = {
	...CORE_ENV_MAP,
	AI_V2_BASE_ONLY: 'v2BaseOnly',
	AI_NOTING_ENABLED: 'notingEnabled',
	AI_CHART_ENABLED: 'chartEnabled',
	AI_KEYWORD_ENABLED: 'keywordEnabled',
	AI_REVERSI_ENABLED: 'reversiEnabled',
	AI_SERVER_MONITORING: 'serverMonitoring',
	AI_CHECK_EMOJIS_ENABLED: 'checkEmojisEnabled',
	AI_KEYWORD_PROPER_RATE: 'keywordProperRate',
	AI_TREND_IGNORED_KEYWORDS: 'trendIgnoredKeywords',
	AI_GEMINI_API_KEY: 'geminiProApiKey',
	AI_GEMINI_MODEL: 'geminiModel',
	AI_GEMINI_PRO_MODEL: 'geminiProModel',
	AI_GEMINI_CUSTOM_EMOJI_ENABLED: 'geminiCustomEmojiEnabled',
	AI_GEMINI_CUSTOM_EMOJI_CATEGORIES: 'geminiCustomEmojiCategories',
	AI_GEMINI_CUSTOM_EMOJI_IGNORED_CATEGORIES: 'geminiCustomEmojiIgnoredCategories',
	AI_PLAMO_API_KEY: 'pLaMoApiKey',
	AI_PROMPT: 'prompt',
	AI_PROMPT_FILE: 'promptFile',
	AI_AICHAT_LOCAL_ONLY: 'aichatLocalOnly',
	AI_AICHAT_RANDOM_TALK_ENABLED: 'aichatRandomTalkEnabled',
	AI_AICHAT_RANDOM_TALK_PROBABILITY: 'aichatRandomTalkProbability',
	AI_AICHAT_RANDOM_TALK_INTERVAL_MINUTES: 'aichatRandomTalkIntervalMinutes',
	AI_AICHAT_GROUNDING_ALWAYS: 'aichatGroundingWithGoogleSearchAlwaysEnabled',
	AI_NOTING_GEMINI_ENABLED: 'notingGeminiEnabled',
	AI_NOTING_GEMINI_RATE: 'notingGeminiRate',
	AI_NOTING_GEMINI_PROMPT: 'notingGeminiPrompt',
	AI_NOTING_GEMINI_PROMPT_FILE: 'notingGeminiPromptFile',
	AI_NOTING_TIPS_ENABLED: 'notingTipsEnabled',
	AI_NOTING_TIPS_RATE: 'notingTipsRate',
	AI_MASTER_NICKNAME_NAMES: 'masterNicknameNames',
	AI_MASTER_NICKNAME_NOTIFY: 'masterNicknameNotify',
	AI_MASTER_NICKNAME_VISIBILITY: 'masterNicknameMentionVisibility',
	AI_MASTER_NICKNAME_UPDATE_NAME: 'masterNicknameUpdateName',
	AI_MASTER_NICKNAME_PER_USER_DAILY: 'masterNicknamePerUserDaily',
	AI_MASTER_NICKNAME_INTERVAL_MINUTES: 'masterNicknameIntervalMinutes',
	AI_MASTER_RENAME_ENABLED: 'masterRenameEnabled',
	AI_MASTER_RENAME_MODE: 'masterRenameMode',
	AI_MASTER_RENAME_APPROVAL_MINUTES: 'masterRenameApprovalMinutes',
};

export const V2_SECRET_KEYS: ReadonlySet<string> = new Set<string>([
	...CORE_SECRET_KEYS,
	'geminiProApiKey',
	'pLaMoApiKey',
	'AI_GEMINI_API_KEY',
	'AI_PLAMO_API_KEY',
]);

export interface LoadV2ConfigOptions extends LoadConfigOptions {
	logger?: LogFn | undefined;
}

export function loadV2Config(options: LoadV2ConfigOptions = {}): V2Config {
	const parsed = loadMergedConfig(v2ConfigSchema, V2_ENV_MAP, {
		...options,
		secretKeys: options.secretKeys ?? V2_SECRET_KEYS,
	});
	const withUrls = attachDerivedUrls(parsed);
	const baseDir = options.baseDir ?? process.cwd();
	return {
		...withUrls,
		prompt: resolvePromptFromFile(withUrls.promptFile, withUrls.prompt, {
			label: 'promptFile',
			baseDir,
			logger: options.logger,
		}),
		notingGeminiPrompt: resolvePromptFromFile(withUrls.notingGeminiPromptFile, withUrls.notingGeminiPrompt, {
			label: 'notingGeminiPromptFile',
			baseDir,
			logger: options.logger,
		}),
	};
}
