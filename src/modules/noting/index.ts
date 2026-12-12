import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import serifs from '@/serifs.js';
import { getLearnedKeywords, getLearnedAdjectives, genItemWithKeyword } from '@/utils/gen-item-with-keyword.js';
import config from '@/config.js';
import { pickNote } from './pick-note.js';

/** 10分ごとに、独り言を投稿する確率 */
const POST_RATE = 0.15;

/** 独り言を、学習した語句を使うテンプレートから選ぶ確率 */
const KEYWORD_NOTE_RATE = 0.3;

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
