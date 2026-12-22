import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	createRepositories,
	exportToLegacy,
	migrateFromLegacy,
	openDatabase,
	type AiDatabase,
	type LogFn,
	type MigrationReport,
} from './core/index.js';

function formatBackupTimestamp(nowMs: number = Date.now()): string {
	// JST ベースの YYYYMMDD-HHMMSS
	const d = new Date(nowMs + 9 * 60 * 60 * 1000);
	const y = d.getUTCFullYear();
	const m = String(d.getUTCMonth() + 1).padStart(2, '0');
	const day = String(d.getUTCDate()).padStart(2, '0');
	const h = String(d.getUTCHours()).padStart(2, '0');
	const min = String(d.getUTCMinutes()).padStart(2, '0');
	const sec = String(d.getUTCSeconds()).padStart(2, '0');
	return `${y}${m}${day}-${h}${min}${sec}`;
}

function backupFileIfExists(filePath: string, tag: string, ts: string): string | null {
	if (!fs.existsSync(filePath)) return null;
	const dest = `${filePath}.${tag}-${ts}`;
	fs.copyFileSync(filePath, dest);
	return dest;
}

function writeFileAtomic(filePath: string, content: string): void {
	const dir = path.dirname(filePath);
	fs.mkdirSync(dir, { recursive: true });
	const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
	try {
		fs.writeFileSync(tmp, content, 'utf8');
		fs.renameSync(tmp, filePath);
	} catch (err) {
		try {
			if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
		} catch {
			// ignore cleanup error
		}
		throw err;
	}
}

/**
 * SQLite DB が実質空(移行前)かどうかを判定する。
 * friends / learned_keywords / reminders / trend_buckets / kv_state(meta, moduleData) を検査する。
 */
export function isDatabaseEffectivelyEmpty(db: AiDatabase): boolean {
	const countTable = (sql: string): number => {
		const row = db.raw.prepare(sql).get() as { cnt: number } | undefined;
		return Number(row?.cnt ?? 0);
	};
	return (
		countTable('SELECT COUNT(*) AS cnt FROM friends') === 0 &&
		countTable('SELECT COUNT(*) AS cnt FROM learned_keywords') === 0 &&
		countTable('SELECT COUNT(*) AS cnt FROM reminders') === 0 &&
		countTable('SELECT COUNT(*) AS cnt FROM trend_buckets') === 0 &&
		countTable("SELECT COUNT(*) AS cnt FROM kv_state WHERE namespace IN ('meta', 'moduleData')") === 0
	);
}

export interface AutoMigrateResult {
	readonly status: 'migrated' | 'already_migrated' | 'no_legacy_files' | 'skipped_non_empty_db';
	readonly report?: MigrationReport | undefined;
	readonly backups: readonly string[];
}

/**
 * bootV2 起動時の自動初回移行。
 * - legacy_migrated_at が既にあれば何もしない(冪等)。
 * - memory.json も trend.json も無ければ新規環境として何もしない。
 * - DB が空でないのに legacy_migrated_at が無い場合は上書き防止のため警告ログを出してスキップする。
 * - DB が空かつ旧 JSON がある場合はバックアップコピー後に migrateFromLegacy を実行する。
 */
export function autoMigrateOnBoot(
	db: AiDatabase,
	options: {
		readonly dataDir: string;
		readonly logger?: LogFn | undefined;
		readonly nowMs?: number | undefined;
	},
): AutoMigrateResult {
	const log = options.logger ?? (() => {});
	const nowMs = options.nowMs ?? Date.now();
	const repos = createRepositories(db);

	const already = repos.kv.get<number>('system', 'legacy_migrated_at');
	if (typeof already === 'number') {
		return { status: 'already_migrated', backups: [] };
	}

	const memoryPath = path.resolve(options.dataDir, 'memory.json');
	const trendPath = path.resolve(options.dataDir, 'trend.json');
	const hasMemory = fs.existsSync(memoryPath);
	const hasTrend = fs.existsSync(trendPath);

	if (!hasMemory && !hasTrend) {
		return { status: 'no_legacy_files', backups: [] };
	}

	if (!isDatabaseEffectivelyEmpty(db)) {
		log(
			'[migrate] WARNING: ai.db already contains data without legacy_migrated_at, while legacy JSON files exist. Skipping auto-migration to avoid overwriting data. To force re-import, stop the bot and run migrate import --force.',
		);
		return { status: 'skipped_non_empty_db', backups: [] };
	}

	const ts = formatBackupTimestamp(nowMs);
	const backups: string[] = [];
	if (hasMemory) {
		const b = backupFileIfExists(memoryPath, 'bak-v1', ts);
		if (b) backups.push(b);
	}
	if (hasTrend) {
		const b = backupFileIfExists(trendPath, 'bak-v1', ts);
		if (b) backups.push(b);
	}
	if (backups.length > 0) {
		log(`[migrate] Created legacy backups: ${backups.join(', ')}`);
	}

	let report: MigrationReport;
	try {
		report = migrateFromLegacy(db, {
			...(hasMemory ? { memoryJsonPath: memoryPath } : {}),
			...(hasTrend ? { trendJsonPath: trendPath } : {}),
			nowMs,
		});
	} catch (err) {
		// 失敗時の再起動ループで bak-v1-* が溜まり続けないよう、今回作成したバックアップを掃除する
		for (const b of backups) {
			try {
				if (fs.existsSync(b)) fs.unlinkSync(b);
			} catch {
				// ignore cleanup error
			}
		}
		throw err;
	}

	log(
		`[migrate] Auto-migration completed (trendSource=${report.trendSource}): ${JSON.stringify(report.counts)}`,
	);
	if (report.warnings.length > 0) {
		log(`[migrate] Warnings: ${report.warnings.join(' | ')}`);
	}
	return { status: 'migrated', report, backups };
}

