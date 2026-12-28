import type { AiDatabase } from '../database.js';

export interface ContextRecord {
	id: string;
	isChat: boolean;
	noteId: string | null;
	userId: string | null;
	module: string;
	key: string | null;
	data: unknown;
	expiresAt: number | null;
	createdAt: number;
}

interface ContextRow {
	id: string;
	is_chat: number;
	note_id: string | null;
	user_id: string | null;
	module: string;
	key: string | null;
	data_json: string | null;
	expires_at: number | null;
	created_at: number;
}

function rowToRecord(row: ContextRow): ContextRecord {
	return {
		id: row.id,
		isChat: row.is_chat !== 0,
		noteId: row.note_id,
		userId: row.user_id,
		module: row.module,
		key: row.key,
		data: row.data_json === null ? undefined : (JSON.parse(row.data_json) as unknown),
		expiresAt: row.expires_at,
		createdAt: row.created_at,
	};
}

export class ContextsRepository {
	private readonly db: AiDatabase;

	constructor(db: AiDatabase) {
		this.db = db;
	}

	upsert(record: ContextRecord): void {
		this.db.prepare(
				`INSERT INTO contexts (id, is_chat, note_id, user_id, module, key, data_json, expires_at, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(id) DO UPDATE SET
				   is_chat = excluded.is_chat,
				   note_id = excluded.note_id,
				   user_id = excluded.user_id,
				   module = excluded.module,
				   key = excluded.key,
				   data_json = excluded.data_json,
				   expires_at = excluded.expires_at,
				   created_at = excluded.created_at`,
			)
			.run(
				record.id,
				record.isChat ? 1 : 0,
				record.noteId,
				record.userId,
				record.module,
				record.key,
				record.data === undefined ? null : JSON.stringify(record.data),
				record.expiresAt,
				record.createdAt,
			);
	}

	findByChatUser(userId: string): ContextRecord | undefined {
		const row = this.db.prepare('SELECT * FROM contexts WHERE is_chat = 1 AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
			.get(userId) as ContextRow | undefined;
		return row ? rowToRecord(row) : undefined;
	}

	findByNoteId(noteId: string): ContextRecord | undefined {
		const row = this.db.prepare('SELECT * FROM contexts WHERE is_chat = 0 AND note_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1')
			.get(noteId) as ContextRow | undefined;
		return row ? rowToRecord(row) : undefined;
	}

	listAll(): ContextRecord[] {
		const rows = this.db.prepare('SELECT * FROM contexts ORDER BY created_at ASC, rowid ASC')
			.all() as unknown as ContextRow[];
		return rows.map(rowToRecord);
	}

	deleteById(id: string): boolean {
		const res = this.db.prepare('DELETE FROM contexts WHERE id = ?').run(id);
		return Number(res.changes) > 0;
	}

	deleteByModuleAndKey(module: string, key: string | null): number {
		const res =
			key === null
				? this.db.prepare('DELETE FROM contexts WHERE module = ? AND key IS NULL').run(module)
				: this.db.prepare('DELETE FROM contexts WHERE module = ? AND key = ?').run(module, key);
		return Number(res.changes);
	}

	deleteChatByModuleAndUser(module: string, userId: string): number {
		const res = this.db
			.prepare('DELETE FROM contexts WHERE is_chat = 1 AND module = ? AND user_id = ?')
			.run(module, userId);
		return Number(res.changes);
	}

	purgeExpired(nowMs: number): number {
		const res = this.db.prepare('DELETE FROM contexts WHERE expires_at IS NOT NULL AND expires_at <= ?')
			.run(nowMs);
		return Number(res.changes);
	}
}
