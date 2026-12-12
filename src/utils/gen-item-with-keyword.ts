import type 藍 from '@/ai.js';
import { genItem, itemPrefixes, items } from '@/vocabulary.js';

/** 学習した名詞を使う確率 */
const KEYWORD_RATE = 0.3;

/** 修飾語に学習した形容詞を使う確率 */
const ADJECTIVE_RATE = 0.3;

/** 長すぎる語句はアンケートの選択肢などに収まらないので使わない */
export const KEYWORD_MAX_LENGTH = 10;

function getLearnedFromCollection(ai: 藍, collectionName: string, learnedBefore: number): string[] {
	return ai.getCollection(collectionName)
		.find()
		.filter(doc => doc.learnedAt < learnedBefore)
		.sort((a, b) => a.learnedAt - b.learnedAt || (a.keyword < b.keyword ? -1 : 1))
		.map(doc => doc.keyword);
}

/**
 * 学習済みの語句(名詞)を、学習した順に返す
 * @param learnedBefore 指定すると、これより前(ミリ秒)に学習した語句だけを返す。
 *                      同じ日は候補を変えたくない場合(おみくじなど)に、その日の0時を渡す。
 */
export function getLearnedKeywords(ai: 藍, learnedBefore = Infinity): string[] {
	return getLearnedFromCollection(ai, '_keyword_learnedKeywords', learnedBefore);
}

/**
 * 学習済みのイ形容詞を、学習した順に返す
 * @param learnedBefore 指定すると、これより前(ミリ秒)に学習した語句だけを返す。
 */
export function getLearnedAdjectives(ai: 藍, learnedBefore = Infinity): string[] {
	return getLearnedFromCollection(ai, '_keyword_learnedAdjectives', learnedBefore);
}

/**
 * genItem() の代わりに使う。一定の確率で、学習した名詞・形容詞を使ったアイテム名を返す。
 * seedrandom の rng を渡した場合も、同じ keywords / adjectives なら同じ結果になる。
 */
export function genItemWithKeyword(
	keywords: string[],
	rng: () => number = Math.random,
	adjectives: string[] = [],
): string {
	// これまでと同じ順番で引いて、これまでと同じ結果を作る
	const useKeyword = rng() < KEYWORD_RATE;
	const pick = rng();
	let noun: string | null = null;
	if (useKeyword && keywords.length > 0) {
		const validKeywords = keywords.filter(keyword => keyword.length <= KEYWORD_MAX_LENGTH);
		if (validKeywords.length > 0) noun = validKeywords[Math.floor(pick * validKeywords.length)];
	}
	let item: string;
	if (noun == null) item = genItem(rng);
	else if (Math.floor(rng() * 5) === 0) item = noun;
	else item = itemPrefixes[Math.floor(rng() * itemPrefixes.length)] + noun;

	// 形容詞の乱数は、そのあとで引く(形容詞が空なら、結果はこれまでと同じ)
	if (adjectives.length === 0) return item;
	const validAdjectives = adjectives.filter(adj => adj.length <= KEYWORD_MAX_LENGTH);
	if (validAdjectives.length === 0 || rng() >= ADJECTIVE_RATE) return item;
	const adjective = validAdjectives[Math.floor(rng() * validAdjectives.length)];
	return adjective + (noun ?? items[Math.floor(rng() * items.length)]);
}
