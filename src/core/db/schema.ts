import type { AiDatabase } from './database.js';

export interface Migration {
	readonly version: number;
	readonly description: string;
	readonly sql: string;
}

/**
 * 全12テーブル(管理テーブル schema_migrations を含む)の初期スキーマ定義。
 * learned_adjectives / ignored_keywords / trend_buckets は主に extensions/ が利用するが、
 * DB スキーマの一元管理方針に従いここで一括作成する(v2-base 単体起動時は空テーブルとして共存)。
 */
const V1_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS kv_state (
	namespace TEXT NOT NULL,
	key TEXT NOT NULL,
	value_json TEXT NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (namespace, key)
);

CREATE TABLE IF NOT EXISTS friends (
	user_id TEXT PRIMARY KEY,
	name TEXT,
	love REAL NOT NULL DEFAULT 0,
	reversi_strength INTEGER,
	married INTEGER NOT NULL DEFAULT 0,
	per_modules_data_json TEXT NOT NULL DEFAULT '{}',
	user_cache_json TEXT NOT NULL DEFAULT '{}',
	extra_json TEXT NOT NULL DEFAULT '{}',
	updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS learned_keywords (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	keyword TEXT NOT NULL UNIQUE,
	normalized_key TEXT NOT NULL,
	kind TEXT,
	learned_at INTEGER NOT NULL,
	refreshed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_learned_keywords_normalized ON learned_keywords(normalized_key);
CREATE INDEX IF NOT EXISTS idx_learned_keywords_learned_at ON learned_keywords(learned_at);

CREATE TABLE IF NOT EXISTS learned_adjectives (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	keyword TEXT NOT NULL UNIQUE,
	stem TEXT,
	kind TEXT,
	learned_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_learned_adjectives_learned_at ON learned_adjectives(learned_at);
CREATE INDEX IF NOT EXISTS idx_learned_adjectives_stem ON learned_adjectives(stem);

CREATE TABLE IF NOT EXISTS ignored_keywords (
	raw_word TEXT PRIMARY KEY,
	normalized_key TEXT NOT NULL,
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ignored_keywords_normalized ON ignored_keywords(normalized_key);

CREATE TABLE IF NOT EXISTS trend_buckets (
	period TEXT NOT NULL,
	normalized_key TEXT NOT NULL,
	count INTEGER NOT NULL,
	surface_counts_json TEXT NOT NULL,
	PRIMARY KEY (period, normalized_key)
);

CREATE TABLE IF NOT EXISTS reminders (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	note_id TEXT,
	is_chat INTEGER NOT NULL,
	thing TEXT,
	quote_id TEXT,
	notify_at INTEGER,
	times INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL,
	extra_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_reminders_notify_at ON reminders(notify_at);
CREATE INDEX IF NOT EXISTS idx_reminders_user_id ON reminders(user_id);

CREATE TABLE IF NOT EXISTS timers (
	id TEXT PRIMARY KEY,
	module TEXT NOT NULL,
	fire_at INTEGER NOT NULL,
	payload_json TEXT NOT NULL,
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_timers_fire_at ON timers(fire_at);
CREATE INDEX IF NOT EXISTS idx_timers_module ON timers(module);

CREATE TABLE IF NOT EXISTS contexts (
	id TEXT PRIMARY KEY,
	is_chat INTEGER NOT NULL,
	note_id TEXT,
	user_id TEXT,
	module TEXT NOT NULL,
	key TEXT,
	data_json TEXT,
	expires_at INTEGER,
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contexts_note_id ON contexts(note_id);
CREATE INDEX IF NOT EXISTS idx_contexts_user_id ON contexts(user_id);
CREATE INDEX IF NOT EXISTS idx_contexts_module_key ON contexts(module, key);

CREATE TABLE IF NOT EXISTS game_sessions (
	id TEXT PRIMARY KEY,
	game_type TEXT NOT NULL,
	status TEXT NOT NULL,
	data_json TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_game_sessions_type_status ON game_sessions(game_type, status);

CREATE TABLE IF NOT EXISTS aichat_histories (
	post_id TEXT PRIMARY KEY,
	user_id TEXT,
	type TEXT NOT NULL,
	from_mention INTEGER NOT NULL,
	api TEXT,
	grounding INTEGER,
	history_json TEXT NOT NULL DEFAULT '[]',
	created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aichat_histories_created_at ON aichat_histories(created_at);
`;

export const MIGRATIONS: readonly Migration[] = [
	{
		version: 1,
		description: 'Initial v2 schema (12 tables including schema_migrations)',
		sql: V1_SCHEMA_SQL,
	},
];

export function applyMigrations(db: AiDatabase, nowMs: number = Date.now()): number {
	db.raw.exec(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			applied_at INTEGER NOT NULL
		)
	`);

	const appliedRows = db.raw
		.prepare('SELECT version FROM schema_migrations')
		.all() as { version: number }[];
	const applied = new Set(appliedRows.map((r) => r.version));

	let appliedCount = 0;
	for (const migration of MIGRATIONS) {
		if (applied.has(migration.version)) continue;
		db.transaction(() => {
			db.raw.exec(migration.sql);
			db.raw
				.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
				.run(migration.version, nowMs);
		});
		appliedCount++;
	}
	return appliedCount;
}
