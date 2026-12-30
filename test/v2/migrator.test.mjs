import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createRepositories,
	LegacyMigrationAlreadyRanError,
	migrateFromLegacy,
	openDatabase,
} from '../../built/core/index.js';

function makeLegacyMemoryJson(collections) {
	return JSON.stringify({
		collections: Object.entries(collections).map(([name, data]) => ({
			name,
			data: Array.isArray(data) ? data : [data],
		})),
	});
}

function buildFullLegacyMemoryJson() {
	return makeLegacyMemoryJson({
		meta: [{ lastWakingAt: 1700000000000 }],
		contexts: [
			{ isChat: true, userId: 'u1', module: 'talk', key: 'nickname', data: { step: 2 } },
			{ isChat: false, noteId: 'note-1', module: 'aichat', key: 'note-1' },
		],
		timers: [
			{
				id: 'timer-1',
				module: 'poll',
				insertedAt: 1700000001000,
				delay: 600000,
				data: { kind: 'remind5m', noteId: 'poll-1' },
			},
		],
		friends: [
			{
				userId: 'u1',
				name: '太郎',
				love: 12.5,
				reversiStrength: 4,
				married: true,
				lastLoveIncrementedAt: '2026-12-20',
				todayLoveIncrements: 2,
				transferCode: 'abc-123',
				perModulesData: { kazutori: { lastWonAt: '2026-12-20' } },
				user: { id: 'u1', username: 'taro', host: null },
			},
		],
		moduleData: [
			{ module: 'keyword', data: { ignored: ['NG語', 'SpamWord'] } },
			{ module: 'chart', data: { lastPosted: '2026-11-20' } },
		],
		reminds: [
			{ id: 'rem-1', userId: 'u1', isChat: false, thing: '課題', times: 3, createdAt: 1700000002000 },
			{
				id: 'rem-2',
				userId: 'u1',
				isChat: true,
				thing: '歯医者',
				notifyAt: 1700090000000,
				times: 0,
				createdAt: 1700000003000,
			},
		],
		guessingGame: [
			{
				userId: 'u1',
				secret: 42,
				tries: [10, 50],
				isEnded: false,
				startedAt: 1700000004000,
			},
		],
		kazutori: [
			{ postId: 'kz-1', votes: [], isEnded: false, reminded5m: true, startedAt: 1700000005000 },
			{ votes: [], isEnded: true, startedAt: 1700000006000 },
		],
		aichatHist: [
			{
				postId: 'ai-1',
				createdAt: 1700000007000,
				type: 'gemini',
				fromMention: true,
				api: 'gemini-3.5-flash-lite',
				grounding: false,
				history: [{ role: 'user', content: 'こんにちは' }],
			},
			{
				postId: 'ai-2',
				createdAt: 1700000008000,
				type: 'gemini',
				fromMention: false,
			},
		],
		_keyword_learnedKeywords: [
			{ keyword: 'ずんだもん', learnedAt: 1700000010000, kind: 'proper', refreshedAt: 1700050000000 },
			{ keyword: '武勇伝', learnedAt: 1700000011000, kind: 'common' },
		],
		_keyword_learnedAdjectives: [
			{ keyword: '美味しい', learnedAt: 1700000012000 },
			{ keyword: 'シュールな', learnedAt: 1700000013000 },
		],
		lastEmoji: [{ id: 'emoji-999', updatedAt: 1700000014000 }],
		_keyword_trend: [{ counts: { oldword: 99 }, variants: { oldword: 'OldWord' } }],
	});
}

