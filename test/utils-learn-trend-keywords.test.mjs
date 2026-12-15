// ランキング上位語句の強制学習と忘却期間リセット(src/utils/learn-trend-keywords.ts, src/modules/keyword/index.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
	filterTrendKeywordsForLearning,
	learnTrendKeywords,
} from '../built/utils/learn-trend-keywords.js';
import { getLearnedKeywords } from '../built/utils/gen-item-with-keyword.js';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');
const skipReason = !hasConfig && 'config.json がない';

function createMockAi() {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const db = new loki('learn-trend-test.json');
	return {
		log() {},
		getCollection(name, opts) {
			return db.getCollection(name) ?? db.addCollection(name, opts);
		},
		moduleData: db.addCollection('moduleData'),
	};
}

test('learnTrendKeywords は未学習語句を新規登録し、既学習語句は learnedAt を変えず refreshedAt を更新する', () => {
	const ai = createMockAi();
	const col = ai.getCollection('_keyword_learnedKeywords');
	const oldTime = new Date(2026, 0, 1, 10, 0).getTime();
	const todayMidnight = new Date(2026, 4, 11, 0, 0).getTime();
	const now = new Date(2026, 4, 11, 23, 0).getTime();

	col.insertOne({ keyword: 'youtube', learnedAt: oldTime, kind: 'proper' });
	col.insertOne({ keyword: 'Misskey', learnedAt: oldTime, kind: 'proper' });
	ai.moduleData.insertOne({ module: 'keyword', data: { ignored: ['ＮＧワード'] } });

	const beforeOmikuji = getLearnedKeywords(ai, todayMidnight);

	const res = learnTrendKeywords(ai, ['YouTube', 'ｙｏｕｔｕｂｅ', 'ラーメン', 'ngワード', 'Misskey', '  '], { now });
	assert.deepEqual(res.learned, ['ラーメン']);
	assert.deepEqual(res.refreshed, ['youtube', 'Misskey']);

	const docs = col.find();
	assert.equal(docs.length, 3);

	const yt = col.findOne({ keyword: 'youtube' });
	assert.equal(yt.learnedAt, oldTime, '既学習語句の learnedAt は変わらない');
	assert.equal(yt.refreshedAt, now, '既学習語句の refreshedAt が更新される');
	assert.equal(yt.kind, 'proper');

	const ramen = col.findOne({ keyword: 'ラーメン' });
	assert.equal(ramen.learnedAt, now);
	assert.equal(ramen.refreshedAt, undefined);
	assert.equal(ramen.kind, 'trend');

	// 23時台の再学習・新規学習後も、その日の0時より前の候補(おみくじ)は一切変わらない
	const afterOmikuji = getLearnedKeywords(ai, todayMidnight);
	assert.deepEqual(afterOmikuji, beforeOmikuji);
});

test('filterTrendKeywordsForLearning は NFKC・大小文字無視で重複と /forget 済みを除外する', () => {
	const ai = createMockAi();
	ai.moduleData.insertOne({ module: 'keyword', data: { ignored: ['NGWord'] } });

	const targets = filterTrendKeywordsForLearning(ai, ['東京', '東京', 'ngword', 'Ｍｉｓｓｋｅｙ', 'misskey', '']);
	assert.deepEqual(targets, ['東京', 'Ｍｉｓｓｋｅｙ']);
});

test('keyword モジュールの forget() は refreshedAt が30日以内なら忘れず、30日超で忘却対象にする', { skip: skipReason }, async () => {
	const { default: KeywordModule } = await import('../built/modules/keyword/index.js');
	const ai = createMockAi();
	const mod = new KeywordModule();
	mod.init(ai);

	const col = ai.getCollection('_keyword_learnedKeywords');
	const adjCol = ai.getCollection('_keyword_learnedAdjectives');
	mod.learnedKeywords = col;
	mod.learnedAdjectives = adjCol;
	mod.setData({ lastForgotOn: '2000-01-01' });

	const now = Date.now();
	const dayMs = 1000 * 60 * 60 * 24;

	// 40日前に覚えたが、5日前にランキング入りで再学習 → 忘れない
	col.insertOne({ keyword: '定番ワード', learnedAt: now - 40 * dayMs, refreshedAt: now - 5 * dayMs });
	// 40日前に覚え、35日前に再学習 → 30日超なので忘れる
	col.insertOne({ keyword: '昔の流行語', learnedAt: now - 40 * dayMs, refreshedAt: now - 35 * dayMs });
	// 40日前に覚え、再学習なし → 30日超なので忘れる
	col.insertOne({ keyword: '古い語句', learnedAt: now - 40 * dayMs });

	const origRandom = Math.random;
	Math.random = () => 0; // 忘却対象は確実に忘れる
	try {
		mod.forget();
	} finally {
		Math.random = origRandom;
	}

	const remaining = col.find().map(d => d.keyword);
	assert.deepEqual(remaining, ['定番ワード']);
});

test('keyword モジュールの report() はランキング由来の新規学習を内訳に含める', { skip: skipReason }, async () => {
	const { default: KeywordModule } = await import('../built/modules/keyword/index.js');
	const config = (await import('../built/config.js')).default;
	const origMaster = config.master;
	const sent = [];
	const ai = {
		...createMockAi(),
		async api(endpoint, params) {
			if (endpoint === 'users/show') return { id: 'master-id', username: params.username };
			return {};
		},
		async sendMessage(_userId, params) {
			sent.push(params.text);
		},
	};
	const mod = new KeywordModule();
	mod.init(ai);
	const col = ai.getCollection('_keyword_learnedKeywords');
	const adjCol = ai.getCollection('_keyword_learnedAdjectives');
	mod.learnedKeywords = col;
	mod.learnedAdjectives = adjCol;

	const now = Date.now();
	col.insertOne({ keyword: '固有名詞語', learnedAt: now, kind: 'proper' });
	col.insertOne({ keyword: '普通名詞語', learnedAt: now, kind: 'common' });
	col.insertOne({ keyword: 'トレンド語1', learnedAt: now, kind: 'trend' });
	col.insertOne({ keyword: 'トレンド語2', learnedAt: now, kind: 'trend' });

	try {
		config.master = 'master_user';
		await mod.report(0, 0);
		assert.equal(sent.length, 1);
		assert.match(sent[0], /覚えた: 4個\(固有名詞 1 \/ 普通名詞 1 \/ ランキング 2\)/);
	} finally {
		config.master = origMaster;
	}
});
