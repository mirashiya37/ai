import { bindThis } from '@/decorators.js';
import type { HandlerResult } from '@/ai.js';
import Module from '@/module.js';
import Message from '@/message.js';
import config from '@/config.js';
import serifs, { getSerif } from '@/serifs.js';
import { LEARNED_REACTION } from '@/modules/keyword/index.js';
import { sudachi } from '@/modules/keyword/sudachi.js';
import type { GeminiPostJson } from '@/modules/noting/gemini-note.js';
import { getCustomEmojiCatalog } from '@/utils/custom-emojis.js';
import { getLearnedAdjectives, getLearnedKeywords } from '@/utils/gen-item-with-keyword.js';
import getDate from '@/utils/get-date.js';
import { normalizeKeyword } from '@/utils/keyword-trend.js';
import { getIgnoredKeywordSet, type LearnedKeywordDoc } from '@/utils/learn-trend-keywords.js';
import { neutralizeMfm } from '@/utils/neutralize-mfm.js';
import { notifyMaster } from '@/utils/notify-master.js';
import { generateKnowGeminiReply } from './gemini.js';
import {
	containsNounToken,
	containsPersonNameToken,
	extractKnowWord,
	hasLearnedWord,
	validateLearnableWord,
} from './parse.js';

/** 知っている語句を Gemini に聞きに行く確率 */
export const KNOW_GEMINI_RATE = 0.05;

/** 知らない語句をその場で覚える確率 */
export const KNOW_LEARN_RATE = 0.05;

/** 同じ質問を繰り返されて無視するときのリアクション(自サーバのカスタム絵文字) */
export const DISAPPOINTED_REACTION = ':meow_disappointed:';

/** 1人あたり1日に記録する異なる語句の上限(データ肥大化防止) */
const MAX_TRACKED_WORDS_PER_DAY = 100;

/** 1人あたり1日に質問できる総回数の上限(語を変えた連打対策) */
export const MAX_QUESTIONS_PER_USER_PER_DAY = 20;

/** 1人あたり1日に会話から覚えさせられる語句の上限 */
export const MAX_LEARNED_PER_USER_PER_DAY = 1;

/** 1人あたり1日に Gemini で回答する上限 */
export const MAX_GEMINI_PER_USER_PER_DAY = 3;

type KnowUserData = {
	date: string;
	counts: Record<string, number>;
	totalCount: number;
	learnedToday: number;
	geminiToday: number;
};

export default class extends Module {
	public readonly name = 'know';

	protected random: () => number = Math.random;
	protected analyzeTokens: (texts: string[], bin?: string) => Promise<string[][][]> = sudachi;
	protected postJson?: GeminiPostJson;

	@bindThis
	public install() {
		if (!config.keywordEnabled) return {};

		return {
			mentionHook: this.mentionHook,
		};
	}

