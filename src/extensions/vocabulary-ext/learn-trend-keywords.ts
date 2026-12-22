import { normalizeKeyword, type KeywordsRepository } from '../../core/index.js';
import { normalizeIgnoredKeywords } from './token-filter.js';

export function getIgnoredKeywordSet(repo: Pick<KeywordsRepository, 'listAllIgnored'>): Set<string> {
	return normalizeIgnoredKeywords(repo.listAllIgnored().map((r) => r.rawWord));
}

/**
 * ランキング上位の語句一覧から、重複(NFKC・大小文字無視)と /forget 済み語句を除いた学習対象を返す。
 */
export function filterTrendKeywordsForLearning(
	repo: Pick<KeywordsRepository, 'listAllIgnored'>,
	keywords: readonly string[],
): string[] {
	const ignoredSet = getIgnoredKeywordSet(repo);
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
 * ランキング上位の語句を学習リポジトリへ反映する。
 * - 未学習の語: 新規登録(learnedAt = now, kind = 'trend')
 * - すでに学習済みの語(NFKC・大小文字無視で照合): learnedAt は変えず refreshedAt = now を更新
 * - /forget 済みの語: スキップする
 */
export function learnTrendKeywords(
	repo: Pick<
		KeywordsRepository,
		'listAllIgnored' | 'findKeywordsByNormalized' | 'refreshKeywordByNormalized' | 'insertKeyword'
	>,
	keywords: readonly string[],
	opts: { readonly now?: number | undefined } = {},
): { readonly learned: string[]; readonly refreshed: string[] } {
	const targets = filterTrendKeywordsForLearning(repo, keywords);
	if (targets.length === 0) return { learned: [], refreshed: [] };

	const now = opts.now ?? Date.now();
	const learned: string[] = [];
	const refreshed: string[] = [];

	for (const keyword of targets) {
		const existing = repo.findKeywordsByNormalized(keyword);
		if (existing.length > 0) {
			repo.refreshKeywordByNormalized(keyword, now);
			refreshed.push(existing[0]!.keyword);
		} else {
			repo.insertKeyword({
				keyword,
				kind: 'trend',
				learnedAt: now,
			});
			learned.push(keyword);
		}
	}

	return { learned, refreshed };
}
