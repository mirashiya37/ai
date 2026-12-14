import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import serifs from '@/serifs.js';
import { getLearnedKeywords, getLearnedAdjectives, genItemWithKeyword } from '@/utils/gen-item-with-keyword.js';
import config from '@/config.js';
import { pickNote } from './pick-note.js';
import {
	appendRecentHistory,
	generateGeminiNote,
	MAX_RECENT_NOTES,
	MAX_RECENT_TOPICS,
	normalizeGeminiNoteRate,
	pickNotingTopic,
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

	private getRecentList(key: 'recentGeminiNotes' | 'recentNotingTopics', limit: number): string[] {
		const data = this.getData();
		const list = data?.[key];
		if (!Array.isArray(list)) return [];
		return list
			.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
			.slice(-limit);
	}

	private recordGeminiNote(text: string, topicId: string) {
		const data = this.getData() ?? {};
		const recentGeminiNotes = appendRecentHistory(
			this.getRecentList('recentGeminiNotes', MAX_RECENT_NOTES),
			text,
			MAX_RECENT_NOTES,
		);
		const recentNotingTopics = appendRecentHistory(
			this.getRecentList('recentNotingTopics', MAX_RECENT_TOPICS),
			topicId,
			MAX_RECENT_TOPICS,
		);
		this.setData({
			...data,
			recentGeminiNotes,
			recentNotingTopics,
		});
	}

	@bindThis
	private async postGeminiNote() {
		const keywords = getLearnedKeywords(this.ai);
		const topic = pickNotingTopic({
			recentTopicIds: this.getRecentList('recentNotingTopics', MAX_RECENT_TOPICS),
			hasHints: keywords.length > 0,
		});
		const text = await this.fetchGeminiNote(topic, keywords);
		if (text) {
			try {
				await this.ai.post({ text });
				this.recordGeminiNote(text, topic.id);
			} catch (err: any) {
				this.log(`Gemini noting post failed (${err instanceof Error ? err.message : 'unknown'})`);
			}
		} else {
			this.postTemplate();
		}
	}

	private async fetchGeminiNote(topic?: NotingTopic, keywords?: string[]) {
		const customEmojiCatalog = config.geminiCustomEmojiEnabled
			? await getCustomEmojiCatalog(this.ai)
			: null;
		return generateGeminiNote({
			apiKey: config.geminiProApiKey!,
			model: config.geminiModel,
			basePrompt: config.notingGeminiPrompt,
			keywords: keywords ?? getLearnedKeywords(this.ai),
			recentNotes: this.getRecentList('recentGeminiNotes', MAX_RECENT_NOTES),
			topic,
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
