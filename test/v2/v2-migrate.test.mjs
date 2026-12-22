import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, createRepositories } from '../../built-v2/core/index.js';
import {
	autoMigrateOnBoot,
	isDatabaseEffectivelyEmpty,
	parseMigrateArgs,
	runMigrateExport,
	runMigrateImport,
} from '../../built-v2/v2-migrate.js';

function createSampleLegacyFiles(dir) {
	const memoryJson = JSON.stringify({
		collections: [
			{
				name: 'friends',
				data: [{ userId: 'u1', name: 'テストさん', love: 5, user: { id: 'u1', username: 'alice', host: null } }],
			},
			{
				name: '_keyword_learnedKeywords',
				data: [{ keyword: 'ラーメン', learnedAt: 1000, kind: 'common' }],
			},
			{
				name: 'reminds',
				data: [
					{ id: 'r1', userId: 'u1', isChat: false, thing: '予定', quoteId: null, notifyAt: 9999999999000, times: 0, createdAt: 1000 },
					{ id: 'r2', userId: 'u1', isChat: false, thing: '毎日', quoteId: null, notifyAt: null, times: 2, createdAt: 1000 },
				],
			},
		],
	});
	const trendJson = JSON.stringify({
		counts: { ラーメン: 3 },
		variants: { ラーメン: 'ラーメン' },
		weekly: { counts: { ラーメン: 3 }, variants: { ラーメン: 'ラーメン' } },
		monthly: { counts: { ラーメン: 3 }, variants: { ラーメン: 'ラーメン' } },
		seenNoteIds: ['n1', 'n2', 'n3'],
		lastNoteId: 'n3',
	});
	fs.writeFileSync(path.join(dir, 'memory.json'), memoryJson, 'utf8');
	fs.writeFileSync(path.join(dir, 'trend.json'), trendJson, 'utf8');
}

test('v2-migrate: parseMigrateArgs の基本解析と不正オプションエラー', () => {
	assert.deepEqual(parseMigrateArgs(['import', '--data-dir', '/tmp/d', '--force', '--dry-run']), {
		command: 'import',
		dataDir: '/tmp/d',
		outDir: undefined,
		force: true,
		dryRun: true,
	});
	assert.deepEqual(parseMigrateArgs(['export', '--data-dir', 'data', '--out-dir', '/tmp/out']), {
		command: 'export',
		dataDir: 'data',
		outDir: '/tmp/out',
		force: false,
		dryRun: false,
	});
	assert.throws(() => parseMigrateArgs(['unknown']), /Usage/);
	assert.throws(() => parseMigrateArgs(['import', '--bad']), /Unknown/);
});

