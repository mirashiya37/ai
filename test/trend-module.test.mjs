// ワード集計の独立収集モジュール(src/modules/trend/index.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');
const skipReason = !hasConfig && 'config.json がない';

function makeToken(surface) {
	return [surface, '名詞', '固有名詞', '一般', '*', '*', '*', surface, 'ヨミ'];
}

async function createTrendEnv({ pagesByUntilId, ignored = [], failAnalyze = false } = {}) {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const { default: TrendModule } = await import('../built/modules/trend/index.js');
	const { getLastTrendNoteId, peekTrendWithCount } = await import('../built/utils/keyword-trend.js');

	const db = new loki('test.json');
	const moduleData = db.addCollection('moduleData');
	if (ignored.length > 0) {
		moduleData.insertOne({ module: 'keyword', data: { ignored } });
	}

	const apiCalls = [];
	const ai = {
		account: { id: 'ai-bot-id' },
		log() {},
		moduleData,
		getCollection(name) {
			return db.getCollection(name) ?? db.addCollection(name);
		},
		async api(endpoint, params) {
			apiCalls.push({ endpoint, params });
			if (endpoint === 'notes/global-timeline') {
				const key = params.untilId ?? 'first';
				return pagesByUntilId(key, apiCalls.length);
			}
			return {};
		},
	};

	const mod = new TrendModule();
	mod.init(ai);
	// テストでは Sudachi の代わりに本文を空白区切りで固有名詞トークン化する
	Object.defineProperty(mod, 'analyzeTexts', {
		value: async texts => {
			if (failAnalyze) throw new Error('analyze failed');
			return texts.map(t => t.split(/\s+/).filter(Boolean).map(makeToken));
		},
		configurable: true,
	});

	return { ai, mod, apiCalls, getLastTrendNoteId, peekTrendWithCount };
}

function makeNote(id, userId, text, extra = {}) {
	return {
		id,
		userId,
		text,
		visibility: 'public',
		cw: null,
		user: { isBot: false },
		...extra,
	};
}

test('初回は最新1ページのみ取得して lastNoteId を記録し、2回目以降は untilId で前回の位置まで遡る', { skip: skipReason }, async () => {
	// 1回目: 100件フルのページが返っても、初回は1ページで止まる
	let run = 1;
	const firstPage = Array.from({ length: 100 }, (_, i) =>
		makeNote(`p1-${100 - i}`, `u-${i}`, i < 2 ? '東京' : 'その他')
	);
	// 2回目: 1ページ目(100件) + 2ページ目(途中に前回先頭 p1-100 がある)
	const run2Page1 = Array.from({ length: 100 }, (_, i) =>
		makeNote(`p2a-${100 - i}`, `u2a-${i}`, i < 2 ? '大阪' : 'その他')
	);
	const run2Page2 = [
		makeNote('p2b-2', 'u2b-1', '福岡'),
		makeNote('p2b-1', 'u2b-2', '福岡'),
		makeNote('p1-100', 'u-0', '東京'), // ← 前回先頭に到達したらここで止める
		makeNote('p1-99', 'u-1', '京都'),
	];

	const env = await createTrendEnv({
		pagesByUntilId(key) {
			if (run === 1) return firstPage;
			if (key === 'first') return run2Page1;
			if (key === 'p2a-1') return run2Page2;
			return [];
		},
	});

	// 1回目実行
	await env.mod.collect();
	assert.equal(env.apiCalls.length, 1);
	assert.equal(env.getLastTrendNoteId(env.ai), 'p1-100');
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'daily').filter(t => t.keyword === '東京'), [
		{ keyword: '東京', count: 2 },
	]);

	// 2回目実行: untilId で2ページ目まで遡り、p1-100 で止まる(京都は読まない)
	run = 2;
	await env.mod.collect();
	assert.equal(env.apiCalls.length, 3);
	assert.equal(env.apiCalls[2].params.untilId, 'p2a-1');
	assert.equal(env.getLastTrendNoteId(env.ai), 'p2a-100');
	const trend = env.peekTrendWithCount(env.ai, 10, 2, 'daily');
	assert.equal(trend.find(t => t.keyword === '大阪')?.count, 2);
	assert.equal(trend.find(t => t.keyword === '福岡')?.count, 2);
	assert.equal(trend.find(t => t.keyword === '京都'), undefined);
});

