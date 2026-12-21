import type { AiDatabase } from '../database.js';

export interface TimerRecord {
	id: string;
	module: string;
	fireAt: number;
	payload: unknown;
	createdAt: number;
}

interface TimerRow {
	id: string;
	module: string;
	fire_at: number;
	payload_json: string;
	created_at: number;
}

function rowToRecord(row: TimerRow): TimerRecord {
	return {
		id: row.id,
		module: row.module,
		fireAt: row.fire_at,
		payload: JSON.parse(row.payload_json) as unknown,
		createdAt: row.created_at,
	};
}

export class TimersRepository {
	private readonly db: AiDatabase;

	constructor(db: AiDatabase) {
		this.db = db;
	}

	upsert(record: TimerRecord): void {
		this.db.raw
			.prepare(
				`INSERT INTO timers (id, module, fire_at, payload_json, created_at)
				 VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT(id) DO UPDATE SET
				   module = excluded.module,
				   fire_at = excluded.fire_at,
				   payload_json = excluded.payload_json,
				   created_at = excluded.created_at`,
			)
			.run(
				record.id,
				record.module,
				record.fireAt,
				JSON.stringify(record.payload ?? null),
				record.createdAt,
			);
	}

	listDue(nowMs: number): TimerRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM timers WHERE fire_at <= ? ORDER BY fire_at, id')
			.all(nowMs) as unknown as TimerRow[];
		return rows.map(rowToRecord);
	}

	listAll(): TimerRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM timers ORDER BY fire_at, id')
			.all() as unknown as TimerRow[];
		return rows.map(rowToRecord);
	}

	delete(id: string): boolean {
		const res = this.db.raw.prepare('DELETE FROM timers WHERE id = ?').run(id);
		return Number(res.changes) > 0;
	}
}
