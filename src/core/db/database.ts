import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { applyMigrations } from './schema.js';

export interface OpenDatabaseOptions {
	/** SQLite ファイルパス、または ':memory:' */
	filePath: string;
	/** マイグレーション自動適用(既定: true) */
	migrate?: boolean | undefined;
}

export class AiDatabase {
	public readonly raw: DatabaseSync;
	public readonly filePath: string;
	private readonly stmtCache = new Map<string, StatementSync>();
	private closed = false;
	private txDepth = 0;
	private rollbackVersion = 0;

	constructor(raw: DatabaseSync, filePath: string) {
		this.raw = raw;
		this.filePath = filePath;
	}

	/**
	 * トランザクション／SAVEPOINT のロールバック発生回数を返す。
	 * Repository のインメモリキャッシュ整合性チェックに使用する。
	 */
	getRollbackVersion(): number {
		return this.rollbackVersion;
	}

	/**
	 * 静的 SQL 文字列をキーに Prepared Statement をキャッシュして返す。
	 * 動的に SQL 文字列を組み立てるクエリ(IN 句の可変展開等)には `raw.prepare()` を使うこと。
	 */
	prepare(sql: string): StatementSync {
		let stmt = this.stmtCache.get(sql);
		if (!stmt) {
			stmt = this.raw.prepare(sql);
			this.stmtCache.set(sql, stmt);
		}
		return stmt;
	}

	/**
	 * トランザクション内で処理を実行する(ネスト時は SAVEPOINT を使用)。
	 * 例外発生時は自動的に ROLLBACK する。
	 */
	transaction<T>(fn: () => T): T {
		const isOuter = this.txDepth === 0;
		const savepointName = `sp_${this.txDepth}`;
		this.raw.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepointName}`);
		this.txDepth++;
		try {
			const result = fn();
			this.raw.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${savepointName}`);
			return result;
		} catch (err) {
			try {
				this.raw.exec(
					isOuter
						? 'ROLLBACK'
						: `ROLLBACK TO SAVEPOINT ${savepointName}; RELEASE SAVEPOINT ${savepointName}`,
				);
				this.rollbackVersion++;
			} catch {
				// すでにロールバック済み等の場合は元のエラーを優先
			}
			throw err;
		} finally {
			this.txDepth--;
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.stmtCache.clear();
		this.raw.close();
	}
}

export function openDatabase(options: OpenDatabaseOptions): AiDatabase {
	const { filePath, migrate = true } = options;
	const isMemory = filePath === ':memory:';

	if (!isMemory) {
		const dir = path.dirname(filePath);
		fs.mkdirSync(dir, { recursive: true });
	}

	const raw = new DatabaseSync(filePath);
	if (!isMemory) {
		raw.exec('PRAGMA journal_mode = WAL');
	}
	raw.exec('PRAGMA busy_timeout = 5000');
	raw.exec('PRAGMA foreign_keys = ON');
	raw.exec('PRAGMA synchronous = NORMAL');

	const db = new AiDatabase(raw, filePath);
	if (migrate) {
		applyMigrations(db);
	}
	return db;
}
