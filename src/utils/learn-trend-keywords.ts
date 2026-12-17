import type 藍 from '@/ai.js';
import { normalizeKeyword } from '@/utils/keyword-trend.js';
import { normalizeIgnoredKeywords } from '@/modules/keyword/token-filter.js';

export type LearnedKeywordDoc = {
	keyword: string;
	learnedAt: number;
	/** ランキング入り等で再学習した時刻(忘却までの期間リセット用。learnedAt は変えない) */
	refreshedAt?: number;
	/** 固有名詞・普通名詞・ランキング由来・会話で覚えた語(この項目を入れる前に覚えた語にはない) */
	kind?: 'proper' | 'common' | 'trend' | 'taught';
};

export function getIgnoredKeywordSet(ai: 藍): Set<string> {
	const doc = ai.moduleData?.findOne({ module: 'keyword' });
	const ignored = Array.isArray(doc?.data?.ignored) ? doc.data.ignored : [];
	return normalizeIgnoredKeywords(
		ignored.filter((k: unknown): k is string => typeof k === 'string'),
	);
}

/**
 * ランキング上位の語句一覧から、重複(NFKC・大小文字無視)と /forget 済み語句を除いた学習対象を返す。
 */
export function filterTrendKeywordsForLearning(ai: 藍, keywords: readonly string[]): string[] {
	const ignoredSet = getIgnoredKeywordSet(ai);
	const seen = new Set<string>();
	const targets: string[] = [];

	for (const raw of keywords) {
		if (typeof raw !== 'string') continue;
		const keyword = raw.trim();
		if (keyword.length === 0) continue;
		const key = normalizeKeyword(keyword);
		if (seen.has(key) || ignoredSet.has(key)) continue;
		seen.add(key);
		targets.push(keyword);
	}

	return targets;
}

/**
 * ランキング上位の語句を学習コレクションへ反映する。
 * - 未学習の語: 新規登録(learnedAt = now)
 * - すでに学習済みの語(NFKC・大小文字無視で照合): learnedAt は変えず refreshedAt = now を更新し、忘却までの期間をリセットする
 * - /forget 済みの語: スキップする
 */
export function learnTrendKeywords(
	ai: 藍,
	keywords: readonly string[],
	opts: { now?: number } = {},
): { learned: string[]; refreshed: string[] } {
	const targets = filterTrendKeywordsForLearning(ai, keywords);
	if (targets.length === 0) return { learned: [], refreshed: [] };

	const now = opts.now ?? Date.now();
	const collection = ai.getCollection('_keyword_learnedKeywords', {
		indices: ['userId'],
	});
	const existingByKey = new Map<string, LearnedKeywordDoc[]>();
	for (const doc of collection.find() as LearnedKeywordDoc[]) {
		if (typeof doc.keyword !== 'string') continue;
		const key = normalizeKeyword(doc.keyword);
		const list = existingByKey.get(key);
		if (list) {
			list.push(doc);
		} else {
			existingByKey.set(key, [doc]);
		}
	}

	const learned: string[] = [];
	const refreshed: string[] = [];

	for (const keyword of targets) {
		const key = normalizeKeyword(keyword);
		const existingList = existingByKey.get(key);
		if (existingList && existingList.length > 0) {
			for (const existing of existingList) {
				existing.refreshedAt = now;
				collection.update(existing);
			}
			refreshed.push(existingList[0].keyword);
		} else {
			const inserted = collection.insertOne({
				keyword,
				learnedAt: now,
				kind: 'trend',
			}) as LearnedKeywordDoc | undefined;
			existingByKey.set(key, [inserted ?? { keyword, learnedAt: now, kind: 'trend' }]);
			learned.push(keyword);
		}
	}

	return { learned, refreshed };
}
