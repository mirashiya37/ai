import {
	normalizeKeyword,
	type AiModule,
	type InstalledHooks,
	type Note,
	type Repositories,
} from '../../core/index.js';
import type { BuiltinModuleContext } from '../../builtin/runtime/index.js';
import type { ExtensionsConfig } from '../config.js';
import {
	isBotNote,
	normalizeIgnoredKeywords,
	trendKeywordsOf,
} from '../vocabulary-ext/token-filter.js';
import { runTrendRankingPost } from './ranking-job.js';

/** タイムラインを収集する間隔(ミリ秒: 10分) */
export const COLLECT_INTERVAL_MS = 1000 * 60 * 10;

/** 1ページあたりの取得件数と、1回に遡るページ数の上限(最大1,000件) */
export const FETCH_LIMIT = 100;
export const FETCH_MAX_PAGES = 10;

/** ページネーションの連続取得の間隔(ミリ秒) */
const DEFAULT_FETCH_INTERVAL_MS = 50;

/** 同じ投稿を2回数えないために覚えておく投稿IDの数 */
const SEEN_NOTES_LIMIT = 2000;

const TREND_KV_NAMESPACE = 'trend';

export interface TrendNoteInput {
	readonly id: string;
	readonly userId?: string | undefined;
	readonly keywords: readonly string[];
}

/** Misskey の固定長時系列ID(aid/aidx)を前提に、id が baseline 以下(新しくない)かを判定する */
function isNotNewerThan(id: string, baseline: string): boolean {
	return id === baseline || (id.length === baseline.length && id <= baseline);
}

/**
 * タイムラインの投稿に出てきた語句を日次・週次・月次の各バケットへ同時に加算する。
 * - 1投稿に同じ語句が何回出ても1回
 * - userId が付いている場合は、1回の呼び出し(1収集周期)につき同一ユーザー・同一語句を1回まで
 * - すでに数えた投稿ID(seenNoteIds)はスキップ
 */
export function countTrendNotes(
	repos: Pick<Repositories, 'kv' | 'trend'>,
	notes: readonly TrendNoteInput[],
	nowMs: number = Date.now(),
): void {
	if (notes.length === 0) return;

	const storedSeen = repos.kv.get<string[]>(TREND_KV_NAMESPACE, 'seenNoteIds') ?? [];
	const seenNoteIds = [...storedSeen];
	const seenSet = new Set<string>(seenNoteIds);
	const seenUserKeyword = new Set<string>();
	const batchSurfaces: Map<string, string[]>[] = [];
	let added = false;

	for (const note of notes) {
		if (seenSet.has(note.id)) continue;
		seenSet.add(note.id);
		seenNoteIds.push(note.id);
		added = true;

		const noteKeySurfaces = new Map<string, string[]>();
		for (const surface of new Set(note.keywords)) {
			const key = normalizeKeyword(surface);
			const list = noteKeySurfaces.get(key);
			if (list != null) {
				list.push(surface);
			} else {
				noteKeySurfaces.set(key, [surface]);
			}
		}

		if (note.userId) {
			for (const key of Array.from(noteKeySurfaces.keys())) {
				const userKey = `${note.userId}\0${key}`;
				if (seenUserKeyword.has(userKey)) {
					noteKeySurfaces.delete(key);
				} else {
					seenUserKeyword.add(userKey);
				}
			}
		}

		if (noteKeySurfaces.size > 0) {
			batchSurfaces.push(noteKeySurfaces);
		}
	}

	if (!added) return;

	const commit = () => {
		if (batchSurfaces.length > 0) {
			repos.trend.recordBatch(['daily', 'weekly', 'monthly'], batchSurfaces);
		}
		repos.kv.set(TREND_KV_NAMESPACE, 'seenNoteIds', seenNoteIds.slice(-SEEN_NOTES_LIMIT), nowMs);
	};
	if ('transaction' in repos && typeof repos.transaction === 'function') {
		repos.transaction(commit);
	} else {
		commit();
	}
}

export interface TrendModuleOptions {
	readonly collectIntervalMs?: number | undefined;
	readonly fetchIntervalMs?: number | undefined;
}

