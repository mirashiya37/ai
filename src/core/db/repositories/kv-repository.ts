import type { AiDatabase } from '../database.js';

export interface KvEntry<T = unknown> {
	namespace: string;
	key: string;
	value: T;
	updatedAt: number;
}

export class KvRepository {
	private readonly db: AiDatabase;

	constructor(db: AiDatabase) {
		this.db = db;
	}

	get<T = unknown>(namespace: string, key: string): T | undefined {
		const row = this.db.raw
			.prepare('SELECT value_json FROM kv_state WHERE namespace = ? AND key = ?')
			.get(namespace, key) as { value_json: string } | undefined;
		if (!row) return undefined;
		return JSON.parse(row.value_json) as T;
	}

	set(namespace: string, key: string, value: unknown, nowMs: number = Date.now()): void {
		this.db.raw
			.prepare(
				`INSERT INTO kv_state (namespace, key, value_json, updated_at)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT(namespace, key) DO UPDATE SET
				   value_json = excluded.value_json,
				   updated_at = excluded.updated_at`,
			)
			.run(namespace, key, JSON.stringify(value), nowMs);
	}

	delete(namespace: string, key: string): boolean {
		const res = this.db.raw
			.prepare('DELETE FROM kv_state WHERE namespace = ? AND key = ?')
			.run(namespace, key);
		return Number(res.changes) > 0;
	}

	listByNamespace<T = unknown>(namespace: string): KvEntry<T>[] {
		const rows = this.db.raw
			.prepare('SELECT namespace, key, value_json, updated_at FROM kv_state WHERE namespace = ? ORDER BY key')
			.all(namespace) as { namespace: string; key: string; value_json: string; updated_at: number }[];
		return rows.map((row) => ({
			namespace: row.namespace,
			key: row.key,
			value: JSON.parse(row.value_json) as T,
			updatedAt: row.updated_at,
		}));
	}
}
