import type { AiDatabase } from '../database.js';

export interface FriendRecord {
	userId: string;
	name: string | null;
	love: number;
	reversiStrength: number | null;
	married: boolean;
	perModulesData: Record<string, unknown>;
	userCache: Record<string, unknown>;
	extra: Record<string, unknown>;
	updatedAt: number;
}

interface FriendRow {
	user_id: string;
	name: string | null;
	love: number;
	reversi_strength: number | null;
	married: number;
	per_modules_data_json: string;
	user_cache_json: string;
	extra_json: string;
	updated_at: number;
}

function rowToRecord(row: FriendRow): FriendRecord {
	return {
		userId: row.user_id,
		name: row.name,
		love: row.love,
		reversiStrength: row.reversi_strength,
		married: row.married !== 0,
		perModulesData: JSON.parse(row.per_modules_data_json) as Record<string, unknown>,
		userCache: JSON.parse(row.user_cache_json) as Record<string, unknown>,
		extra: JSON.parse(row.extra_json) as Record<string, unknown>,
		updatedAt: row.updated_at,
	};
}

export class FriendsRepository {
	private readonly db: AiDatabase;
	private readonly cache = new Map<string, FriendRecord>();
	private cachedRollbackVersion: number;

	constructor(db: AiDatabase) {
		this.db = db;
		this.cachedRollbackVersion = db.getRollbackVersion();
	}

	private syncCacheVersion(): void {
		const ver = this.db.getRollbackVersion();
		if (ver !== this.cachedRollbackVersion) {
			this.cache.clear();
			this.cachedRollbackVersion = ver;
		}
	}

	getByUserId(userId: string): FriendRecord | undefined {
		this.syncCacheVersion();
		const cached = this.cache.get(userId);
		if (cached) return structuredClone(cached);

		const row = this.db.prepare('SELECT * FROM friends WHERE user_id = ?')
			.get(userId) as FriendRow | undefined;
		if (!row) return undefined;
		const record = rowToRecord(row);
		this.cache.set(userId, structuredClone(record));
		return record;
	}

	upsert(record: FriendRecord): void {
		this.syncCacheVersion();
		this.db.prepare(
				`INSERT INTO friends (
					user_id, name, love, reversi_strength, married,
					per_modules_data_json, user_cache_json, extra_json, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(user_id) DO UPDATE SET
					name = excluded.name,
					love = excluded.love,
					reversi_strength = excluded.reversi_strength,
					married = excluded.married,
					per_modules_data_json = excluded.per_modules_data_json,
					user_cache_json = excluded.user_cache_json,
					extra_json = excluded.extra_json,
					updated_at = excluded.updated_at`,
			)
			.run(
				record.userId,
				record.name,
				record.love,
				record.reversiStrength,
				record.married ? 1 : 0,
				JSON.stringify(record.perModulesData),
				JSON.stringify(record.userCache),
				JSON.stringify(record.extra),
				record.updatedAt,
			);
		this.cache.set(record.userId, structuredClone(record));
	}

	listAll(): FriendRecord[] {
		this.syncCacheVersion();
		const rows = this.db.prepare('SELECT * FROM friends ORDER BY user_id')
			.all() as unknown as FriendRow[];
		const records = rows.map(rowToRecord);
		for (const record of records) {
			this.cache.set(record.userId, structuredClone(record));
		}
		return records;
	}

	getCacheSize(): number {
		return this.cache.size;
	}

	delete(userId: string): boolean {
		this.syncCacheVersion();
		const res = this.db.prepare('DELETE FROM friends WHERE user_id = ?').run(userId);
		this.cache.delete(userId);
		return Number(res.changes) > 0;
	}
}
