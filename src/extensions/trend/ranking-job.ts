import type { NoteFile, TrendBucketRecord, TrendPeriod } from '../../core/index.js';
import type { BuiltinModuleContext } from '../../builtin/runtime/index.js';
import { extSerifs } from '../serifs-ext.js';
import { filterTrendKeywordsForLearning, learnTrendKeywords } from '../vocabulary-ext/learn-trend-keywords.js';
import { formatRankingAlt, renderRankingAsync, type TrendEntry } from './render-ranking.js';

const FULL_JAPANESE_CHAR = /[\u3040-\u309F\u30A0-\u30FF\p{Script=Han}]/u;
const ANY_JAPANESE_CHAR = /[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9F\p{Script=Han}]/u;

/** 同率時の並び順: 日本語を含む語を優先(全角を半角カタカナより優先)し、同じ側どうしは文字コード順 */
export function compareKeywordTieBreak(a: string, b: string): number {
	const aAny = ANY_JAPANESE_CHAR.test(a);
	const bAny = ANY_JAPANESE_CHAR.test(b);
	if (aAny !== bAny) return aAny ? -1 : 1;
	const aFull = FULL_JAPANESE_CHAR.test(a);
	const bFull = FULL_JAPANESE_CHAR.test(b);
	if (aFull !== bFull) return aFull ? -1 : 1;
	return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * TrendRepository のバケットレコード群から、上位ランキング(代表表記選定＋同率タイブレーク)を算出する。
 */
export function computeTrendEntries(
	buckets: readonly TrendBucketRecord[],
	limit: number = 10,
	minCount: number = 2,
): TrendEntry[] {
	const ranked: TrendEntry[] = [];
	for (const bucket of buckets) {
		if (bucket.count < minCount) continue;
		let keyword = bucket.normalizedKey;
		const entries = Object.entries(bucket.surfaceCounts);
		if (entries.length > 0) {
			let bestCount = -1;
			for (const [surface, vCount] of entries) {
				if (vCount > bestCount || (vCount === bestCount && compareKeywordTieBreak(surface, keyword) < 0)) {
					keyword = surface;
					bestCount = vCount;
				}
			}
		}
		ranked.push({ keyword, count: bucket.count });
	}

	return ranked
		.sort((a, b) => b.count - a.count || compareKeywordTieBreak(a.keyword, b.keyword))
		.slice(0, limit);
}

const RANKING_KV_NAMESPACE = 'trend.ranking';

function hasPostedMonthly(ctx: BuiltinModuleContext, year: number, month1Based: number): boolean {
	const newKey = `${year}-${String(month1Based).padStart(2, '0')}`;
	if (ctx.repos.kv.get<string>(RANKING_KV_NAMESPACE, 'lastMonthlyPosted') === newKey) {
		return true;
	}
	// 移行互換: 旧 moduleData.chart.data.lastMonthlyPosted (YYYY-M0)
	const legacy = ctx.repos.kv.get<{ data?: Record<string, unknown> }>('moduleData', 'chart');
	const legacyMonthKey = `${year}-${month1Based - 1}`;
	return legacy?.data?.lastMonthlyPosted === legacyMonthKey;
}

async function uploadRankingImage(
	ctx: BuiltinModuleContext,
	trend: readonly TrendEntry[],
	title: string,
	filename: string,
): Promise<NoteFile> {
	ctx.log('trend', `Trend ranking rendering (${filename})...`);
	const rankingImg = await renderRankingAsync(ctx.render, trend, title);
	const rankingFile = await ctx.client.upload<NoteFile>(rankingImg, {
		filename,
		contentType: 'image/png',
	});
	try {
		await ctx.client.api('drive/files/update', {
			fileId: rankingFile.id,
			comment: formatRankingAlt(trend, title),
		});
	} catch (err) {
		ctx.log('trend', `Failed to set alt text for trend ranking: ${String(err)}`);
	}
	return rankingFile;
}

/**
 * 23時台の「よく見かけた言葉」ランキング投稿を実行する。
 * 日曜は週次、月末日は月次も同じノートへまとめて添付する(最大3枚)。
 * 失敗時は取り出した集計を全期間復元して例外を再送出し、Scheduler のリトライ(最大3回・3分間隔)へ委ねる。
 */
export async function runTrendRankingPost(ctx: BuiltinModuleContext): Promise<void> {
	const nowMs = ctx.clock.nowMs();
	const jst = ctx.clock.jstParts(nowMs);
	const serverName = ctx.config.serverName;

	const includeWeekly = jst.dayOfWeek === 0;
	const includeMonthly = ctx.clock.isLastDayOfMonth(nowMs) && !hasPostedMonthly(ctx, jst.year, jst.month1);

	const periods: Array<{
		period: TrendPeriod;
		title: string;
		filename: string;
		formatFallback: (keywords: readonly string[]) => string;
	}> = [
		{
			period: 'daily',
			title: extSerifs.chart.trendTitle.daily(serverName),
			filename: 'trend-ranking.png',
			formatFallback: (keywords) => extSerifs.chart.trend(keywords),
		},
	];

	if (includeWeekly) {
		periods.push({
			period: 'weekly',
			title: extSerifs.chart.trendTitle.weekly(serverName),
			filename: 'trend-ranking-weekly.png',
			formatFallback: (keywords) => extSerifs.chart.weeklyTrendFallback(keywords, serverName),
		});
	}

	if (includeMonthly) {
		periods.push({
			period: 'monthly',
			title: extSerifs.chart.trendTitle.monthly(jst.month1, serverName),
			filename: 'trend-ranking-monthly.png',
			formatFallback: (keywords) => extSerifs.chart.monthlyTrendFallback(jst.month1, keywords, serverName),
		});
	}

	// await の前に全対象期間を原子的に取り出してリセット(投稿中の新規収集分を消さない)
	const snapshot = ctx.repos.trend.takeSnapshot(periods.map((p) => p.period));

	try {
		const takenPeriods = periods.map((entry) => {
			const buckets = snapshot.get(entry.period) ?? [];
			return {
				...entry,
				trend: computeTrendEntries(buckets, 10, 2),
			};
		});

		if (takenPeriods.every((entry) => entry.trend.length === 0)) {
			if (includeMonthly) {
				const newKey = `${jst.year}-${String(jst.month1).padStart(2, '0')}`;
				ctx.repos.kv.set(RANKING_KV_NAMESPACE, 'lastMonthlyPosted', newKey, nowMs);
			}
			return;
		}

		const fileIds: string[] = [];
		const fallbackLines: string[] = [];

		for (const entry of takenPeriods) {
			if (entry.trend.length === 0) continue;
			try {
				const rankingFile = await uploadRankingImage(ctx, entry.trend, entry.title, entry.filename);
				fileIds.push(rankingFile.id);
			} catch (err) {
				ctx.log('trend', `Failed to upload trend ranking (${entry.filename}): ${String(err)}`);
				fallbackLines.push(
					entry.formatFallback(entry.trend.slice(0, 5).map((t) => ctx.mfm.neutralize(t.keyword))),
				);
			}
		}

		const allRankedKeywords = takenPeriods.flatMap((entry) => entry.trend.map((t) => t.keyword));
		const learningTargets = ctx.config.keywordEnabled
			? filterTrendKeywordsForLearning(ctx.repos.keywords, allRankedKeywords)
			: [];
		const learnedSuffix = learningTargets.length > 0 ? `\n${extSerifs.chart.trendLearnedNote}` : '';

		const text =
			fileIds.length > 0
				? extSerifs.chart.trendPost(serverName) +
					learnedSuffix +
					(fallbackLines.length > 0 ? '\n\n' + fallbackLines.join('\n') : '')
				: fallbackLines.join('\n') + learnedSuffix;

		ctx.log('trend', 'Posting trend ranking...');
		await ctx.post(fileIds.length > 0 ? { text, fileIds } : { text });

		if (learningTargets.length > 0) {
			try {
				const { learned, refreshed } = learnTrendKeywords(ctx.repos.keywords, learningTargets, {
					now: nowMs,
				});
				ctx.log('trend', `Trend keywords learned: ${learned.length} new, ${refreshed.length} refreshed`);
			} catch (err) {
				ctx.log('trend', `Failed to learn trend keywords: ${String(err)}`);
			}
		}

		if (includeMonthly) {
			const newKey = `${jst.year}-${String(jst.month1).padStart(2, '0')}`;
			ctx.repos.kv.set(RANKING_KV_NAMESPACE, 'lastMonthlyPosted', newKey, nowMs);
		}
	} catch (err) {
		// 投稿失敗時は取り出した集計を全期間復元してリトライに委ねる(投稿済みノートの画像欠け防止のためアップロード済み画像は削除しない)
		ctx.repos.trend.restoreSnapshot(snapshot);
		ctx.log('trend', `Failed to post trend ranking: ${String(err)}`);
		throw err;
	}
}