test('v2-migrate: autoMigrateOnBoot は初回のみバックアップ＋移行し、2回目や非空DB時は安全にスキップする', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-v2-automig-'));
	try {
		createSampleLegacyFiles(dir);
		const dbPath = path.join(dir, 'ai.db');
		const db = openDatabase({ filePath: dbPath });
		try {
			assert.equal(isDatabaseEffectivelyEmpty(db), true);

			// 1回目: バックアップ生成＋移行実行
			const r1 = autoMigrateOnBoot(db, { dataDir: dir, nowMs: Date.parse('2026-12-22T12:00:00+09:00') });
			assert.equal(r1.status, 'migrated');
			assert.equal(r1.backups.length, 2);
			for (const b of r1.backups) assert.equal(fs.existsSync(b), true);
			assert.equal(isDatabaseEffectivelyEmpty(db), false);

			const repos = createRepositories(db);
			assert.equal(repos.friends.getByUserId('u1')?.name, 'テストさん');
			assert.equal(repos.reminders.getById('r1')?.extra?.scheduled, true);
			assert.equal(repos.reminders.getById('r2')?.extra?.scheduled, undefined);

			// 2回目: 冪等スキップ
			const r2 = autoMigrateOnBoot(db, { dataDir: dir });
			assert.equal(r2.status, 'already_migrated');
		} finally {
			db.close();
		}

		// 非空DBで legacy_migrated_at 無しの場合: 上書きせず警告スキップ
		const db2 = openDatabase({ filePath: path.join(dir, 'nonempty.db') });
		try {
			const repos2 = createRepositories(db2);
			repos2.kv.set('meta', 'root', { existing: true }, 1000);
			const logs = [];
			const r3 = autoMigrateOnBoot(db2, { dataDir: dir, logger: (m) => logs.push(m) });
			assert.equal(r3.status, 'skipped_non_empty_db');
			assert.ok(logs.some((l) => l.includes('WARNING')));
		} finally {
			db2.close();
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('v2-migrate: runMigrateImport(--dry-run / 通常 / --force退避) と runMigrateExport(原子的書き戻し＋退避)', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-v2-cli-'));
	const outDir = path.join(dir, 'exported');
	try {
		createSampleLegacyFiles(dir);

		// 1. --dry-run は ai.db を作らない
		const dry = runMigrateImport({ dataDir: dir, dryRun: true });
		assert.equal(dry.status, 'dry_run');
		assert.equal(fs.existsSync(path.join(dir, 'ai.db')), false);

		// 2. 本番 import
		const imp1 = runMigrateImport({ dataDir: dir, nowMs: Date.parse('2026-12-22T12:00:00+09:00') });
		assert.equal(imp1.status, 'migrated');
		assert.equal(fs.existsSync(path.join(dir, 'ai.db')), true);

		// 3. --force 無しの再実行はスキップ
		const imp2 = runMigrateImport({ dataDir: dir });
		assert.equal(imp2.status, 'already_migrated');

		// 4. --force 再実行は ai.db を bak-before-force-* へ退避してから再構築
		const impForce = runMigrateImport({ dataDir: dir, force: true, nowMs: Date.parse('2026-12-22T12:05:00+09:00') });
		assert.equal(impForce.status, 'migrated');
		assert.ok(impForce.backups.some((b) => b.includes('bak-before-force')));

		// 5. export -> memory.json + trend.json を生成
		const exp1 = runMigrateExport({ dataDir: dir, outDir, nowMs: Date.parse('2026-12-22T12:10:00+09:00') });
		assert.equal(fs.existsSync(exp1.memoryPath), true);
		assert.equal(fs.existsSync(exp1.trendPath), true);
		const exportedMem = JSON.parse(fs.readFileSync(exp1.memoryPath, 'utf8'));
		const reminds = exportedMem.collections.find((c) => c.name === 'reminds').data;
		assert.equal(typeof reminds.find((r) => r.id === 'r1').notifyAt, 'number');
		assert.equal(reminds.find((r) => r.id === 'r2').notifyAt, undefined);

		// 6. 2回目 export は既存ファイルを bak-v2export-* へ退避してから上書き
		const exp2 = runMigrateExport({ dataDir: dir, outDir, nowMs: Date.parse('2026-12-22T12:11:00+09:00') });
		assert.equal(exp2.backups.length, 2);

		// 7. ai.db が存在しないディレクトリで export すると例外
		assert.throws(() => runMigrateExport({ dataDir: outDir }), /not found/);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('v2-migrate: 非空DBへのimport保護・trend.json単独移行・壊れたJSON失敗時のロールバックとバックアップ掃除', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-v2-edge-'));
	try {
		// 1. 非空DB(legacy_migrated_at 無し)に --force 無し import -> skipped_non_empty_db
		createSampleLegacyFiles(dir);
		const db1 = openDatabase({ filePath: path.join(dir, 'ai.db') });
		try {
			createRepositories(db1).kv.set('meta', 'root', { existing: true }, 1000);
		} finally {
			db1.close();
		}
		const skipRes = runMigrateImport({ dataDir: dir });
		assert.equal(skipRes.status, 'skipped_non_empty_db');

		// 2. trend.json 単独での自動移行
		const trendOnlyDir = path.join(dir, 'trend-only');
		fs.mkdirSync(trendOnlyDir);
		fs.writeFileSync(
			path.join(trendOnlyDir, 'trend.json'),
			JSON.stringify({
				counts: { カレー: 2 },
				variants: { カレー: 'カレー' },
				weekly: { counts: { カレー: 2 }, variants: { カレー: 'カレー' } },
				monthly: { counts: { カレー: 2 }, variants: { カレー: 'カレー' } },
				seenNoteIds: ['n9'],
				lastNoteId: 'n9',
			}),
			'utf8',
		);
		const dbTrend = openDatabase({ filePath: path.join(trendOnlyDir, 'ai.db') });
		try {
			const rTrend = autoMigrateOnBoot(dbTrend, { dataDir: trendOnlyDir });
			assert.equal(rTrend.status, 'migrated');
			assert.equal(rTrend.report?.trendSource, 'trend.json');
			assert.equal(createRepositories(dbTrend).trend.listByPeriod('daily')[0]?.count, 2);
		} finally {
			dbTrend.close();
		}

		// 3. 壊れた memory.json で起動時移行が失敗 -> 例外が伝わり、DB は空のまま、作った bak-v1-* も掃除される
		const brokenDir = path.join(dir, 'broken');
		fs.mkdirSync(brokenDir);
		fs.writeFileSync(path.join(brokenDir, 'memory.json'), '{not-valid-json', 'utf8');
		const dbBroken = openDatabase({ filePath: path.join(brokenDir, 'ai.db') });
		try {
			assert.throws(() => autoMigrateOnBoot(dbBroken, { dataDir: brokenDir }));
			assert.equal(isDatabaseEffectivelyEmpty(dbBroken), true);
			const remainingBaks = fs.readdirSync(brokenDir).filter((f) => f.includes('.bak-v1-'));
			assert.equal(remainingBaks.length, 0);
		} finally {
			dbBroken.close();
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
