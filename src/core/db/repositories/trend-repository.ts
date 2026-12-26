import type { AiDatabase } from '../database.js';
import { normalizeKeyword } from './keywords-repository.js';

export type TrendPeriod = 'daily' | 'weekly' | 'monthly';

export interface TrendBucketRecord {
	period: TrendPeriod;
	normalizedKey: string;
	count: number;
	surfaceCounts: Record<string, number>;
}

interface TrendBucketRow {
	period: string;
	normalized_key: string;
	count: number;
	surface_counts_json: string;
}

function parseSurfaceCounts(json: string): Record<string, number> {
	const raw = JSON.parse(json) as Record<string, number>;
	const safe: Record<string, number> = Object.create(null) as Record<string, number>;
	for (const [k, v] of Object.entries(raw)) {
		safe[k] = v;
	}
	return safe;
}

function rowToBucket(row: TrendBucketRow): TrendBucketRecord {
	return {
		period: row.period as TrendPeriod,
		normalizedKey: row.normalized_key,
		count: row.count,
		surfaceCounts: parseSurfaceCounts(row.surface_counts_json),
	};
}

export class TrendRepository {
	private readonly db: AiDatabase;

	constructor(db: AiDatabase) {
		this.db = db;
	}

	upsertBucket(record: TrendBucketRecord): void {
		this.db.prepare(
				`INSERT INTO trend_buckets (period, normalized_key, count, surface_counts_json)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT(period, normalized_key) DO UPDATE SET
				   count = excluded.count,
				   surface_counts_json = excluded.surface_counts_json`,
			)
			.run(
				record.period,
				record.normalizedKey,
				record.count,
				JSON.stringify(record.surfaceCounts),
			);
	}

	increment(period: TrendPeriod, surface: string, delta: number = 1): void {
		const key = normalizeKeyword(surface);
		const existing = this.db.prepare('SELECT count, surface_counts_json FROM trend_buckets WHERE period = ? AND normalized_key = ?')
			.get(period, key) as { count: number; surface_counts_json: string } | undefined;

		if (!existing) {
			const counts: Record<string, number> = Object.create(null) as Record<string, number>;
			counts[surface] = delta;
			this.upsertBucket({ period, normalizedKey: key, count: delta, surfaceCounts: counts });
			return;
		}

		const counts = parseSurfaceCounts(existing.surface_counts_json);
		counts[surface] = (counts[surface] ?? 0) + delta;
		this.upsertBucket({
			period,
			normalizedKey: key,
			count: existing.count + delta,
			surfaceCounts: counts,
		});
	}

	/**
	 * 1件以上の投稿から抽出した正規化キーごとの表記一覧を、指定期間バケットへ原子的に加算する。
	 * 先にメモリ上で正規化キーごとに集約してから (period, key) 単位で 1 回だけ SELECT / UPSERT する。
	 * 同一投稿内に同一正規化キーの表記ゆれが複数あっても、投稿数(count)は +1 のみ加算し、各表記の出現数を +1 する。
	 */
	recordBatch(
		periods: readonly TrendPeriod[],
		notesSurfaces: readonly ReadonlyMap<string, readonly string[]>[],
	): void {
		if (notesSurfaces.length === 0 || periods.length === 0) return;

		const aggregated = new Map<string, { countDelta: number; surfaceDeltas: Record<string, number> }>();
		for (const noteKeySurfaces of notesSurfaces) {
			for (const [key, surfaces] of noteKeySurfaces.entries()) {
				if (surfaces.length === 0) continue;
				let entry = aggregated.get(key);
				if (!entry) {
					entry = { countDelta: 0, surfaceDeltas: Object.create(null) as Record<string, number> };
					aggregated.set(key, entry);
				}
				entry.countDelta += 1;
				for (const surface of surfaces) {
					entry.surfaceDeltas[surface] = (entry.surfaceDeltas[surface] ?? 0) + 1;
				}
			}
		}

		if (aggregated.size === 0) return;

		this.db.transaction(() => {
			const selectStmt = this.db.prepare(
				'SELECT count, surface_counts_json FROM trend_buckets WHERE period = ? AND normalized_key = ?',
			);
			const upsertStmt = this.db.prepare(
				`INSERT INTO trend_buckets (period, normalized_key, count, surface_counts_json)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT(period, normalized_key) DO UPDATE SET
				   count = excluded.count,
				   surface_counts_json = excluded.surface_counts_json`,
			);

			for (const period of periods) {
				for (const [key, delta] of aggregated.entries()) {
					const existing = selectStmt.get(period, key) as
						| { count: number; surface_counts_json: string }
						| undefined;
					const counts = existing
						? parseSurfaceCounts(existing.surface_counts_json)
						: (Object.create(null) as Record<string, number>);
					for (const [surface, c] of Object.entries(delta.surfaceDeltas)) {
						counts[surface] = (counts[surface] ?? 0) + c;
					}
					upsertStmt.run(period, key, (existing?.count ?? 0) + delta.countDelta, JSON.stringify(counts));
				}
			}
		});
	}

	listByPeriod(period: TrendPeriod): TrendBucketRecord[] {
		const rows = this.db.prepare('SELECT * FROM trend_buckets WHERE period = ? ORDER BY count DESC, normalized_key ASC')
			.all(period) as unknown as TrendBucketRow[];
		return rows.map(rowToBucket);
	}

	/**
	 * 指定期間のバケットを原子的に取り出してクリアする(23時ランキング投稿用)。
	 */
	takeSnapshot(periods: readonly TrendPeriod[]): Map<TrendPeriod, TrendBucketRecord[]> {
		return this.db.transaction(() => {
			const snapshot = new Map<TrendPeriod, TrendBucketRecord[]>();
			for (const period of periods) {
				const items = this.listByPeriod(period);
				snapshot.set(period, items);
				this.db.prepare('DELETE FROM trend_buckets WHERE period = ?').run(period);
			}
			return snapshot;
		});
	}

	/**
	 * 投稿失敗時にスナップショットを現在のバケットへ合算復元する(途中収集分を消さない)。
	 */
	restoreSnapshot(snapshot: ReadonlyMap<TrendPeriod, readonly TrendBucketRecord[]>): void {
		this.db.transaction(() => {
			for (const [period, items] of snapshot.entries()) {
				for (const item of items) {
					const existing = this.db.prepare(
							'SELECT count, surface_counts_json FROM trend_buckets WHERE period = ? AND normalized_key = ?',
						)
						.get(period, item.normalizedKey) as
						| { count: number; surface_counts_json: string }
						| undefined;

					if (!existing) {
						this.upsertBucket(item);
					} else {
						const merged = parseSurfaceCounts(existing.surface_counts_json);
						for (const [surface, c] of Object.entries(item.surfaceCounts)) {
							merged[surface] = (merged[surface] ?? 0) + c;
						}
						this.upsertBucket({
							period,
							normalizedKey: item.normalizedKey,
							count: existing.count + item.count,
							surfaceCounts: merged,
						});
					}
				}
			}
		});
	}
}
