import { filterOutputEmojis } from '../../core/index.js';
import { genItem } from '../../builtin/vocabulary.js';
import type {
	AiChatPolicy,
	BuiltinModuleContext,
	NotingPolicy,
} from '../../builtin/runtime/index.js';
import type { ExtensionsConfig } from '../config.js';
import { extSerifs } from '../serifs-ext.js';
import { getLearnedKeywords } from '../vocabulary-ext/gen-item-with-keyword.js';
import {
	buildInputCustomEmojiHints,
	extractQueryTerms,
	filterCatalogForOutput,
	formatCustomEmojiPromptSection,
	pickCustomEmojisForPrompt,
	stripUnknownCustomEmojis,
} from './custom-emojis-prompt.js';
import { isLocalUser, resolveGeminiModel } from './gemini-model.js';
import {
	appendRecentHistory,
	generateGeminiNote,
	getJstPeriod,
	MAX_RECENT_NOTES,
	MAX_RECENT_NOTES_PER_PERIOD,
	MAX_RECENT_TOPICS,
	normalizeGeminiNoteRate,
	pickNote,
	pickNotingTopic,
	type JstPeriod,
} from './gemini-note.js';
import {
	getAvailableNotingTips,
	isNotingTipsActiveHour,
	normalizeNotingTipsRate,
	pickNotingTip,
} from './noting-tips.js';

const NOTING_POST_RATE = 0.21;
const NOTING_KEYWORD_RATE = 0.4;
const NOTING_KV_NAMESPACE = 'noting.gemini';
const NOTING_TIPS_KV_NAMESPACE = 'noting.tips';

interface NotingGeminiHistoryState {
	recentGeminiNotes: string[];
	recentGeminiNotesByPeriod: Partial<Record<JstPeriod, string[]>>;
	recentNotingTopicsByPeriod: Partial<Record<JstPeriod, string[]>>;
}

function sanitizeStringArray(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}

function sanitizePeriodMap(raw: unknown): Partial<Record<JstPeriod, string[]>> {
	if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return {};
	const out: Partial<Record<JstPeriod, string[]>> = {};
	for (const period of ['朝', '昼', '夕方', '夜', '深夜'] as const) {
		const list = sanitizeStringArray((raw as Record<string, unknown>)[period]);
		if (list.length > 0) out[period] = list;
	}
	return out;
}

function loadHistoryState(ctx: BuiltinModuleContext): NotingGeminiHistoryState {
	const stored = ctx.repos.kv.get<Record<string, unknown>>(NOTING_KV_NAMESPACE, 'history');
	if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
		return {
			recentGeminiNotes: sanitizeStringArray(stored.recentGeminiNotes),
			recentGeminiNotesByPeriod: sanitizePeriodMap(stored.recentGeminiNotesByPeriod),
			recentNotingTopicsByPeriod: sanitizePeriodMap(stored.recentNotingTopicsByPeriod),
		};
	}
	// 移行互換: 旧 moduleData.noting.data からの読み込み
	const legacy = ctx.repos.kv.get<{ data?: Record<string, unknown> }>('moduleData', 'noting');
	const data = legacy?.data;
	return {
		recentGeminiNotes: sanitizeStringArray(data?.recentGeminiNotes),
		recentGeminiNotesByPeriod: sanitizePeriodMap(data?.recentGeminiNotesByPeriod),
		recentNotingTopicsByPeriod: sanitizePeriodMap(data?.recentNotingTopicsByPeriod),
	};
}

function recordGeminiNote(
	ctx: BuiltinModuleContext,
	state: NotingGeminiHistoryState,
	text: string,
	topicId: string,
	period: JstPeriod,
): void {
	const next: NotingGeminiHistoryState = {
		recentGeminiNotes: appendRecentHistory(state.recentGeminiNotes, text, MAX_RECENT_NOTES),
		recentGeminiNotesByPeriod: {
			...state.recentGeminiNotesByPeriod,
			[period]: appendRecentHistory(
				state.recentGeminiNotesByPeriod[period] ?? [],
				text,
				MAX_RECENT_NOTES_PER_PERIOD,
			),
		},
		recentNotingTopicsByPeriod: {
			...state.recentNotingTopicsByPeriod,
			[period]: appendRecentHistory(
				state.recentNotingTopicsByPeriod[period] ?? [],
				topicId,
				MAX_RECENT_TOPICS,
			),
		},
	};
	ctx.repos.kv.set(NOTING_KV_NAMESPACE, 'history', next, ctx.clock.nowMs());
}

