// 学習: 覚えない形容詞の忘却(keyword モジュール)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');

test('覚えない形容詞の一覧に当てはまる語は、日付が変わったときの忘却で消える', { skip: !hasConfig && 'config.json がない' }, async () => {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const config = (await import('../built/config.js')).default;
	const origEnabled = config.keywordEnabled;
	const origMaster = config.master;
	config.keywordEnabled = true;
	config.master = undefined;
	const Keyword = (await import('../built/modules/keyword/index.js')).default;

	const db = new loki('test.json');
	const cols = {};
	const getCollection = (name, opts) => cols[name] ?? (cols[name] = db.addCollection(name, opts));
	const logs = [];
	const ai = { account: { id: 'bot' }, moduleData: getCollection('moduleData'), getCollection, log: m => logs.push(m) };

	const { setTimeout: realSetTimeout, setInterval: realSetInterval } = globalThis;
	globalThis.setTimeout = () => ({});
	globalThis.setInterval = () => ({});
	try {
		const mod = new Keyword();
		mod.init(ai);
		mod.install();

		// 初回スキップを済ませて前日扱いにする
		mod.setData({ lastForgotOn: '2000/1/1' });
		const now = Date.now();
		cols._keyword_learnedAdjectives.insert([
			{ keyword: 'キモい', learnedAt: now },
			{ keyword: '臭い', learnedAt: now },
			{ keyword: '多い', learnedAt: now },
			{ keyword: '最悪な', learnedAt: now },
			{ keyword: '普通な', learnedAt: now },
			{ keyword: '美味しい', learnedAt: now },
			{ keyword: 'シュールな', learnedAt: now },
		]);

		mod.forget();

		const remaining = cols._keyword_learnedAdjectives.find().map(doc => doc.keyword);
		assert.deepEqual(remaining, ['美味しい', 'シュールな']);
	} finally {
		globalThis.setTimeout = realSetTimeout;
		globalThis.setInterval = realSetInterval;
		config.keywordEnabled = origEnabled;
		config.master = origMaster;
	}
});

test('語幹だけで /forget したときも、学習済みのナ形容詞(〜な)を忘れて以後覚えないようにする', { skip: !hasConfig && 'config.json がない' }, async () => {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const config = (await import('../built/config.js')).default;
	const origEnabled = config.keywordEnabled;
	const origMaster = config.master;
	config.keywordEnabled = true;
	config.master = 'master_user';
	const Keyword = (await import('../built/modules/keyword/index.js')).default;

	const db = new loki('test.json');
	const cols = {};
	const getCollection = (name, opts) => cols[name] ?? (cols[name] = db.addCollection(name, opts));
	const ai = { account: { id: 'bot' }, moduleData: getCollection('moduleData'), getCollection, log: () => {} };

	const { setTimeout: realSetTimeout, setInterval: realSetInterval } = globalThis;
	globalThis.setTimeout = () => ({});
	globalThis.setInterval = () => ({});
	try {
		const mod = new Keyword();
		mod.init(ai);
		const hooks = mod.install();

		const now = Date.now();
		cols._keyword_learnedAdjectives.insert([
			{ keyword: 'シュールな', learnedAt: now },
			{ keyword: '奇妙な', learnedAt: now },
			{ keyword: '猫っぽい', learnedAt: now },
			{ keyword: '猫らしい', learnedAt: now },
			{ keyword: '猫的な', learnedAt: now },
		]);

		const replies = [];
		const msg = {
			text: '/forget シュール',
			extractedText: '/forget シュール',
			user: { username: 'master_user', host: null },
			reply: text => replies.push(text),
		};

		const handled = await hooks.mentionHook(msg);
		assert.equal(handled, true);
		assert.deepEqual(cols._keyword_learnedAdjectives.find().map(doc => doc.keyword), ['奇妙な', '猫っぽい', '猫らしい', '猫的な']);
		assert.deepEqual(mod.getData().ignored, ['シュール']);
		assert.equal(replies[0], '「シュール」を忘れて、覚えないようにしました');

		const handledNoun = await hooks.mentionHook({
			text: '/forget 猫',
			extractedText: '/forget 猫',
			user: { username: 'master_user', host: null },
			reply: text => replies.push(text),
		});
		assert.equal(handledNoun, true);
		assert.deepEqual(cols._keyword_learnedAdjectives.find().map(doc => doc.keyword), ['奇妙な']);
		assert.deepEqual(mod.getData().ignored, ['シュール', '猫']);
		assert.equal(replies[1], '「猫」を忘れて、覚えないようにしました');
	} finally {
		globalThis.setTimeout = realSetTimeout;
		globalThis.setInterval = realSetInterval;
		config.keywordEnabled = origEnabled;
		config.master = origMaster;
	}
});
