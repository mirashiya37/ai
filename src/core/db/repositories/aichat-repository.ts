import type { AiDatabase } from '../database.js';

export interface AiChatHistoryMessage {
	role: string;
	content: string;
}

export interface AiChatHistoryRecord {
	postId: string;
	userId: string | null;
	type: string;
	fromMention: boolean;
	api: string | null;
	grounding: boolean | null;
	history: AiChatHistoryMessage[];
	createdAt: number;
}

interface AiChatHistoryRow {
	post_id: string;
	user_id: string | null;
	type: string;
	from_mention: number;
	api: string | null;
	grounding: number | null;
	history_json: string;
	created_at: number;
}

function rowToRecord(row: AiChatHistoryRow): AiChatHistoryRecord {
	return {
		postId: row.post_id,
		userId: row.user_id,
		type: row.type,
		fromMention: row.from_mention !== 0,
		api: row.api,
		grounding: row.grounding === null ? null : row.grounding !== 0,
		history: JSON.parse(row.history_json) as AiChatHistoryMessage[],
		createdAt: row.created_at,
	};
}

export class AiChatRepository {
	private readonly db: AiDatabase;

	constructor(db: AiDatabase) {
		this.db = db;
	}

	upsert(record: AiChatHistoryRecord): void {
		this.db.raw
			.prepare(
				`INSERT INTO aichat_histories (
					post_id, user_id, type, from_mention, api, grounding, history_json, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(post_id) DO UPDATE SET
					user_id = excluded.user_id,
					type = excluded.type,
					from_mention = excluded.from_mention,
					api = excluded.api,
					grounding = excluded.grounding,
					history_json = excluded.history_json,
					created_at = excluded.created_at`,
			)
			.run(
				record.postId,
				record.userId,
				record.type,
				record.fromMention ? 1 : 0,
				record.api,
				record.grounding === null ? null : record.grounding ? 1 : 0,
				JSON.stringify(record.history),
				record.createdAt,
			);
	}

	getByPostId(postId: string): AiChatHistoryRecord | undefined {
		const row = this.db.raw
			.prepare('SELECT * FROM aichat_histories WHERE post_id = ?')
			.get(postId) as AiChatHistoryRow | undefined;
		return row ? rowToRecord(row) : undefined;
	}

	listAll(): AiChatHistoryRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM aichat_histories ORDER BY created_at, post_id')
			.all() as unknown as AiChatHistoryRow[];
		return rows.map(rowToRecord);
	}

	deleteByPostId(postId: string): boolean {
		const res = this.db.raw
			.prepare('DELETE FROM aichat_histories WHERE post_id = ?')
			.run(postId);
		return Number(res.changes) > 0;
	}

	deleteOlderThan(cutoffMs: number): number {
		const res = this.db.raw
			.prepare('DELETE FROM aichat_histories WHERE created_at < ?')
			.run(cutoffMs);
		return Number(res.changes);
	}
}
