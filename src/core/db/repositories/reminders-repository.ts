import type { AiDatabase } from '../database.js';

export interface ReminderRecord {
	id: string;
	userId: string;
	noteId: string | null;
	isChat: boolean;
	thing: string | null;
	quoteId: string | null;
	notifyAt: number | null;
	times: number;
	createdAt: number;
	extra: Record<string, unknown>;
}

interface ReminderRow {
	id: string;
	user_id: string;
	note_id: string | null;
	is_chat: number;
	thing: string | null;
	quote_id: string | null;
	notify_at: number | null;
	times: number;
	created_at: number;
	extra_json: string;
}

function rowToRecord(row: ReminderRow): ReminderRecord {
	return {
		id: row.id,
		userId: row.user_id,
		noteId: row.note_id,
		isChat: row.is_chat !== 0,
		thing: row.thing,
		quoteId: row.quote_id,
		notifyAt: row.notify_at,
		times: row.times,
		createdAt: row.created_at,
		extra: JSON.parse(row.extra_json) as Record<string, unknown>,
	};
}

export class RemindersRepository {
	private readonly db: AiDatabase;

	constructor(db: AiDatabase) {
		this.db = db;
	}

	upsert(record: ReminderRecord): void {
		this.db.raw
			.prepare(
				`INSERT INTO reminders (
					id, user_id, note_id, is_chat, thing, quote_id, notify_at, times, created_at, extra_json
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					user_id = excluded.user_id,
					note_id = excluded.note_id,
					is_chat = excluded.is_chat,
					thing = excluded.thing,
					quote_id = excluded.quote_id,
					notify_at = excluded.notify_at,
					times = excluded.times,
					created_at = excluded.created_at,
					extra_json = excluded.extra_json`,
			)
			.run(
				record.id,
				record.userId,
				record.noteId,
				record.isChat ? 1 : 0,
				record.thing,
				record.quoteId,
				record.notifyAt,
				record.times,
				record.createdAt,
				JSON.stringify(record.extra),
			);
	}

	getById(id: string): ReminderRecord | undefined {
		const row = this.db.raw
			.prepare('SELECT * FROM reminders WHERE id = ?')
			.get(id) as ReminderRow | undefined;
		return row ? rowToRecord(row) : undefined;
	}

	listByUser(userId: string): ReminderRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM reminders WHERE user_id = ? ORDER BY created_at, id')
			.all(userId) as unknown as ReminderRow[];
		return rows.map(rowToRecord);
	}

	listDue(nowMs: number): ReminderRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM reminders WHERE notify_at IS NOT NULL AND notify_at <= ? ORDER BY notify_at')
			.all(nowMs) as unknown as ReminderRow[];
		return rows.map(rowToRecord);
	}

	listAll(): ReminderRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM reminders ORDER BY created_at, id')
			.all() as unknown as ReminderRow[];
		return rows.map(rowToRecord);
	}

	delete(id: string): boolean {
		const res = this.db.raw.prepare('DELETE FROM reminders WHERE id = ?').run(id);
		return Number(res.changes) > 0;
	}
}