export interface MigrateImportOptions {
	readonly dataDir: string;
	readonly force?: boolean | undefined;
	readonly dryRun?: boolean | undefined;
	readonly nowMs?: number | undefined;
	readonly logger?: LogFn | undefined;
}

export interface MigrateImportResult {
	readonly status: 'migrated' | 'dry_run' | 'already_migrated' | 'no_legacy_files' | 'skipped_non_empty_db';
	readonly report?: MigrationReport | undefined;
	readonly backups: readonly string[];
}

export function runMigrateImport(options: MigrateImportOptions): MigrateImportResult {
	const log = options.logger ?? (() => {});
	const nowMs = options.nowMs ?? Date.now();
	const dataDir = path.resolve(options.dataDir);
	const memoryPath = path.join(dataDir, 'memory.json');
	const trendPath = path.join(dataDir, 'trend.json');
	const dbPath = path.join(dataDir, 'ai.db');

	const hasMemory = fs.existsSync(memoryPath);
	const hasTrend = fs.existsSync(trendPath);
	if (!hasMemory && !hasTrend) {
		log(`[migrate] No legacy files found in ${dataDir} (memory.json / trend.json).`);
		return { status: 'no_legacy_files', backups: [] };
	}

	if (options.dryRun) {
		const memDb = openDatabase({ filePath: ':memory:' });
		try {
			const report = migrateFromLegacy(memDb, {
				...(hasMemory ? { memoryJsonPath: memoryPath } : {}),
				...(hasTrend ? { trendJsonPath: trendPath } : {}),
				nowMs,
			});
			log(`[migrate] Dry-run succeeded (trendSource=${report.trendSource}): ${JSON.stringify(report.counts)}`);
			return { status: 'dry_run', report, backups: [] };
		} finally {
			memDb.close();
		}
	}

	const ts = formatBackupTimestamp(nowMs);
	const backups: string[] = [];

	// --force かつ既存 ai.db がある場合は WAL チェックポイント後に ai.db(-wal/-shm 含む)を退避する
	if (options.force && fs.existsSync(dbPath)) {
		const existingDb = openDatabase({ filePath: dbPath, migrate: false });
		try {
			existingDb.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
		} finally {
			existingDb.close();
		}
		for (const suffix of ['', '-wal', '-shm']) {
			const b = backupFileIfExists(`${dbPath}${suffix}`, 'bak-before-force', ts);
			if (b) backups.push(b);
		}
	}

	const db = openDatabase({ filePath: dbPath });
	try {
		const repos = createRepositories(db);
		const already = repos.kv.get<number>('system', 'legacy_migrated_at');
		if (typeof already === 'number' && !options.force) {
			log(`[migrate] Already migrated at ${new Date(already).toISOString()}. Use --force to re-import.`);
			return { status: 'already_migrated', backups };
		}
		if (!options.force && !isDatabaseEffectivelyEmpty(db)) {
			log(
				'[migrate] WARNING: ai.db already contains data without legacy_migrated_at. Skipping import to avoid mixing data. Stop the bot and pass --force to overwrite.',
			);
			return { status: 'skipped_non_empty_db', backups };
		}

		if (hasMemory) {
			const b = backupFileIfExists(memoryPath, 'bak-v1', ts);
			if (b) backups.push(b);
		}
		if (hasTrend) {
			const b = backupFileIfExists(trendPath, 'bak-v1', ts);
			if (b) backups.push(b);
		}

		const report = migrateFromLegacy(db, {
			...(hasMemory ? { memoryJsonPath: memoryPath } : {}),
			...(hasTrend ? { trendJsonPath: trendPath } : {}),
			force: options.force,
			nowMs,
		});
		log(`[migrate] Import completed (trendSource=${report.trendSource}): ${JSON.stringify(report.counts)}`);
		return { status: 'migrated', report, backups };
	} finally {
		db.close();
	}
}