	private loadUserData(msg: Message, today: string): KnowUserData {
		const raw = msg.friend.getPerModulesData(this);
		if (raw && raw.date === today && raw.counts != null && typeof raw.counts === 'object' && !Array.isArray(raw.counts)) {
			return {
				date: today,
				counts: { ...raw.counts },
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
	}

	private saveUserData(msg: Message, data: KnowUserData) {
		msg.friend.setPerModulesData(this, data);
	}

	private isKnownNow(word: string): boolean {
		return hasLearnedWord(word, getLearnedKeywords(this.ai), getLearnedAdjectives(this.ai));
	}

	private resolveFriendName(msg: Message): string | undefined {
		if (msg.friend.name != null) return msg.friend.name;
		if (msg.user.name) return msg.user.name;
		return msg.user.username;
	}

	/**
	 * 知らない語句をその場で覚える処理。
	 * Sudachi で人名(姓・名)チェックを行い、問題なければコレクションへ登録してマスターへ通知する。
	 * 覚えられた場合は登録した表記を返し、見送った場合は null を返す。
	 */
	private async tryLearnWord(word: string, msg: Message): Promise<string | null> {
		const ignored = getIgnoredKeywordSet(this.ai);
		const normalized = validateLearnableWord(word, ignored);
		if (normalized == null) return null;

		let tokensList: string[][][];
		try {
			tokensList = await this.analyzeTokens([normalized], config.sudachi);
		} catch (err) {
			this.log(`Sudachi analysis failed for "${normalized}": ${err}`);
			return null;
		}
		const tokens = tokensList[0] ?? [];
		if (containsPersonNameToken(tokens)) {
			this.log(`Skipped learning person name: "${normalized}"`);
			return null;
		}
		if (!containsNounToken(tokens)) {
			this.log(`Skipped learning non-noun: "${normalized}"`);
			return null;
		}

		// await の間に別経路で学習・除外されていないか再確認
		if (getIgnoredKeywordSet(this.ai).has(normalizeKeyword(normalized))) return null;
		if (this.isKnownNow(normalized)) return null;

		const collection = this.ai.getCollection('_keyword_learnedKeywords', {
			indices: ['userId'],
		});
		const doc: LearnedKeywordDoc = {
			keyword: normalized,
			learnedAt: Date.now(),
			kind: 'taught',
		};
		collection.insertOne(doc);
		this.log(`Learned from talk: "${normalized}" (by ${msg.user.username})`);

		if (config.master) {
			const acct = msg.user.host ? `@${msg.user.username}@${msg.user.host}` : `@${msg.user.username}`;
			await notifyMaster(
				this.ai,
				config.master,
				`会話から新しい言葉を覚えました: 「${normalized}」 (質問者: ${acct})\n不要な場合は /forget ${normalized} で消せます`,
				{ onError: e => this.log(`Failed to notify master: ${e}`) },
			);
		}

		return normalized;
	}

	@bindThis
	private async mentionHook(msg: Message): Promise<boolean | HandlerResult> {
		if (msg.text == null) return false;

		const word = extractKnowWord(msg.extractedText);
		if (word == null) return false;

		const today = getDate();
		const userData = this.loadUserData(msg, today);
		const key = normalizeKeyword(word);
		const prevCount = Object.prototype.hasOwnProperty.call(userData.counts, key) ? userData.counts[key] : 0;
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
		this.saveUserData(msg, userData);

		// 4回目以降(または1日の総質問上限超過)は無視し、親愛度を下げてリアクションのみ返す
		if (nextCount >= 4 || nextTotal > MAX_QUESTIONS_PER_USER_PER_DAY) {
			msg.friend.decLove();
			return { reaction: DISAPPOINTED_REACTION };
		}

		const safeWord = neutralizeMfm(word);

		// 3回目: 不機嫌
		if (nextCount === 3) {
			msg.reply(getSerif(serifs.know.annoyed(safeWord)));
			return { reaction: 'confused' };
		}

		const known = this.isKnownNow(word);

		// 2回目: 現在の既知状態に合わせて再確認(5%抽選は行わない)
		if (nextCount === 2) {
			msg.reply(getSerif(known ? serifs.know.repeatKnown(safeWord) : serifs.know.repeatUnknown(safeWord)));
			return true;
		}

		// 1回目: 知っている場合
		if (known) {
			if (
				config.geminiProApiKey
				&& userData.geminiToday < MAX_GEMINI_PER_USER_PER_DAY
				&& this.random() < KNOW_GEMINI_RATE
			) {
				const customEmojiCatalog = config.geminiCustomEmojiEnabled
					? await getCustomEmojiCatalog(this.ai)
					: null;
				const geminiText = await generateKnowGeminiReply({
					word,
					apiKey: config.geminiProApiKey,
					model: config.geminiModel,
					basePrompt: config.prompt,
					friendName: this.resolveFriendName(msg),
					random: this.random,
					log: this.log,
					postJson: this.postJson,
					customEmojiCatalog,
					customEmojiCategories: config.geminiCustomEmojiCategories,
					customEmojiIgnoredCategories: config.geminiCustomEmojiIgnoredCategories,
					sudachi: config.sudachi,
					analyzeTokens: this.analyzeTokens,
				});
				if (geminiText != null) {
					userData.geminiToday += 1;
					this.saveUserData(msg, userData);
					msg.reply(geminiText);
					return { reaction: '💡' };
				}
			}

			msg.reply(getSerif(serifs.know.known(safeWord)));
			return { reaction: '💡' };
		}

		// 1回目: 知らない場合
		if (
			userData.learnedToday < MAX_LEARNED_PER_USER_PER_DAY
			&& this.random() < KNOW_LEARN_RATE
		) {
			const learnedWord = await this.tryLearnWord(word, msg);
			if (learnedWord != null) {
				userData.learnedToday += 1;
				this.saveUserData(msg, userData);
				msg.reply(getSerif(serifs.know.learned(neutralizeMfm(learnedWord))));
				return { reaction: LEARNED_REACTION };
			}
		}

		msg.reply(getSerif(serifs.know.unknown(safeWord)));
		return true;
	}
}
