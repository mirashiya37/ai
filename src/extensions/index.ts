import type { AiModule } from '../core/index.js';
import type { BuiltinModuleContext, ExtensionPoints } from '../builtin/runtime/index.js';
import type { ExtensionsConfig } from './config.js';
import { createGameExtension } from './game-ext/index.js';
import { createKnowModule } from './know/index.js';
import { createLlmExtension } from './llm-ext/index.js';
import { createMasterNicknameExtension } from './master-nickname/index.js';
import { createMiscExtension } from './misc-ext/index.js';
import { createPollExtension } from './poll-ext/index.js';
import { createReminderExtension } from './reminder-ext/index.js';
import { extSerifs } from './serifs-ext.js';
import { createTalkExtension } from './talk-ext/index.js';
import { createTrendModule } from './trend/index.js';
import { createVocabularyExtension } from './vocabulary-ext/index.js';

export interface CreateExtensionsOptions {
	readonly serverName?: string | undefined;
	readonly rng?: (() => number) | undefined;
}

export interface ExtensionsBundle {
	/** 独立拡張モジュール3個: trend / know / master-nickname */
	readonly modules: readonly AiModule<BuiltinModuleContext>[];
	/** builtin 標準モジュールへ差し込む拡張ポイント一式 */
	readonly points: ExtensionPoints;
}

/**
 * 全独自拡張(3独立モジュール + 各種 ExtensionPoints)を組み立てて返す。
 */
export function createExtensions(
	extConfig: ExtensionsConfig,
	options: CreateExtensionsOptions = {},
): ExtensionsBundle {
	const serverName = options.serverName || 'このサーバー';
	const rng = options.rng;

	const vocabExt = createVocabularyExtension(extConfig, { rng });
	const trendModule = createTrendModule(extConfig);
	const llmExt = createLlmExtension(extConfig);
	const knowModule = createKnowModule(extConfig, { rng });
	const masterNickExt = createMasterNicknameExtension(extConfig);
	const talkExt = createTalkExtension(extConfig, {
		masterNickname: masterNickExt.controller,
		rng,
	});
	const reminderExt = createReminderExtension({ rng });
	const gameExt = createGameExtension({ rng });
	const pollExt = createPollExtension();
	const miscExt = createMiscExtension();

	let boundCtx: BuiltinModuleContext | null = null;

	const points: ExtensionPoints = {
		itemProvider: (r, providerOpts) => {
			if (!boundCtx) return '';
			return vocabExt.itemProvider(boundCtx)(r, providerOpts);
		},
		scheduleOverrides: miscExt.scheduleOverrides,
		registerExtraJobs: (ctx) => {
			boundCtx = ctx;
			vocabExt.registerDailyJobs(ctx);
			gameExt.registerExtraJobs(ctx);
		},
		talkReactions: talkExt.talkReactions,
		talkContextHook: talkExt.talkContextHook,
		onGameWin: gameExt.onGameWin,
		keywordPolicy: vocabExt.keywordPolicy,
		notingPolicy: llmExt.notingPolicy,
		aichatPolicy: llmExt.aichatPolicy,
		pollPolicy: pollExt.pollPolicy,
		reminderPolicy: reminderExt.reminderPolicy,
		reversiPolicy: gameExt.reversiPolicy,
		checkEmojisPolicy: miscExt.checkEmojisPolicy,
		emojiReactPolicy: miscExt.emojiReactPolicy,
		kazutoriPolicy: gameExt.kazutoriPolicy,
		serifsOverrides: {
			core: {
				tooLong: extSerifs.core.tooLong,
			},
			keyword: extSerifs.keyword,
			reversi: extSerifs.reversi,
			kazutori: extSerifs.kazutori,
			reminder: extSerifs.reminder,
			chart: {
				post: extSerifs.chart.post(serverName),
			},
		},
	};

	return {
		modules: [trendModule, knowModule, masterNickExt.module],
		points,
	};
}

export * from './config.js';
export * from './serifs-ext.js';
