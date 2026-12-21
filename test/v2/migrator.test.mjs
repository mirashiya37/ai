import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
	createRepositories,
	exportToLegacy,
	LegacyMigrationAlreadyRanError,
	migrateFromLegacy,
	openDatabase,
} from '../../built-v2/core/index.js';

const require = createRequire(import.meta.url);
const Loki = require('lokijs');

function buildFullLegacyMemoryJson() {
	const lokiDb = new Loki('memory.json');
	lokiDb.addCollection('meta', {}).insert({ lastWakingAt: 1700000000000 });
	lokiDb.addCollection('contexts', { indices: ['key'] }).insert([
		{ isChat: true, userId: 'u1', module: 'talk', key: 'nickname', data: { step: 2 } },
		{ isChat: false, noteId: 'note-1', module: 'aichat', key: 'note-1' },
	]);
	lokiDb.addCollection('timers', { indices: ['module'] }).insert({
		id: 'timer-1',
		module: 'poll',
		insertedAt: 1700000001000,
		delay: 600000,
		data: { kind: 'remind5m', noteId: 'poll-1' },
	});
	lokiDb.addCollection('friends', { indices: ['userId'] }).insert({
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
	});
	lokiDb.addCollection('moduleData', { indices: ['module'] }).insert([
		{ module: 'keyword', data: { ignored: ['NG語', 'SpamWord'] } },
		{ module: 'chart', data: { lastPosted: '2026-11-20' } },
	]);
	lokiDb.addCollection('reminds', { indices: ['userId', 'id'] }).insert([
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
	]);
	lokiDb.addCollection('guessingGame', { indices: ['userId'] }).insert({
		userId: 'u1',
		secret: 42,
		tries: [10, 50],
		isEnded: false,
		startedAt: 1700000004000,
	});
	lokiDb.addCollection('kazutori', {}).insert([
		{ postId: 'kz-1', votes: [], isEnded: false, reminded5m: true, startedAt: 1700000005000 },
		{ votes: [], isEnded: true, startedAt: 1700000006000 },
	]);
	lokiDb.addCollection('aichatHist', { indices: ['postId'] }).insert([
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
	]);
	lokiDb.addCollection('_keyword_learnedKeywords', { indices: ['userId'] }).insert([
		{ keyword: 'ずんだもん', learnedAt: 1700000010000, kind: 'proper', refreshedAt: 1700050000000 },
		{ keyword: '武勇伝', learnedAt: 1700000011000, kind: 'common' },
	]);
	lokiDb.addCollection('_keyword_learnedAdjectives', {}).insert([
		// 現行実データと同じ { keyword, learnedAt } のみ
		{ keyword: '美味しい', learnedAt: 1700000012000 },
		{ keyword: 'シュールな', learnedAt: 1700000013000 },
	]);
	lokiDb.addCollection('lastEmoji', { indices: ['id'] }).insert({
		id: 'emoji-999',
		updatedAt: 1700000014000,
	});
	// 旧 _keyword_trend が残っていても trend.json がある場合は無視されることを検証する
	lokiDb.addCollection('_keyword_trend', {}).insert({
		counts: { oldword: 99 },
		variants: { oldword: 'OldWord' },
	});

	return lokiDb.serialize();
}

function stripMeta(docs) {
	return docs.map((d) => {
		const copy = {};
		for (const [k, v] of Object.entries(d)) {
			if (k === '$loki' || k === 'meta') continue;
			copy[k] = v;
		}
		return copy;
	});
}

test('migrateFromLegacy & exportToLegacy: 全13コレクション + trend.json を往復し実 lokijs で読める', () => {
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

		// trend.json 優先のため旧 _keyword_trend の oldword は合算されない
		const repos = createRepositories(db);
		assert.equal(
			repos.trend.listByPeriod('daily').some((b) => b.normalizedKey === 'oldword'),
			false,
		);

		// SQLite -> Legacy JSON 書き戻し
		const exported = exportToLegacy(db);

		// 実 lokijs インスタンスで loadJSON() できること
		const reloaded = new Loki('reloaded.json');
		reloaded.loadJSON(exported.memoryJson);

		assert.deepEqual(stripMeta(reloaded.getCollection('meta').data), [{ lastWakingAt: 1700000000000 }]);
		assert.deepEqual(stripMeta(reloaded.getCollection('lastEmoji').data), [
			{ id: 'emoji-999', updatedAt: 1700000014000 },
		]);
		assert.deepEqual(stripMeta(reloaded.getCollection('_keyword_learnedAdjectives').data), [
			{ keyword: '美味しい', learnedAt: 1700000012000 },
			{ keyword: 'シュールな', learnedAt: 1700000013000 },
		]);
		assert.deepEqual(stripMeta(reloaded.getCollection('_keyword_learnedKeywords').data), [
			{ keyword: 'ずんだもん', learnedAt: 1700000010000, kind: 'proper', refreshedAt: 1700050000000 },
			{ keyword: '武勇伝', learnedAt: 1700000011000, kind: 'common' },
		]);

		const friends = stripMeta(reloaded.getCollection('friends').data);
		assert.equal(friends.length, 1);
		assert.equal(friends[0].transferCode, 'abc-123');
		assert.equal(friends[0].married, true);
		assert.equal(friends[0].lastLoveIncrementedAt, '2026-12-20');

		const keywordMod = stripMeta(reloaded.getCollection('moduleData').data).find((m) => m.module === 'keyword');
		assert.deepEqual(keywordMod.data.ignored, ['NG語', 'SpamWord']);

		assert.equal(reloaded.getCollection('contexts').data.length, 2);
		assert.equal(reloaded.getCollection('guessingGame').data.length, 1);
		assert.equal(reloaded.getCollection('kazutori').data.length, 2);
		assert.equal(reloaded.getCollection('reminds').data.length, 2);
		assert.equal(reloaded.getCollection('timers').data.length, 1);
		assert.equal(reloaded.getCollection('aichatHist').data.length, 2);
		assert.equal(reloaded.getCollection('_keyword_trend').data.length, 0);

		// trend.json の往復同値性
		assert.deepEqual(JSON.parse(exported.trendJson), trendDoc);
	} finally {
		db.close();
	}
});

