import type { AiDatabase } from '../database.js';

export type GameType = 'guessing' | 'kazutori';
export type GameStatus = 'active' | 'ended';

export interface GameSessionRecord {
	id: string;
	gameType: GameType;
	status: GameStatus;
	data: Record<string, unknown>;
	createdAt: number;
	updatedAt: number;
}

interface GameSessionRow {
	id: string;
	game_type: string;
	status: string;
	data_json: string;
	created_at: number;
	updated_at: number;
}

function rowToRecord(row: GameSessionRow): GameSessionRecord {
	return {
		id: row.id,
		gameType: row.game_type as GameType,
		status: row.status as GameStatus,
		data: JSON.parse(row.data_json) as Record<string, unknown>,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export class GameSessionsRepository {
	private readonly db: AiDatabase;

	constructor(db: AiDatabase) {
		this.db = db;
	}

	upsert(record: GameSessionRecord): void {
		this.db.raw
			.prepare(
				`INSERT INTO game_sessions (id, game_type, status, data_json, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?)
				 ON CONFLICT(id) DO UPDATE SET
				   game_type = excluded.game_type,
				   status = excluded.status,
				   data_json = excluded.data_json,
				   created_at = excluded.created_at,
				   updated_at = excluded.updated_at`,
			)
			.run(
				record.id,
				record.gameType,
				record.status,
				JSON.stringify(record.data),
				record.createdAt,
				record.updatedAt,
			);
	}

	listByType(gameType: GameType, status?: GameStatus): GameSessionRecord[] {
		const rows = status
			? (this.db.raw
					.prepare('SELECT * FROM game_sessions WHERE game_type = ? AND status = ? ORDER BY created_at, id')
					.all(gameType, status) as unknown as GameSessionRow[])
			: (this.db.raw
					.prepare('SELECT * FROM game_sessions WHERE game_type = ? ORDER BY created_at, id')
					.all(gameType) as unknown as GameSessionRow[]);
		return rows.map(rowToRecord);
	}

	delete(id: string): boolean {
		const res = this.db.raw.prepare('DELETE FROM game_sessions WHERE id = ?').run(id);
		return Number(res.changes) > 0;
	}
}