test('migrateFromLegacy: 全13コレクション + trend.json を SQLite へ完全に取り込める', () => {
	const memoryJson = buildFullLegacyMemoryJson();
	const trendDoc = {
		counts: { youtube: 5, ラーメン: 3 },
		variants: { youtube: { YouTube: 3, youtube: 2 }, ラーメン: 'ラーメン' },
		weekly: { counts: { youtube: 12 }, variants: { youtube: 'YouTube' } },
		monthly: { counts: { ラーメン: 20 }, variants: { ラーメン: 'ラーメン' } },
		seenNoteIds: ['n-100', 'n-101'],
		lastNoteId: 'n-101',
	};

	const db = openDatabase({ filePath: ':memory:' });
	try {
		const report = migrateFromLegacy(db, {
			memoryJsonText: memoryJson,
			trendJsonText: JSON.stringify(trendDoc),
			nowMs: 1700100000000,
		});

		assert.equal(report.trendSource, 'trend.json');
		assert.equal(report.skipped.length, 0);
		assert.equal(report.counts.learned_adjectives, 2);

		const repos = createRepositories(db);
		assert.equal(
			repos.trend.listByPeriod('daily').some((b) => b.normalizedKey === 'oldword'),
			false,
		);
		assert.deepEqual(repos.kv.get('meta', 'root'), { lastWakingAt: 1700000000000 });
		assert.deepEqual(repos.kv.get('lastEmoji', 'root'), { id: 'emoji-999', updatedAt: 1700000014000 });
		assert.equal(repos.keywords.listAllAdjectives().length, 2);
		assert.equal(repos.keywords.listAllKeywords().length, 2);
		assert.equal(repos.friends.getByUserId('u1')?.married, true);
		assert.equal(repos.friends.getByUserId('u1')?.extra?.transferCode, 'abc-123');
		assert.deepEqual(
			repos.keywords.listAllIgnored().map((r) => r.rawWord),
			['NG語', 'SpamWord'],
		);
		assert.equal(repos.contexts.listAll().length, 2);
		assert.equal(repos.gameSessions.listByType('guessing').length, 1);
		assert.equal(repos.gameSessions.listByType('kazutori').length, 2);
		assert.equal(repos.reminders.listAll().length, 2);
		assert.equal(repos.timers.listAll().length, 1);
		assert.equal(repos.aichat.listAll().length, 2);
		assert.equal(repos.kv.get('trend', 'lastNoteId'), 'n-101');
	} finally {
		db.close();
	}
});

test('migrateFromLegacy: trend.json が無いときのみ旧 _keyword_trend を使う', () => {
	const memoryJson = makeLegacyMemoryJson({
		_keyword_trend: [
			{
				counts: { oldword: 4 },
				variants: { oldword: 'OldWord' },
				seenNoteIds: ['old-1'],
				lastNoteId: 'old-1',
			},
		],
	});

	const db = openDatabase({ filePath: ':memory:' });
	try {
		const report = migrateFromLegacy(db, { memoryJsonText: memoryJson });
		assert.equal(report.trendSource, '_keyword_trend');
		const repos = createRepositories(db);
		const daily = repos.trend.listByPeriod('daily');
		assert.equal(daily.length, 1);
		assert.equal(daily[0].normalizedKey, 'oldword');
		assert.equal(daily[0].count, 4);
	} finally {
		db.close();
	}
});

test('migrateFromLegacy: 重複行はマージし空行はスキップ、再実行はガードされる', () => {
	const memoryJson = makeLegacyMemoryJson({
		_keyword_learnedKeywords: [
			{ keyword: '猫', learnedAt: 2000, refreshedAt: 3000 },
			{ keyword: '猫', learnedAt: 1000, kind: 'common', refreshedAt: 5000 },
			{ keyword: '', learnedAt: 1000 },
		],
		_keyword_learnedAdjectives: [
			{ keyword: '尊い', learnedAt: 4000 },
			{ keyword: '尊い', learnedAt: 1500 },
			{ keyword: '', learnedAt: 1000 },
		],
	});

	const db = openDatabase({ filePath: ':memory:' });
	try {
		const report = migrateFromLegacy(db, {
			memoryJsonText: memoryJson,
			nowMs: 9999,
		});
		assert.equal(report.mergedDuplicates.learned_keywords, 1);
		assert.equal(report.mergedDuplicates.learned_adjectives, 1);
		assert.equal(report.skipped.length, 2);

		const repos = createRepositories(db);
		const kw = repos.keywords.listAllKeywords();
		assert.equal(kw.length, 1);
		assert.equal(kw[0].learnedAt, 1000);
		assert.equal(kw[0].refreshedAt, 5000);
		assert.equal(kw[0].kind, 'common');

		const adj = repos.keywords.listAllAdjectives();
		assert.equal(adj.length, 1);
		assert.equal(adj[0].learnedAt, 1500);

		assert.throws(
			() => migrateFromLegacy(db, { memoryJsonText: memoryJson }),
			LegacyMigrationAlreadyRanError,
		);
	} finally {
		db.close();
	}
});

