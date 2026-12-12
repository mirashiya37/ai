import { choosePool } from '@/utils/choose-pool.js';
import { kindOf } from './token-filter.js';

/** 固有名詞を覚える確率の初期値(config.json の keywordProperRate で変える) */
export const DEFAULT_PROPER_RATE = 0.6;

/** 0〜1 の数でなければ初期値にする(config.json には文字列で書かれることもあるので、数に直す) */
export function resolveProperRate(value: unknown): number {
	const rate = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : DEFAULT_PROPER_RATE;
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
