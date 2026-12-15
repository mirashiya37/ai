import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import serifs from '@/serifs.js';
import { getLearnedKeywords, getLearnedAdjectives, genItemWithKeyword } from '@/utils/gen-item-with-keyword.js';
import config from '@/config.js';
import { pickNote } from './pick-note.js';
import {
	appendRecentHistory,
	generateGeminiNote,
	getJstPeriod,
	MAX_RECENT_NOTES,
	MAX_RECENT_NOTES_PER_PERIOD,
	MAX_RECENT_TOPICS,
	normalizeGeminiNoteRate,
	pickNotingTopic,
	type JstPeriod,
	type NotingTopic,
} from './gemini-note.js';
import { getCustomEmojiCatalog } from '@/utils/custom-emojis.js';

/** 10分ごとに、独り言を投稿する確率 */
const POST_RATE = 0.21;

/** 独り言を、学習した語句を使うテンプレートから選ぶ確率 */
const KEYWORD_NOTE_RATE = 0.4;

export default class extends Module {
	public readonly name = 'noting';

	@bindThis
	public install() {
		if (config.notingEnabled === false) return {};

		setInterval(() => {
			if (Math.random() < POST_RATE) {
				this.post();
			}
		}, 1000 * 60 * 10);

		return {};
	}

	@bindThis
	private post() {
		if (config.notingGeminiEnabled && config.geminiProApiKey) {
			const rate = normalizeGeminiNoteRate(config.notingGeminiRate);
			if (Math.random() < rate) {
				void this.postGeminiNote();
				return;
			}
		}
		this.postTemplate();
	}

	private getRecentList(key: 'recentGeminiNotes', limit: number): string[] {
		const data = this.getData();
		const list = data?.[key];
		if (!Array.isArray(list)) return [];
		return list
			.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
			.slice(-limit);
	}

	private getRecentListByPeriod(
		key: 'recentGeminiNotesByPeriod' | 'recentNotingTopicsByPeriod',
		period: JstPeriod,
		limit: number,
	): string[] {
		const data = this.getData();
		const map = data?.[key];
		if (map == null || typeof map !== 'object' || Array.isArray(map)) return [];
		const list = map[period];
		if (!Array.isArray(list)) return [];
		return list
			.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
			.slice(-limit);
	}

	private recordGeminiNote(text: string, topicId: string, period: JstPeriod) {
		const data = this.getData() ?? {};
		const recentGeminiNotes = appendRecentHistory(
			this.getRecentList('recentGeminiNotes', MAX_RECENT_NOTES),
			text,
			MAX_RECENT_NOTES,
		);
		const prevNotesByPeriod = data.recentGeminiNotesByPeriod != null
			&& typeof data.recentGeminiNotesByPeriod === 'object'
			&& !Array.isArray(data.recentGeminiNotesByPeriod)
			? data.recentGeminiNotesByPeriod
			: {};
		const prevTopicsByPeriod = data.recentNotingTopicsByPeriod != null
			&& typeof data.recentNotingTopicsByPeriod === 'object'
			&& !Array.isArray(data.recentNotingTopicsByPeriod)
			? data.recentNotingTopicsByPeriod
			: {};
		const recentGeminiNotesByPeriod = {
			...prevNotesByPeriod,
			[period]: appendRecentHistory(
				this.getRecentListByPeriod('recentGeminiNotesByPeriod', period, MAX_RECENT_NOTES_PER_PERIOD),
				text,
				MAX_RECENT_NOTES_PER_PERIOD,
			),
		};
		const recentNotingTopicsByPeriod = {
			...prevTopicsByPeriod,
			[period]: appendRecentHistory(
				this.getRecentListByPeriod('recentNotingTopicsByPeriod', period, MAX_RECENT_TOPICS),
				topicId,
				MAX_RECENT_TOPICS,
			),
		};
		this.setData({
			...data,
			recentGeminiNotes,
			recentGeminiNotesByPeriod,
			recentNotingTopicsByPeriod,
		});
	}

	@bindThis
	private async postGeminiNote(now: Date = new Date()) {
		const period = getJstPeriod(now);
		const keywords = getLearnedKeywords(this.ai);
		const topic = pickNotingTopic({
			period,
			recentTopicIds: this.getRecentListByPeriod('recentNotingTopicsByPeriod', period, MAX_RECENT_TOPICS),
		});
		const text = await this.fetchGeminiNote(topic, keywords, now);
		if (text) {
			try {
				await this.ai.post({ text });
				this.recordGeminiNote(text, topic.id, period);
			} catch (err: any) {
				this.log(`Gemini noting post failed (${err instanceof Error ? err.message : 'unknown'})`);
			}
		} else {
			this.postTemplate();
		}
	}

	private async fetchGeminiNote(topic?: NotingTopic, keywords?: string[], now: Date = new Date()) {
		const period = getJstPeriod(now);
		const customEmojiCatalog = config.geminiCustomEmojiEnabled
			? await getCustomEmojiCatalog(this.ai)
			: null;
		return generateGeminiNote({
			apiKey: config.geminiProApiKey!,
			model: config.geminiModel,
			basePrompt: config.notingGeminiPrompt,
			keywords: keywords ?? getLearnedKeywords(this.ai),
			recentNotes: this.getRecentList('recentGeminiNotes', MAX_RECENT_NOTES),
			samePeriodRecentNotes: this.getRecentListByPeriod('recentGeminiNotesByPeriod', period, MAX_RECENT_NOTES_PER_PERIOD),
			recentTopicIds: this.getRecentListByPeriod('recentNotingTopicsByPeriod', period, MAX_RECENT_TOPICS),
			topic,
			now,
			log: this.log,
			customEmojiCatalog,
			customEmojiCategories: config.geminiCustomEmojiCategories,
			customEmojiIgnoredCategories: config.geminiCustomEmojiIgnoredCategories,
			sudachi: config.sudachi,
		});
	}

	@bindThis
	private postTemplate() {
		const genItem = () => genItemWithKeyword(getLearnedKeywords(this.ai), Math.random, getLearnedAdjectives(this.ai));
		const keywordNotes = [
			() => serifs.noting.want(genItem()),
			() => serifs.noting.see(genItem()),
			() => serifs.noting.expire(genItem()),
		];

		const note = pickNote<string | (() => string)>(serifs.noting.notes, keywordNotes, KEYWORD_NOTE_RATE);

		// TODO: 季節に応じたセリフ

		this.ai.post({
			text: typeof note === 'function' ? note() : note
		});
	}
}
