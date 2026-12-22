import { choosePool } from '../../builtin/runtime/index.js';
import { kindOf } from './token-filter.js';

/** 固有名詞を覚える確率の初期値 */
export const DEFAULT_PROPER_RATE = 0.6;

/** 0〜1 の数でなければ初期値にする */
export function resolveProperRate(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
		? value
		: DEFAULT_PROPER_RATE;
}

/**
 * 覚える語を1つ選ぶ。
 * 固有名詞と普通名詞のどちらから選ぶかを properRate の確率で決め(選んだ側に候補が無ければもう一方)、
 * 選んだ側の中から長い語が選ばれやすいように選ぶ。
 */
export function pickCandidate<T extends readonly string[] | { readonly token: readonly string[] }>(
	candidates: readonly T[],
	properRate: number,
	random: () => number = Math.random,
): T | undefined {
	const tokenOf = (candidate: T): readonly string[] =>
		Array.isArray(candidate) ? candidate : (candidate as { readonly token: readonly string[] }).token;
	const proper: T[] = [];
	const common: T[] = [];
	for (const candidate of candidates) {
		if (kindOf(tokenOf(candidate)) === 'proper') proper.push(candidate);
		else common.push(candidate);
	}

	const pool = choosePool(proper, common, properRate, random);
	if (pool.length === 0) return undefined;

	const rnd = Math.floor((1 - Math.sqrt(random())) * pool.length);
	return [...pool].sort((a, b) => ((tokenOf(a)[0]?.length ?? 0) < (tokenOf(b)[0]?.length ?? 0) ? 1 : -1))[rnd];
}

/**
 * 覚える形容詞(イ形容詞・ナ形容詞)を1つ選ぶ。
 * 重複を取り除き、長い語が選ばれやすいように選ぶ。
 */
export function pickAdjectiveCandidate(
	candidates: readonly string[],
	random: () => number = Math.random,
): string | undefined {
	const unique = Array.from(new Set(candidates));
	if (unique.length === 0) return undefined;

	const sorted = unique.sort((a, b) => b.length - a.length);
	const rnd = Math.floor((1 - Math.sqrt(random())) * sorted.length);
	return sorted[rnd];
}
