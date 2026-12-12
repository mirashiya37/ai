// 学習: 語句を覚えたときの学習元ノートへのリアクション(keyword モジュール)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');
const has = command => spawnSync('sh', ['-c', `command -v ${command}`]).status === 0;
const skipSudachi = !hasConfig ? 'config.json がない' : !has('sudachipy') ? 'sudachipy が入っていない' : false;

async function setupModule({ apiImpl, postImpl } = {}) {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const config = (await import('../built/config.js')).default;
	const savedConfig = { ...config };
	config.keywordEnabled = true;
	config.chartEnabled = false;

	const { default: Keyword, LEARNED_REACTION } = await import('../built/modules/keyword/index.js');

	const db = new loki('test.json');
	const cols = {};
	const getCollection = (name, opts) => cols[name] ?? (cols[name] = db.addCollection(name, opts));
	const logs = [];
	const posts = [];
	const reactions = [];

	const ai = {
		account: { id: 'bot' },
		moduleData: getCollection('moduleData'),
		getCollection,
		log: m => logs.push(m),
		post: async param => {
			posts.push(param);
			if (postImpl) return postImpl(param);
		},
		api: async (endpoint, param) => {
			if (endpoint === 'notes/reactions/create') reactions.push(param);
			if (apiImpl) return apiImpl(endpoint, param);
			return [];
		},
	};

	const { setTimeout: realSetTimeout, setInterval: realSetInterval } = globalThis;
	globalThis.setTimeout = () => ({});
	globalThis.setInterval = () => ({});
	try {
		const mod = new Keyword();
		mod.init(ai);
		mod.install();
		return {
			mod,
			cols,
			logs,
			posts,
			reactions,
			LEARNED_REACTION,
			config,
			restore: () => {
				for (const key of Object.keys(config)) if (!(key in savedConfig)) delete config[key];
				Object.assign(config, savedConfig);
			},
		};
	} finally {
		globalThis.setTimeout = realSetTimeout;
		globalThis.setInterval = realSetInterval;
	}
}

test('reactToLearnedNote は指定ノートへ :ablobcatpnd_techo: でリアクションを送る', { skip: !hasConfig && 'config.json がない' }, async () => {
	const ctx = await setupModule();
	try {
		assert.equal(ctx.LEARNED_REACTION, ':ablobcatpnd_techo:');
		await ctx.mod.reactToLearnedNote('note-123');
		assert.deepEqual(ctx.reactions, [{ noteId: 'note-123', reaction: ':ablobcatpnd_techo:' }]);
		assert.ok(!ctx.logs.some(line => line.includes('Failed to react')));
	} finally {
		ctx.restore();
	}
});

test('reactToLearnedNote はリアクション API が失敗しても例外を投げずログに残す', { skip: !hasConfig && 'config.json がない' }, async () => {
	const ctx = await setupModule({
		apiImpl: async endpoint => {
			if (endpoint === 'notes/reactions/create') throw new Error('ALREADY_REACTED');
			return [];
		},
	});
	try {
		await assert.doesNotReject(() => ctx.mod.reactToLearnedNote('note-456'));
		assert.equal(ctx.reactions.length, 1);
		assert.ok(ctx.logs.some(line => line.includes('Failed to react to note note-456') && line.includes('ALREADY_REACTED')));
	} finally {
		ctx.restore();
	}
});

test('learn: 固有名詞・普通名詞のどちらを覚えても投稿後に学習元ノートへリアクションする(失敗しても投稿は完了)', { skip: skipSudachi }, async () => {
	const calls = [];
	const notes = [
		{ id: 'note-proper', userId: 'u1', visibility: 'public', cw: null, text: '初音ミク' },
		{ id: 'note-common', userId: 'u2', visibility: 'public', cw: null, text: '武勇伝' },
	];
	let failReaction = false;
	const ctx = await setupModule({
		postImpl: async () => { calls.push('post'); },
		apiImpl: async (endpoint, param) => {
			if (endpoint === 'notes/global-timeline') return notes;
			if (endpoint === 'notes/reactions/create') {
				calls.push(`react:${param.noteId}`);
				if (failReaction) throw new Error('REACTION_ERROR');
			}
			return [];
		},
	});
	try {
		ctx.config.morphAnalyzer = 'sudachi';
		ctx.config.sudachi = 'sudachipy';
		ctx.config.sudachiDict = 'full';

		// 1回目: 固有名詞(初音ミク)を学習
		ctx.config.keywordProperRate = 1;
		await ctx.mod.learn();
		assert.equal(ctx.posts.length, 1);
		assert.deepEqual(ctx.reactions, [{ noteId: 'note-proper', reaction: ':ablobcatpnd_techo:' }]);
		assert.deepEqual(calls, ['post', 'react:note-proper']);

		// 2回目: 普通名詞(武勇伝)を学習。リアクションが失敗しても例外にならず投稿は完了する
		ctx.config.keywordProperRate = 0;
		failReaction = true;
		await assert.doesNotReject(() => ctx.mod.learn());
		assert.equal(ctx.posts.length, 2);
		assert.equal(ctx.reactions[1].noteId, 'note-common');
		assert.equal(ctx.reactions[1].reaction, ':ablobcatpnd_techo:');
		assert.ok(ctx.logs.some(line => line.includes('Failed to react to note note-common')));
	} finally {
		ctx.restore();
	}
});