function loadTipsHistory(ctx: BuiltinModuleContext): string[] {
	const stored = ctx.repos.kv.get<Record<string, unknown>>(NOTING_TIPS_KV_NAMESPACE, 'history');
	if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
		return sanitizeStringArray(stored.recentTipIds);
	}
	return [];
}

function saveTipsHistory(ctx: BuiltinModuleContext, recentTipIds: readonly string[]): void {
	ctx.repos.kv.set(NOTING_TIPS_KV_NAMESPACE, 'history', { recentTipIds: [...recentTipIds] }, ctx.clock.nowMs());
}

export interface LlmExtensionResult {
	readonly aichatPolicy: AiChatPolicy;
	readonly notingPolicy: NotingPolicy;
}

export function createLlmExtension(
	extConfig: Pick<
		ExtensionsConfig,
		| 'geminiModel'
		| 'geminiProModel'
		| 'geminiCustomEmojiEnabled'
		| 'geminiCustomEmojiCategories'
		| 'geminiCustomEmojiIgnoredCategories'
		| 'aichatLocalOnly'
		| 'notingGeminiEnabled'
		| 'notingGeminiRate'
		| 'notingGeminiPrompt'
	> &
		Partial<Pick<ExtensionsConfig, 'notingTipsEnabled' | 'notingTipsRate'>>,
): LlmExtensionResult {
	const aichatPolicy: AiChatPolicy = {
		resolveModel: (requested, previousModel) => {
			if (requested === 'gemini-pro' || requested === 'pro') {
				return resolveGeminiModel({
					variant: 'pro',
					configProModel: extConfig.geminiProModel,
				});
			}
			if (requested === 'gemini-flash' || requested === 'flash') {
				return resolveGeminiModel({
					variant: 'flash',
					configModel: extConfig.geminiModel,
				});
			}
			if (previousModel) {
				return previousModel;
			}
			return resolveGeminiModel({
				variant: 'default',
				configModel: extConfig.geminiModel,
			});
		},

		checkAccess: (msg) => {
			if (extConfig.aichatLocalOnly && !isLocalUser(msg.user)) {
				return { allowed: false, reply: extSerifs.aichat.localOnly, handled: true };
			}
			return { allowed: true };
		},

		preparePrompt: async (baseSystemPrompt, ctx, info) => {
			if (!extConfig.geminiCustomEmojiEnabled) return baseSystemPrompt;
			const catalog = await ctx.emojiCatalog.getCatalog();
			if (!catalog) return baseSystemPrompt;

			let systemPrompt = baseSystemPrompt;

			// 1. 入力絵文字の意味補足(今回の質問 + 直近2件のユーザー発言)を system instruction へ追加
			const recentUserTexts = (info?.history ?? [])
				.filter((h) => h.role === 'user')
				.slice(-2)
				.map((h) => h.content);
			const inputHints = buildInputCustomEmojiHints(
				[...(info?.question ? [info.question] : []), ...recentUserTexts],
				catalog,
			);
			if (inputHints) {
				systemPrompt += `\n${inputHints}`;
			}

			// 2. 出力用カスタム絵文字候補(50件超は質問から抽出した語句で関連優先選出)
			const outputPool = filterOutputEmojis(catalog, {
				categories: extConfig.geminiCustomEmojiCategories,
				ignoredCategories: extConfig.geminiCustomEmojiIgnoredCategories,
			});
			if (outputPool.length === 0) return systemPrompt;

			const queryTerms =
				outputPool.length > 50 && info?.question
					? await extractQueryTerms(info.question, ctx.morph, (m) => ctx.log('aichat', m))
					: [];
			const picked = pickCustomEmojisForPrompt(outputPool, queryTerms, {
				maxTotal: 50,
				maxMatched: 30,
			});
			const section = formatCustomEmojiPromptSection(picked, { maxPerReply: 2 });
			return section ? `${systemPrompt}\n${section}` : systemPrompt;
		},

		postProcessReply: async (replyText, ctx) => {
			if (!extConfig.geminiCustomEmojiEnabled) return replyText;
			const catalog = await ctx.emojiCatalog.getCatalog();
			if (!catalog) return replyText;
			const outputCatalog = filterCatalogForOutput(catalog, {
				categories: extConfig.geminiCustomEmojiCategories,
				ignoredCategories: extConfig.geminiCustomEmojiIgnoredCategories,
			});
			const stripped = stripUnknownCustomEmojis(replyText, outputCatalog);
			return stripped.trim().length > 0 ? stripped : '';
		},
	};

	const notingPolicy: NotingPolicy = {
		probability: NOTING_POST_RATE,
		buildNote: async (ctx, rng) => {
			// 機能紹介枠(アクティブ時間帯 JST 12〜13時台・18〜23時台のみ抽選)
			const tipsEnabled = extConfig.notingTipsEnabled ?? true;
			if (tipsEnabled && isNotingTipsActiveHour(ctx.clock.jstParts().hour)) {
				const tipsRate = normalizeNotingTipsRate(extConfig.notingTipsRate);
				if (rng() < tipsRate) {
					const candidates = getAvailableNotingTips(ctx.config);
					const recentTipIds = loadTipsHistory(ctx);
					const picked = pickNotingTip(candidates, recentTipIds, rng);
					if (picked) {
						saveTipsHistory(ctx, picked.nextRecentTipIds);
						return picked.tip.text;
					}
				}
			}

			if (extConfig.notingGeminiEnabled && ctx.config.geminiProApiKey) {
				const rate = normalizeGeminiNoteRate(extConfig.notingGeminiRate);
				if (rng() < rate) {
					const now = new Date(ctx.clock.nowMs());
					const period = getJstPeriod(now);
					const history = loadHistoryState(ctx);
					const keywords = getLearnedKeywords(ctx.repos.keywords);
					const topic = pickNotingTopic({
						period,
						recentTopicIds: history.recentNotingTopicsByPeriod[period] ?? [],
						random: rng,
					});
					const customEmojiCatalog = extConfig.geminiCustomEmojiEnabled
						? await ctx.emojiCatalog.getCatalog()
						: null;

					const geminiText = await generateGeminiNote({
						llm: ctx.llm,
						apiKey: ctx.config.geminiProApiKey,
						model: extConfig.geminiModel,
						basePrompt: extConfig.notingGeminiPrompt,
						keywords,
						recentNotes: history.recentGeminiNotes,
						samePeriodRecentNotes: history.recentGeminiNotesByPeriod[period] ?? [],
						recentTopicIds: history.recentNotingTopicsByPeriod[period] ?? [],
						topic,
						now,
						random: rng,
						log: (m) => ctx.log('noting', m),
						customEmojiCatalog,
						customEmojiCategories: extConfig.geminiCustomEmojiCategories,
						customEmojiIgnoredCategories: extConfig.geminiCustomEmojiIgnoredCategories,
						morph: ctx.morph,
					});

					if (geminiText) {
						recordGeminiNote(ctx, history, geminiText, topic.id, period);
						return geminiText;
					}
				}
			}

			// テンプレート独り言(40% で学習語句アイテム枠)
			const itemProvider = ctx.extensions.itemProvider ?? ((r: () => number) => genItem(r));
			const keywordNotes: Array<() => string> = [
				() => ctx.serifs.noting.want(itemProvider(rng, { source: 'noting' })),
				() => ctx.serifs.noting.see(itemProvider(rng, { source: 'noting' })),
				() => ctx.serifs.noting.expire(itemProvider(rng, { source: 'noting' })),
			];
			const chosen = pickNote<string | (() => string)>(
				ctx.serifs.noting.notes,
				keywordNotes,
				NOTING_KEYWORD_RATE,
				rng,
			);
			return typeof chosen === 'function' ? chosen() : chosen;
		},
	};

	return {
		aichatPolicy,
		notingPolicy,
	};
}

export * from './gemini-model.js';
export * from './custom-emojis-prompt.js';
export * from './gemini-note.js';
export * from './noting-tips.js';
