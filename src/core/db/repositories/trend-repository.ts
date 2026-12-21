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
		this.db.raw
			.prepare(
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
		const existing = this.db.raw
			.prepare('SELECT count, surface_counts_json FROM trend_buckets WHERE period = ? AND normalized_key = ?')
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

	listByPeriod(period: TrendPeriod): TrendBucketRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM trend_buckets WHERE period = ? ORDER BY count DESC, normalized_key ASC')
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
				this.db.raw.prepare('DELETE FROM trend_buckets WHERE period = ?').run(period);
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
					const existing = this.db.raw
						.prepare(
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
