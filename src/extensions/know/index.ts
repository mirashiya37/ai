import { normalizeKeyword, type AiModule, type HandlerResult, type InstalledHooks } from '../../core/index.js';
import {
	notifyMaster,
	type BuiltinMessage,
	type BuiltinModuleContext,
} from '../../builtin/runtime/index.js';
import { getSerif } from '../../builtin/serifs.js';
import type { ExtensionsConfig } from '../config.js';
import { extSerifs } from '../serifs-ext.js';
import { getLearnedAdjectives, getLearnedKeywords } from '../vocabulary-ext/gen-item-with-keyword.js';
import { LEARNED_REACTION } from '../vocabulary-ext/index.js';
import { getIgnoredKeywordSet } from '../vocabulary-ext/learn-trend-keywords.js';
import { generateKnowGeminiReply } from './gemini.js';
import {
	containsNounToken,
	containsPersonNameToken,
	extractKnowWord,
	hasLearnedWord,
	validateLearnableWord,
} from './parse.js';

/** 知っている語句を Gemini に聞きに行く確率 */
export const KNOW_GEMINI_RATE = 0.15;

/** 知らない語句をその場で覚える確率 */
export const KNOW_LEARN_RATE = 0.15;

/** 同じ質問を繰り返されて無視するときのリアクション(自サーバのカスタム絵文字) */
export const DISAPPOINTED_REACTION = ':meow_disappointed:';

/** 1人あたり1日に記録する異なる語句の上限 */
const MAX_TRACKED_WORDS_PER_DAY = 100;

/** 1人あたり1日に質問できる総回数の上限 */
export const MAX_QUESTIONS_PER_USER_PER_DAY = 20;

/** 1人あたり1日に会話から覚えさせられる語句の上限 */
export const MAX_LEARNED_PER_USER_PER_DAY = 1;

/** 1人あたり1日に Gemini で回答する上限 */
export const MAX_GEMINI_PER_USER_PER_DAY = 3;

interface KnowUserData {
	date: string;
	counts: Record<string, number>;
	totalCount: number;
	learnedToday: number;
	geminiToday: number;
}

export interface KnowModuleOptions {
	readonly rng?: (() => number) | undefined;
}