test('migrateFromLegacy: 非正規化 trend キー(YouTube/youtube)を合算し、variants 欠損時は rawKey を保持する', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const trendDoc = {
			counts: { YouTube: 3, youtube: 5, Misskey: 2 },
			variants: { youtube: 'youtube' },
			weekly: { counts: {}, variants: {} },
			monthly: { counts: {}, variants: {} },
			seenNoteIds: [],
		};
		const report = migrateFromLegacy(db, {
			trendJsonText: JSON.stringify(trendDoc),
			nowMs: 1000,
		});
		assert.equal(report.warnings.length, 2);

		const repos = createRepositories(db);
		const daily = repos.trend.listByPeriod('daily');
		const yt = daily.find((b) => b.normalizedKey === 'youtube');
		assert.equal(yt.count, 8);
		assert.equal(yt.surfaceCounts.YouTube, 3);
		assert.equal(yt.surfaceCounts.youtube, 5);

		const mk = daily.find((b) => b.normalizedKey === 'misskey');
		assert.equal(mk.count, 2);
		assert.equal(mk.surfaceCounts.Misskey, 2);
	} finally {
		db.close();
	}
});

test('migrateFromLegacy: 同一ユーザーの10件以上のコンテキスト順序保持、先頭優先重複、未存在パスエラー', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		assert.throws(
			() => migrateFromLegacy(db, { memoryJsonPath: '/nonexistent/path/memory.json' }),
			/not found/,
		);
		const repos = createRepositories(db);
		assert.equal(repos.kv.get('system', 'legacy_migrated_at'), undefined);

		const contexts = [];
		for (let i = 1; i <= 12; i++) {
			contexts.push({ isChat: true, userId: 'u1', module: 'reminder', key: `rem-${i}` });
		}
		const memoryJson = makeLegacyMemoryJson({
			contexts,
			friends: [
				{ userId: 'u1', name: '最初の名前', love: 10 },
				{ userId: 'u1', name: '後の名前', love: 99 },
			],
			moduleData: [
				{ module: 'keyword', data: { ignored: ['古いNG語'] } },
				{ module: 'keyword', data: { ignored: ['重複側'] } },
			],
		});

		const report = migrateFromLegacy(db, { memoryJsonText: memoryJson, nowMs: 5000 });
		assert.equal(report.mergedDuplicates.friends, 1);
		assert.equal(report.mergedDuplicates.moduleData, 1);
		assert.equal(repos.friends.getByUserId('u1').name, '最初の名前');
		assert.equal(repos.contexts.findByChatUser('u1').key, 'rem-12');
		assert.deepEqual(
			repos.contexts.listAll().map((c) => c.key),
			Array.from({ length: 12 }, (_, i) => `rem-${i + 1}`),
		);
	} finally {
		db.close();
	}
});

test('migrateFromLegacy: v1 の guessingGame を contexts.module と friends.perModulesData で guessing-game へ変換する', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const memoryJson = makeLegacyMemoryJson({
			contexts: [{ isChat: false, noteId: 'g-note-1', module: 'guessingGame', key: 'u1' }],
			friends: [{ userId: 'u1', name: 'Alice', love: 2, perModulesData: { guessingGame: { lastWonAt: '2026/12/20' } } }],
		});
		migrateFromLegacy(db, { memoryJsonText: memoryJson, nowMs: 1000 });
		const repos = createRepositories(db);
		assert.equal(repos.contexts.findByNoteId('g-note-1')?.module, 'guessing-game');
		assert.deepEqual(repos.friends.getByUserId('u1')?.perModulesData['guessing-game'], { lastWonAt: '2026/12/20' });
		assert.equal(repos.friends.getByUserId('u1')?.perModulesData.guessingGame, undefined);
	} finally {
		db.close();
	}
});