export function createTrendModule(
	extConfig: Pick<ExtensionsConfig, 'trendIgnoredKeywords'>,
	options: TrendModuleOptions = {},
): AiModule<BuiltinModuleContext> {
	const collectIntervalMs = options.collectIntervalMs ?? COLLECT_INTERVAL_MS;
	const fetchIntervalMs = options.fetchIntervalMs ?? DEFAULT_FETCH_INTERVAL_MS;

	return {
		name: 'trend',
		install(ctx): InstalledHooks {
			if (ctx.config.chartEnabled === false) return {};

			let collecting = false;

			const getIgnored = (): Set<string> => {
				const forgotten = ctx.repos.keywords.listAllIgnored().map((r) => r.rawWord);
				const configured = extConfig.trendIgnoredKeywords;
				return normalizeIgnoredKeywords([...forgotten, ...configured]);
			};

			const fetchNotesSince = async (
				lastNoteId: string | null,
			): Promise<{ notes: Note[]; newestId: string | null }> => {
				const collected: Note[] = [];
				let untilId: string | undefined;
				let newestId: string | null = null;
				const maxPages = lastNoteId == null ? 1 : FETCH_MAX_PAGES;

				for (let page = 0; page < maxPages; page++) {
					if (page > 0 && fetchIntervalMs > 0) {
						await new Promise<void>((resolve) => setTimeout(resolve, fetchIntervalMs));
					}

					const params: Record<string, unknown> = { limit: FETCH_LIMIT };
					if (untilId != null) params.untilId = untilId;

					const tl = await ctx.client.api<Note[]>('notes/global-timeline', params);
					if (!Array.isArray(tl) || tl.length === 0) break;

					const firstId = tl[0]!.id;
					if (newestId == null && (lastNoteId == null || !isNotNewerThan(firstId, lastNoteId))) {
						newestId = firstId;
					}

					let reachedLast = false;
					for (const note of tl) {
						if (lastNoteId != null && isNotNewerThan(note.id, lastNoteId)) {
							reachedLast = true;
							break;
						}
						collected.push(note);
					}

					if (reachedLast || tl.length < FETCH_LIMIT) break;
					untilId = tl[tl.length - 1]!.id;
				}

				return { notes: collected, newestId };
			};

			const collect = async (): Promise<void> => {
				if (collecting) return;
				collecting = true;
				try {
					const lastNoteId = ctx.repos.kv.get<string | null>(TREND_KV_NAMESPACE, 'lastNoteId') ?? null;
					const { notes, newestId } = await fetchNotesSince(lastNoteId);
					if (newestId == null) return;

					const publicNotes = notes.filter(
						(note) =>
							note.userId !== ctx.account.id &&
							note.text != null &&
							note.visibility === 'public' &&
							note.cw == null,
					);

					const interestedNotes = publicNotes.filter((note) => !isBotNote(note));
					const botNoteCount = publicNotes.length - interestedNotes.length;

					if (interestedNotes.length > 0) {
						const ignored = getIgnored();
						const texts = interestedNotes.map((note) => ctx.mfm.strip(note.text ?? ''));
						const tokensOfNotes = await ctx.morph.tokenize(texts);

						const trendNotes: TrendNoteInput[] = interestedNotes.map((note, i) => {
							const tokens = tokensOfNotes[i] ?? [];
							return {
								id: note.id,
								userId: note.userId,
								keywords: trendKeywordsOf(tokens, ignored),
							};
						});

						// 集計バケット・seenNoteIds・lastNoteId を単一トランザクションで原子更新し、途中クラッシュによる二重計上を防ぐ
						ctx.repos.transaction(() => {
							countTrendNotes(ctx.repos, trendNotes, ctx.clock.nowMs());
							if (lastNoteId !== newestId) {
								ctx.repos.kv.set(TREND_KV_NAMESPACE, 'lastNoteId', newestId, ctx.clock.nowMs());
							}
						});
					} else if (lastNoteId !== newestId) {
						ctx.repos.kv.set(TREND_KV_NAMESPACE, 'lastNoteId', newestId, ctx.clock.nowMs());
					}
					ctx.log(
						'trend',
						`Collected ${notes.length} notes (${interestedNotes.length} target, ${botNoteCount} bot skipped)`,
					);
				} catch (err) {
					ctx.log('trend', `Failed to collect trend notes: ${String(err)}`);
				} finally {
					collecting = false;
				}
			};

			ctx.scheduler.registerIntervalJob('trend.collect', {
				minMs: collectIntervalMs,
				maxMs: collectIntervalMs,
				runImmediately: true,
				onRun: collect,
			});

			ctx.scheduler.registerDailyJob('chart.daily-trend-ranking', {
				hour: 23,
				retryLimit: 3,
				retryIntervalMs: 180_000,
				legacyKey: { module: 'chart', field: 'lastTrendPosted' },
				onRun: async () => {
					await runTrendRankingPost(ctx);
				},
			});

			return {};
		},
	};
}

export { computeTrendEntries, compareKeywordTieBreak, runTrendRankingPost } from './ranking-job.js';
export {
	formatRankingAlt,
	rankItems,
	renderRanking,
	renderRankingAsync,
	type RankedTrendEntry,
	type TrendEntry,
} from './render-ranking.js';
