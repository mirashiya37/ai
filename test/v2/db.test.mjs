import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	applyMigrations,
	createRepositories,
	openDatabase,
} from '../../built/core/index.js';

function makeTempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'ai-v2-db-test-'));
}

test('openDatabase: ファイル DB は WAL モード・全12テーブルが作成され、再マイグレーションも冪等', () => {
	const dir = makeTempDir();
	const dbPath = path.join(dir, 'nested', 'ai.db');
	try {
		const db = openDatabase({ filePath: dbPath });
		try {
			const mode = db.raw.prepare('PRAGMA journal_mode').get();
			assert.equal(mode.journal_mode.toLowerCase(), 'wal');

			const tables = db.raw
				.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
				.all()
				.map((r) => r.name);

			assert.deepEqual(tables, [
				'aichat_histories',
				'contexts',
				'friends',
				'game_sessions',
				'ignored_keywords',
				'kv_state',
				'learned_adjectives',
				'learned_keywords',
				'reminders',
				'schema_migrations',
				'timers',
				'trend_buckets',
			]);

			// 2回目のマイグレーションは 0 件
			assert.equal(applyMigrations(db), 0);
		} finally {
			db.close();
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('AiDatabase.transaction: 例外発生時はロールバックされる', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const repos = createRepositories(db);
		repos.kv.set('ns', 'k1', { v: 1 }, 1000);

		assert.throws(() => {
			db.transaction(() => {
				repos.kv.set('ns', 'k2', { v: 2 }, 1000);
				throw new Error('boom');
			});
		}, /boom/);

		assert.deepEqual(repos.kv.get('ns', 'k1'), { v: 1 });
		assert.equal(repos.kv.get('ns', 'k2'), undefined);

		// ネストトランザクション(SAVEPOINT)のロールバックは外側を壊さない
		db.transaction(() => {
			repos.kv.set('ns', 'outer', { ok: true }, 1000);
			assert.throws(() => {
				db.transaction(() => {
					repos.kv.set('ns', 'inner', { bad: true }, 1000);
					throw new Error('inner-boom');
				});
			}, /inner-boom/);
		});
		assert.deepEqual(repos.kv.get('ns', 'outer'), { ok: true });
		assert.equal(repos.kv.get('ns', 'inner'), undefined);
	} finally {
		db.close();
	}
});

test('KeywordsRepository: 当日0時前フィルタ・NFKC リフレッシュ・rawWord 保持の ignored', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { keywords } = createRepositories(db);
		assert.equal(keywords.insertKeyword({ keyword: 'YouTube', kind: 'proper', learnedAt: 1000 }), true);
		assert.equal(keywords.insertKeyword({ keyword: 'YouTube', kind: 'proper', learnedAt: 2000 }), false);
		assert.equal(keywords.insertKeyword({ keyword: 'ラーメン', kind: 'common', learnedAt: 5000 }), true);

		const before3000 = keywords.listKeywordsLearnedBefore(3000);
		assert.deepEqual(
			before3000.map((k) => k.keyword),
			['YouTube'],
		);

		assert.equal(keywords.refreshKeywordByNormalized('ｙｏｕｔｕｂｅ', 9000), true);
		const found = keywords.findKeywordsByNormalized('youtube');
		assert.equal(found.length, 1);
		assert.equal(found[0].learnedAt, 1000);
		assert.equal(found[0].refreshedAt, 9000);

		keywords.addIgnored('ABC', 100);
		keywords.addIgnored('abc', 101);
		assert.equal(keywords.isIgnored('ＡＢＣ'), true);
		assert.deepEqual(
			keywords.listAllIgnored().map((r) => r.rawWord),
			['ABC', 'abc'],
		);
	} finally {
		db.close();
	}
});

test('TrendRepository: NFKC 合算・特殊キー安全性・スナップショット取得と途中追加込みの復元', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { trend } = createRepositories(db);
		trend.increment('daily', 'YouTube', 2);
		trend.increment('daily', 'youtube', 1);
		trend.increment('daily', 'constructor', 1);
		trend.increment('daily', '__proto__', 1);

		const snapshot = trend.takeSnapshot(['daily']);
		assert.equal(trend.listByPeriod('daily').length, 0);

		// 投稿試行中に新しい収集が入ったケース
		trend.increment('daily', 'YouTube', 1);
		trend.increment('daily', '新語', 3);

		// 失敗してスナップショットを復元すると合算される
		trend.restoreSnapshot(snapshot);
		const restored = trend.listByPeriod('daily');
		const yt = restored.find((b) => b.normalizedKey === 'youtube');
		assert.equal(yt.count, 4);
		assert.equal(yt.surfaceCounts.YouTube, 3);
		assert.equal(yt.surfaceCounts.youtube, 1);
		assert.equal(restored.find((b) => b.normalizedKey === '新語').count, 3);
		assert.equal(restored.find((b) => b.normalizedKey === 'constructor').count, 1);
		assert.equal(restored.find((b) => b.normalizedKey === '__proto__').count, 1);
	} finally {
		db.close();
	}
});

