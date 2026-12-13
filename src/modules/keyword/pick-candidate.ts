import { choosePool } from '@/utils/choose-pool.js';
import { kindOf } from './token-filter.js';

/** 固有名詞を覚える確率の初期値(config.json の keywordProperRate で変える) */
export const DEFAULT_PROPER_RATE = 0.6;

/** 0〜1 の数でなければ初期値にする */
export function resolveProperRate(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : DEFAULT_PROPER_RATE;
}

/**
 * 覚える語を1つ選ぶ。
 * まず、固有名詞と普通名詞のどちらから選ぶかを、properRate の確率で決める(選んだほうに候補がなければ、もう一方から選ぶ)。
 * そのあと、選んだ側の中から、長い語が選ばれやすいように選ぶ。
 * @param candidates まだ覚えていない語のトークン(または `{ token }` を持つ候補。同じ語が複数あってもよい)
 * @param random 0以上1未満の乱数
 */
export function pickCandidate<T extends string[] | { token: string[] }>(
	candidates: T[],
	properRate: number,
	random: () => number = Math.random
): T | undefined {
	const tokenOf = (candidate: T): string[] => Array.isArray(candidate) ? candidate : candidate.token;
	const proper: T[] = [];
	const common: T[] = [];
	for (const candidate of candidates) {
		if (kindOf(tokenOf(candidate)) === 'proper') proper.push(candidate);
		else common.push(candidate);
	}

	const pool = choosePool(proper, common, properRate, random);
	if (pool.length === 0) return undefined;

	const rnd = Math.floor((1 - Math.sqrt(random())) * pool.length);
	return pool.sort((a, b) => tokenOf(a)[0].length < tokenOf(b)[0].length ? 1 : -1)[rnd];
}

/**
 * 覚える形容詞(イ形容詞・ナ形容詞)を1つ選ぶ。
 * 頻出するありふれた語ばかり選ばれないよう重複を取り除き、長い語が選ばれやすいように選ぶ。
 * @param candidates まだ覚えていない形容詞の候補(重複を含んでよい)
 * @param random 0以上1未満の乱数
 */
export function pickAdjectiveCandidate(
	candidates: readonly string[],
	random: () => number = Math.random
): string | undefined {
	const unique = Array.from(new Set(candidates));
	if (unique.length === 0) return undefined;

	const sorted = unique.sort((a, b) => b.length - a.length);
	const rnd = Math.floor((1 - Math.sqrt(random())) * sorted.length);
	return sorted[rnd];
}
