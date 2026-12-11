import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import Message from '@/message.js';
import serifs from '@/serifs.js';
import seedrandom from 'seedrandom';
import { getLearnedKeywords, getLearnedAdjectives, genItemWithKeyword } from '@/utils/gen-item-with-keyword.js';

export const blessing = [
	'藍吉',
	'ヨタ吉',
	'ゼタ吉',
	'エクサ吉',
	'ペタ吉',
	'テラ吉',
	'ギガ吉',
	'メガ吉',
	'キロ吉',
	'ヘクト吉',
	'デカ吉',
	'デシ吉',
	'センチ吉',
	'ミリ吉',
	'マイクロ吉',
	'ナノ吉',
	'ピコ吉',
	'フェムト吉',
	'アト吉',
	'ゼプト吉',
	'ヨクト吉',
	'超吉',
	'大大吉',
	'大吉',
	'吉',
	'中吉',
	'小吉',
	'凶',
	'大凶',
];

export default class extends Module {
	public readonly name = 'fortune';

	@bindThis
	public install() {
		return {
			mentionHook: this.mentionHook
		};
	}

	@bindThis
	private async mentionHook(msg: Message) {
		if (msg.includes(['占', 'うらな', '運勢', 'おみくじ'])) {
			const date = new Date();
			const seed = `${date.getFullYear()}/${date.getMonth()}/${date.getDate()}@${msg.userId}`;
			const rng = seedrandom(seed);
			const omikuji = blessing[Math.floor(rng() * blessing.length)];
			// 同じ日は結果が変わらないよう、その日の0時より前に学習した語句だけを候補にする
			const startOfToday = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
			const item = genItemWithKeyword(getLearnedKeywords(this.ai, startOfToday), rng, getLearnedAdjectives(this.ai, startOfToday));
			msg.reply(`**${omikuji}🎉**\nラッキーアイテム: ${item}`, {
				cw: serifs.fortune.cw(msg.friend.name)
			});
			return true;
		} else {
			return false;
		}
	}
}