export interface MigrateExportOptions {
	readonly dataDir: string;
	readonly outDir?: string | undefined;
	readonly nowMs?: number | undefined;
	readonly logger?: LogFn | undefined;
}

export interface MigrateExportResult {
	readonly memoryPath: string;
	readonly trendPath: string;
	readonly backups: readonly string[];
}

export function runMigrateExport(options: MigrateExportOptions): MigrateExportResult {
	const log = options.logger ?? (() => {});
	const nowMs = options.nowMs ?? Date.now();
	const dataDir = path.resolve(options.dataDir);
	const outDir = path.resolve(options.outDir ?? dataDir);
	const dbPath = path.join(dataDir, 'ai.db');

	if (!fs.existsSync(dbPath)) {
		throw new Error(`SQLite database not found: ${dbPath}`);
	}

	const db = openDatabase({ filePath: dbPath });
	let exported: ReturnType<typeof exportToLegacy>;
	try {
		db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
		exported = exportToLegacy(db);
	} finally {
		db.close();
	}

	const ts = formatBackupTimestamp(nowMs);
	const memoryPath = path.join(outDir, 'memory.json');
	const trendPath = path.join(outDir, 'trend.json');
	const backups: string[] = [];

	const bMem = backupFileIfExists(memoryPath, 'bak-v2export', ts);
	if (bMem) backups.push(bMem);
	const bTrend = backupFileIfExists(trendPath, 'bak-v2export', ts);
	if (bTrend) backups.push(bTrend);

	writeFileAtomic(memoryPath, exported.memoryJson);
	writeFileAtomic(trendPath, exported.trendJson);

	log(`[migrate] Export completed: ${memoryPath}, ${trendPath}`);
	return { memoryPath, trendPath, backups };
}

export interface ParsedMigrateArgs {
	readonly command: 'import' | 'export';
	readonly dataDir: string;
	readonly outDir?: string | undefined;
	readonly force: boolean;
	readonly dryRun: boolean;
}

export function parseMigrateArgs(argv: readonly string[]): ParsedMigrateArgs {
	const [command, ...rest] = argv;
	if (command !== 'import' && command !== 'export') {
		throw new Error('Usage: migrate <import|export> [--data-dir <dir>] [--out-dir <dir>] [--force] [--dry-run]');
	}
	let dataDir = process.env.AI_DATA_DIR || 'data';
	let outDir: string | undefined;
	let force = false;
	let dryRun = false;

	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i]!;
		if (arg === '--data-dir' && rest[i + 1]) {
			dataDir = rest[++i]!;
		} else if (arg === '--out-dir' && rest[i + 1]) {
			outDir = rest[++i]!;
		} else if (arg === '--force') {
			force = true;
		} else if (arg === '--dry-run') {
			dryRun = true;
		} else {
			throw new Error(`Unknown or incomplete option: ${arg}`);
		}
	}

	return { command, dataDir, outDir, force, dryRun };
}

function isDirectEntry(): boolean {
	if (typeof process.argv[1] !== 'string') return false;
	try {
		const raw = path.resolve(process.argv[1]);
		const target = !fs.existsSync(raw) && fs.existsSync(`${raw}.js`) ? `${raw}.js` : raw;
		return import.meta.url === pathToFileURL(fs.realpathSync(target)).href;
	} catch {
		return false;
	}
}

if (isDirectEntry()) {
	try {
		const parsed = parseMigrateArgs(process.argv.slice(2));
		const logger: LogFn = (msg) => console.log(msg);
		if (parsed.command === 'import') {
			const res = runMigrateImport({
				dataDir: parsed.dataDir,
				force: parsed.force,
				dryRun: parsed.dryRun,
				logger,
			});
			console.log(JSON.stringify({ status: res.status, backups: res.backups, report: res.report }, null, 2));
		} else {
			const res = runMigrateExport({
				dataDir: parsed.dataDir,
				outDir: parsed.outDir,
				logger,
			});
			console.log(JSON.stringify(res, null, 2));
		}
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		process.exit(1);
	}
}