test('1収集周期内の同一ユーザー連投・Bot・CW・非公開・自分自身・/forget 語句を正しくフィルタする', { skip: skipReason }, async () => {
	const notes = [
		makeNote('n1', 'u1', '東京'),
		makeNote('n2', 'u1', '東京'), // 同一ユーザー連投 → 1回に制限
		makeNote('n3', 'u2', '東京'), // 別ユーザー → 計2回
		makeNote('n4', 'u3', '除外語'),
		makeNote('n5', 'u4', '除外語'),
		makeNote('n6', 'bot1', 'ボット語', { user: { isBot: true } }),
		makeNote('n7', 'bot2', 'ボット語', { user: { isBot: true } }),
		makeNote('n8', 'ai-bot-id', '自分語'),
		makeNote('n9', 'ai-bot-id', '自分語'),
		makeNote('n10', 'u5', '内緒語', { visibility: 'home' }),
		makeNote('n11', 'u6', '内緒語', { cw: 'ネタバレ' }),
	];

	const env = await createTrendEnv({
		pagesByUntilId: () => notes,
		ignored: ['除外語'],
	});

	await env.mod.collect();
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'daily'), [
		{ keyword: '東京', count: 2 },
	]);
});

test('形態素解析に失敗したときは lastNoteId を進めない', { skip: skipReason }, async () => {
	const env = await createTrendEnv({
		pagesByUntilId: () => [makeNote('n1', 'u1', '東京')],
		failAnalyze: true,
	});

	await env.mod.collect();
	assert.equal(env.getLastTrendNoteId(env.ai), null);
});

test('前回の lastNoteId の投稿が削除されていても、同じ長さの古い ID に到達したら遡りを止める', { skip: skipReason }, async () => {
	let run = 1;
	const env = await createTrendEnv({
		pagesByUntilId(key) {
			if (run === 1) {
				return [makeNote('0000000100', 'u1', '東京')];
			}
			// 2回目: 0000000100 は削除されており、0000000102 → 0000000101 → 0000000099 の順で返る
			if (key === 'first') {
				return [
					makeNote('0000000102', 'u2', '大阪'),
					makeNote('0000000101', 'u3', '大阪'),
					makeNote('0000000099', 'u4', '京都'),
					makeNote('0000000098', 'u5', '京都'),
				];
			}
			return [];
		},
	});

	await env.mod.collect();
	assert.equal(env.getLastTrendNoteId(env.ai), '0000000100');

	run = 2;
	await env.mod.collect();
	assert.equal(env.apiCalls.length, 2);
	assert.equal(env.getLastTrendNoteId(env.ai), '0000000102');
	const trend = env.peekTrendWithCount(env.ai, 10, 2, 'daily');
	assert.equal(trend.find(t => t.keyword === '大阪')?.count, 2);
	assert.equal(trend.find(t => t.keyword === '京都'), undefined);
});

test('前回の lastNoteId の投稿が削除されていて新着0件のときは lastNoteId を古いIDに戻さない', { skip: skipReason }, async () => {
	let run = 1;
	const env = await createTrendEnv({
		pagesByUntilId() {
			if (run === 1) return [makeNote('0000000100', 'u1', '東京')];
			// 0000000100 が削除され、より古い 0000000099 しか残っていない状態
			return [makeNote('0000000099', 'u2', '京都')];
		},
	});

	await env.mod.collect();
	assert.equal(env.getLastTrendNoteId(env.ai), '0000000100');

	run = 2;
	await env.mod.collect();
	assert.equal(env.getLastTrendNoteId(env.ai), '0000000100');
});

test('config.trendIgnoredKeywords に指定した語句は表記ゆれも含めてランキング集計から除外し、普通名詞やOOVカタカナ名詞は集計する', { skip: skipReason }, async () => {
	const config = (await import('../built/config.js')).default;
	const origIgnored = config.trendIgnoredKeywords;
	config.trendIgnoredKeywords = ['YouTube'];
	try {
		const notes = [
			makeNote('n1', 'u1', 'youtube ＹｏｕＴｕｂｅ ラーメン ゼンゼロ ﾎﾞﾂﾜｰﾄﾞ'),
			makeNote('n2', 'u2', 'ＹｏｕＴｕｂｅ ラーメン ゼンゼロ ボツワード'),
		];
		const env = await createTrendEnv({
			pagesByUntilId: () => notes,
			ignored: ['ボツワード'],
		});
		Object.defineProperty(env.mod, 'analyzeTexts', {
			value: async texts => texts.map(t => t.split(/\s+/).map(w => {
				if (w === 'ラーメン') return [w, '名詞', '普通名詞', '一般', '*', '*', '*', w, 'ラーメン'];
				if (w === 'ゼンゼロ' || w === 'ﾎﾞﾂﾜｰﾄﾞ' || w === 'ボツワード') return [w, '名詞', '普通名詞', '一般', '*', '*', '*', w]; // OOV(読みなし)
				return makeToken(w);
			})),
			configurable: true,
		});

		await env.mod.collect();
		assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'daily'), [
			{ keyword: 'ゼンゼロ', count: 2 },
			{ keyword: 'ラーメン', count: 2 },
		]);
	} finally {
		if (origIgnored === undefined) delete config.trendIgnoredKeywords;
		else config.trendIgnoredKeywords = origIgnored;
	}
});