export function createKnowModule(
	extConfig: Pick<
		ExtensionsConfig,
		| 'geminiModel'
		| 'geminiCustomEmojiEnabled'
		| 'geminiCustomEmojiCategories'
		| 'geminiCustomEmojiIgnoredCategories'
	>,
	options: KnowModuleOptions = {},
): AiModule<BuiltinModuleContext> {
	const rng = options.rng ?? Math.random;

	return {
		name: 'know',
		install(ctx): InstalledHooks {
			if (!ctx.config.keywordEnabled) return {};

			const loadUserData = (msg: BuiltinMessage, today: string): KnowUserData => {
				const raw = msg.friend.getPerModulesData('know');
				if (
					raw &&
					raw.date === today &&
					raw.counts != null &&
					typeof raw.counts === 'object' &&
					!Array.isArray(raw.counts)
				) {
					return {
						date: today,
						counts: { ...(raw.counts as Record<string, number>) },
						totalCount: typeof raw.totalCount === 'number' ? raw.totalCount : 0,
						learnedToday: typeof raw.learnedToday === 'number' ? raw.learnedToday : 0,
						geminiToday: typeof raw.geminiToday === 'number' ? raw.geminiToday : 0,
					};
				}
				return {
					date: today,
					counts: {},
					totalCount: 0,
					learnedToday: 0,
					geminiToday: 0,
				};
			};

			const isKnownNow = (word: string): boolean => {
				return hasLearnedWord(
					word,
					getLearnedKeywords(ctx.repos.keywords),
					getLearnedAdjectives(ctx.repos.keywords),
				);
			};

			const resolveFriendName = (msg: BuiltinMessage): string | undefined => {
				if (msg.friend.name != null) return msg.friend.name;
				if (msg.user.name) return msg.user.name;
				return msg.user.username;
			};

			const tryLearnWord = async (word: string, msg: BuiltinMessage): Promise<string | null> => {
				const ignored = getIgnoredKeywordSet(ctx.repos.keywords);
				const normalized = validateLearnableWord(word, ignored);
				if (normalized == null) return null;

				let tokensList: string[][][];
				try {
					tokensList = await ctx.morph.tokenize([normalized], { priority: 'interactive' });
				} catch (err) {
					ctx.log('know', `Sudachi analysis failed for "${normalized}": ${String(err)}`);
					return null;
				}

				const tokens = tokensList[0] ?? [];
				if (containsPersonNameToken(tokens)) {
					ctx.log('know', `Skipped learning person name: "${normalized}"`);
					return null;
				}
				if (!containsNounToken(tokens)) {
					ctx.log('know', `Skipped learning non-noun: "${normalized}"`);
					return null;
				}

				// await の間に別経路で学習・除外されていないか再確認
				if (getIgnoredKeywordSet(ctx.repos.keywords).has(normalizeKeyword(normalized))) return null;
				if (isKnownNow(normalized)) return null;

				const inserted = ctx.repos.keywords.insertKeyword({
					keyword: normalized,
					kind: 'taught',
					learnedAt: ctx.clock.nowMs(),
				});
				if (!inserted) return null;

				ctx.log('know', `Learned from talk: "${normalized}" (by ${msg.user.username})`);

				if (ctx.config.master) {
					const acct = msg.user.host ? `@${msg.user.username}@${msg.user.host}` : `@${msg.user.username}`;
					await notifyMaster(
						ctx,
						ctx.config.master,
						`会話から新しい言葉を覚えました: 「${normalized}」 (質問者: ${acct})\n不要な場合は /forget ${normalized} で消せます`,
						{ onError: (e) => ctx.log('know', `Failed to notify master: ${String(e)}`) },
					);
				}

				return normalized;
			};

			return {
				mentionHook: async (rawMsg): Promise<boolean | HandlerResult> => {
					const msg = rawMsg as BuiltinMessage;
					if (msg.text == null) return false;

					const word = extractKnowWord(msg.extractedText);
					if (word == null) return false;

					const today = ctx.clock.jstDateKey();
					const userData = loadUserData(msg, today);
					const key = normalizeKeyword(word);
					const prevCount = Object.prototype.hasOwnProperty.call(userData.counts, key)
						? userData.counts[key]!
						: 0;
					const nextCount = prevCount + 1;
					const nextTotal = userData.totalCount + 1;

					if (prevCount > 0 || Object.keys(userData.counts).length < MAX_TRACKED_WORDS_PER_DAY) {
						if (key === '__proto__') {
							Object.defineProperty(userData.counts, key, {
								value: nextCount,
								writable: true,
								enumerable: true,
								configurable: true,
							});
						} else {
							userData.counts[key] = nextCount;
						}
					}
					userData.totalCount = nextTotal;
					msg.friend.setPerModulesData('know', userData as unknown as Record<string, unknown>);

					// 4回目以降(または1日の総質問上限超過)は無視し、親愛度を下げてリアクションのみ返す
					if (nextCount >= 4 || nextTotal > MAX_QUESTIONS_PER_USER_PER_DAY) {
						msg.friend.decLove();
						return { reaction: DISAPPOINTED_REACTION };
					}

					const safeWord = ctx.mfm.neutralize(word);

					// 3回目: 不機嫌
					if (nextCount === 3) {
						await msg.reply(getSerif(extSerifs.know.annoyed(safeWord)));
						return { reaction: 'confused' };
					}

					const known = isKnownNow(word);

					// 2回目: 現在の既知状態に合わせて再確認(5%抽選なし)
					if (nextCount === 2) {
						await msg.reply(
							getSerif(known ? extSerifs.know.repeatKnown(safeWord) : extSerifs.know.repeatUnknown(safeWord)),
						);
						return true;
					}

					// 1回目: 知っている場合
					if (known) {
						if (
							ctx.config.geminiProApiKey &&
							userData.geminiToday < MAX_GEMINI_PER_USER_PER_DAY &&
							rng() < KNOW_GEMINI_RATE
						) {
							const customEmojiCatalog = extConfig.geminiCustomEmojiEnabled
								? await ctx.emojiCatalog.getCatalog()
								: null;
							const geminiText = await generateKnowGeminiReply({
								llm: ctx.llm,
								word,
								apiKey: ctx.config.geminiProApiKey,
								model: extConfig.geminiModel,
								basePrompt: ctx.config.prompt,
								friendName: resolveFriendName(msg),
								now: new Date(ctx.clock.nowMs()),
								random: rng,
								log: (m) => ctx.log('know', m),
								customEmojiCatalog,
								customEmojiCategories: extConfig.geminiCustomEmojiCategories,
								customEmojiIgnoredCategories: extConfig.geminiCustomEmojiIgnoredCategories,
								morph: ctx.morph,
							});
							if (geminiText != null) {
								userData.geminiToday += 1;
								msg.friend.setPerModulesData('know', userData as unknown as Record<string, unknown>);
								await msg.reply(geminiText);
								return { reaction: '💡' };
							}
						}

						await msg.reply(getSerif(extSerifs.know.known(safeWord)));
						return { reaction: '💡' };
					}

					// 1回目: 知らない場合
					if (userData.learnedToday < MAX_LEARNED_PER_USER_PER_DAY && rng() < KNOW_LEARN_RATE) {
						const learnedWord = await tryLearnWord(word, msg);
						if (learnedWord != null) {
							userData.learnedToday += 1;
							msg.friend.setPerModulesData('know', userData as unknown as Record<string, unknown>);
							await msg.reply(getSerif(extSerifs.know.learned(ctx.mfm.neutralize(learnedWord))));
							return { reaction: LEARNED_REACTION };
						}
					}

					await msg.reply(getSerif(extSerifs.know.unknown(safeWord)));
					return true;
				},
			};
		},
	};
}

export * from './parse.js';
export * from './gemini.js';