test('ContextsRepository / RemindersRepository / TimersRepository: 基本クエリと期限切れ削除', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { contexts, reminders, timers } = createRepositories(db);
		contexts.upsert({
			id: 'c1',
			isChat: true,
			noteId: null,
			userId: 'u1',
			module: 'talk',
			key: 'nick',
			data: { step: 1 },
			expiresAt: 1000,
			createdAt: 500,
		});
		contexts.upsert({
			id: 'c2',
			isChat: false,
			noteId: 'n1',
			userId: null,
			module: 'aichat',
			key: 'n1',
			data: undefined,
			expiresAt: 5000,
			createdAt: 500,
		});
		assert.equal(contexts.findByChatUser('u1').id, 'c1');
		assert.equal(contexts.findByNoteId('n1').id, 'c2');
		// findByChatUser は最新優先(DESC)、findByNoteId は最古優先(ASC)を維持
		contexts.upsert({
			id: 'c1-new',
			isChat: true,
			noteId: null,
			userId: 'u1',
			module: 'core',
			key: 'chat:u1',
			data: {},
			expiresAt: 3000,
			createdAt: 600,
		});
		contexts.upsert({
			id: 'c2-new',
			isChat: false,
			noteId: 'n1',
			userId: null,
			module: 'reminder',
			key: 'r1',
			data: {},
			expiresAt: 5000,
			createdAt: 600,
		});
		assert.equal(contexts.findByChatUser('u1').id, 'c1-new');
		assert.equal(contexts.findByNoteId('n1').id, 'c2');
		assert.equal(contexts.purgeExpired(2000), 1);
		assert.equal(contexts.findByChatUser('u1').id, 'c1-new');
		assert.equal(contexts.findByNoteId('n1').id, 'c2');

		reminders.upsert({
			id: 'r1',
			userId: 'u1',
			noteId: 'r1',
			isChat: false,
			thing: '牛乳',
			quoteId: null,
			notifyAt: 3000,
			times: 0,
			createdAt: 1000,
			extra: {},
		});
		assert.equal(reminders.listDue(2999).length, 0);
		assert.equal(reminders.listDue(3000).length, 1);

		timers.upsert({
			id: 't1',
			module: 'poll',
			fireAt: 4000,
			payload: { noteId: 'p1' },
			createdAt: 1000,
		});
		assert.equal(timers.listDue(4000).length, 1);
	} finally {
		db.close();
	}
});

test('TrendRepository.recordBatch: メモリ内事前集約で複数投稿・表記ゆれ・特殊キーを3期間へ正確に加算する', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { trend } = createRepositories(db);
		trend.increment('daily', 'YouTube', 2);

		const notes = [
			new Map([
				['youtube', ['YouTube', 'youtube']],
				['__proto__', ['__proto__']],
			]),
			new Map([
				['youtube', ['YouTube']],
				['constructor', ['constructor']],
				['empty', []],
			]),
			new Map([
				['youtube', ['youtube']],
				['__proto__', ['__proto__']],
			]),
		];

		trend.recordBatch(['daily', 'weekly', 'monthly'], notes);

		const daily = trend.listByPeriod('daily');
		const ytDaily = daily.find((b) => b.normalizedKey === 'youtube');
		assert.equal(ytDaily.count, 5); // 既存 2 + 3投稿
		assert.equal(ytDaily.surfaceCounts.YouTube, 4); // 既存 2 + 2投稿
		assert.equal(ytDaily.surfaceCounts.youtube, 2);
		assert.equal(daily.find((b) => b.normalizedKey === '__proto__').count, 2);
		assert.equal(daily.find((b) => b.normalizedKey === 'constructor').count, 1);
		assert.equal(daily.find((b) => b.normalizedKey === 'empty'), undefined);

		const weekly = trend.listByPeriod('weekly');
		assert.equal(weekly.find((b) => b.normalizedKey === 'youtube').count, 3);
		const monthly = trend.listByPeriod('monthly');
		assert.equal(monthly.find((b) => b.normalizedKey === 'youtube').count, 3);
	} finally {
		db.close();
	}
});

test('AiDatabase.prepare: 同一 SQL は同じ StatementSync をキャッシュして返す', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const sql1 = 'SELECT value_json FROM kv_state WHERE namespace = ? AND key = ?';
		const sql2 = 'SELECT COUNT(*) AS cnt FROM kv_state';
		const s1a = db.prepare(sql1);
		const s1b = db.prepare(sql1);
		const s2 = db.prepare(sql2);
		assert.equal(s1a, s1b);
		assert.notEqual(s1a, s2);

		const { kv } = createRepositories(db);
		kv.set('ns', 'a', { n: 1 }, 100);
		kv.set('ns', 'b', { n: 2 }, 100);
		assert.deepEqual(kv.get('ns', 'a'), { n: 1 });
		assert.deepEqual(kv.get('ns', 'b'), { n: 2 });
		assert.equal(s2.get().cnt, 2);
	} finally {
		db.close();
	}
});

test('FriendsRepository: キャッシュヒット・upsert/delete 反映・ロールバック後の自動無効化', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { friends } = createRepositories(db);
		const base = {
			userId: 'u1',
			name: 'Alice',
			love: 10,
			reversiStrength: null,
			married: false,
			perModulesData: {},
			userCache: { id: 'u1', username: 'alice' },
			extra: {},
			updatedAt: 1000,
		};
		friends.upsert(base);
		const r1 = friends.getByUserId('u1');
		const r2 = friends.getByUserId('u1');
		assert.deepEqual(r1, r2);
		assert.notEqual(r1, r2); // 防御コピーで参照分離されていること

		// 返り値を直接書き換えても upsert しなければキャッシュが汚染されない
		r1.love = 999;
		assert.equal(friends.getByUserId('u1').love, 10);

		// トランザクション内更新後にロールバックしたらキャッシュも無効化されて DB の元の値に戻る
		assert.throws(() => {
			db.transaction(() => {
				friends.upsert({ ...base, love: 99, updatedAt: 2000 });
				assert.equal(friends.getByUserId('u1').love, 99);
				throw new Error('rollback-test');
			});
		}, /rollback-test/);

		const afterRollback = friends.getByUserId('u1');
		assert.equal(afterRollback.love, 10);
		assert.equal(afterRollback.updatedAt, 1000);

		assert.equal(friends.delete('u1'), true);
		assert.equal(friends.getByUserId('u1'), undefined);
	} finally {
		db.close();
	}
});