test('migrateFromLegacy: trend.json が無いときのみ旧 _keyword_trend を使う', () => {
	const lokiDb = new Loki('memory.json');
	lokiDb.addCollection('_keyword_trend', {}).insert({
		counts: { oldword: 4 },
		variants: { oldword: 'OldWord' },
		seenNoteIds: ['old-1'],
		lastNoteId: 'old-1',
	});

	const db = openDatabase({ filePath: ':memory:' });
	try {
		const report = migrateFromLegacy(db, { memoryJsonText: lokiDb.serialize() });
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
	const lokiDb = new Loki('memory.json');
	lokiDb.addCollection('_keyword_learnedKeywords', {}).insert([
		{ keyword: '猫', learnedAt: 2000, refreshedAt: 3000 },
		{ keyword: '猫', learnedAt: 1000, kind: 'common', refreshedAt: 5000 },
		{ keyword: '', learnedAt: 1000 },
	]);
	lokiDb.addCollection('_keyword_learnedAdjectives', {}).insert([
		{ keyword: '尊い', learnedAt: 4000 },
		{ keyword: '尊い', learnedAt: 1500 },
		{ keyword: '', learnedAt: 1000 },
	]);

	const db = openDatabase({ filePath: ':memory:' });
	try {
		const report = migrateFromLegacy(db, {
			memoryJsonText: lokiDb.serialize(),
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

		// 2回目は再実行ガードで拒否
		assert.throws(
			() => migrateFromLegacy(db, { memoryJsonText: lokiDb.serialize() }),
			LegacyMigrationAlreadyRanError,
		);

		// force: true で片方(memory.json のみ)を渡した場合、もう片方(trend)のデータは保持される
		repos.trend.increment('daily', '保持される語', 2);
		repos.keywords.insertKeyword({ keyword: 'v2専用語', kind: 'proper', learnedAt: 99999 });
		const forcedReport = migrateFromLegacy(db, {
			memoryJsonText: lokiDb.serialize(),
			force: true,
			nowMs: 10000,
		});
		assert.equal(forcedReport.counts.learned_keywords, 1);
		assert.deepEqual(
			repos.keywords.listAllKeywords().map((k) => k.keyword),
			['猫'],
		);
		assert.equal(repos.trend.listByPeriod('daily')[0].normalizedKey, '保持される語');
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

test('migrateFromLegacy: 同一ユーザーの10件以上のコンテキスト順序保持、先頭優先重複、空 ignored 書き戻し、未存在パスエラー', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		// 明示パス未存在ならエラーかつガード未記録
		assert.throws(
			() => migrateFromLegacy(db, { memoryJsonPath: '/nonexistent/path/memory.json' }),
			/not found/,
		);
		const repos = createRepositories(db);
		assert.equal(repos.kv.get('system', 'legacy_migrated_at'), undefined);

		const lokiDb = new Loki('memory.json');
		const ctxCol = lokiDb.addCollection('contexts', { indices: ['key'] });
		for (let i = 1; i <= 12; i++) {
			ctxCol.insert({ isChat: true, userId: 'u1', module: 'reminder', key: `rem-${i}` });
		}
		lokiDb.addCollection('friends', { indices: ['userId'] }).insert([
			{ userId: 'u1', name: '最初の名前', love: 10 },
			{ userId: 'u1', name: '後の名前', love: 99 },
		]);
		lokiDb.addCollection('moduleData', { indices: ['module'] }).insert([
			{ module: 'keyword', data: { ignored: ['古いNG語'] } },
			{ module: 'keyword', data: { ignored: ['重複側'] } },
		]);

		const report = migrateFromLegacy(db, { memoryJsonText: lokiDb.serialize(), nowMs: 5000 });
		assert.equal(report.mergedDuplicates.friends, 1);
		assert.equal(report.mergedDuplicates.moduleData, 1);
		assert.equal(repos.friends.getByUserId('u1').name, '最初の名前');
		assert.equal(repos.contexts.findByChatUser('u1').key, 'rem-1');
		assert.deepEqual(
			repos.contexts.listAll().map((c) => c.key),
			Array.from({ length: 12 }, (_, i) => `rem-${i + 1}`),
		);

		// v2 側で ignored を全削除しても exportToLegacy に古いリストが戻らない
		repos.keywords.removeIgnored('古いNG語');
		const exported = exportToLegacy(db);
		const reloaded = new Loki('check.json');
		reloaded.loadJSON(exported.memoryJson);
		const kwMod = reloaded.getCollection('moduleData').data.find((m) => m.module === 'keyword');
		assert.deepEqual(kwMod.data.ignored, []);
	} finally {
		db.close();
	}
});
