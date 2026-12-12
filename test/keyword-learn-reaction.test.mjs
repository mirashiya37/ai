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

test('reactToLearnedNote はフォロー中ユーザーの指定ノートへ :ablobcatpnd_techo: でリアクションを送る', { skip: !hasConfig && 'config.json がない' }, async () => {
	const userLookups = [];
	const ctx = await setupModule({
		apiImpl: async (endpoint, param) => {
			if (endpoint === 'users/show') {
				userLookups.push(param);
				return { id: param.userId, isFollowing: true };
			}
			return [];
		},
	});
	try {
		assert.equal(ctx.LEARNED_REACTION, ':ablobcatpnd_techo:');
		await ctx.mod.reactToLearnedNote('note-123', 'user-1');
		assert.deepEqual(userLookups, [{ userId: 'user-1' }]);
		assert.deepEqual(ctx.reactions, [{ noteId: 'note-123', reaction: ':ablobcatpnd_techo:' }]);
		assert.ok(!ctx.logs.some(line => line.includes('Failed to react')));
	} finally {
		ctx.restore();
	}
});

test('reactToLearnedNote はフォローしていないユーザーのノートにはリアクションを送らない', { skip: !hasConfig && 'config.json がない' }, async () => {
	const ctx = await setupModule({
		apiImpl: async (endpoint, param) => {
			if (endpoint === 'users/show') {
				return param.userId === 'user-unfollowed' ? { id: param.userId, isFollowing: false } : { id: param.userId };
			}
			return [];
		},
	});
	try {
		await ctx.mod.reactToLearnedNote('note-123', 'user-unfollowed');
		await ctx.mod.reactToLearnedNote('note-124', 'user-unknown');
		await ctx.mod.reactToLearnedNote('note-125', '');
		assert.deepEqual(ctx.reactions, []);
		assert.ok(!ctx.logs.some(line => line.includes('Failed to react')));
	} finally {
		ctx.restore();
	}
});

test('reactToLearnedNote は API が失敗しても例外を投げずログに残す', { skip: !hasConfig && 'config.json がない' }, async () => {
	const ctx = await setupModule({
		apiImpl: async (endpoint, param) => {
			if (endpoint === 'users/show') {
				if (param.userId === 'user-show-fail') throw new Error('USER_NOT_FOUND');
				return { id: param.userId, isFollowing: true };
			}
			if (endpoint === 'notes/reactions/create') throw new Error('ALREADY_REACTED');
			return [];
		},
	});
	try {
		await assert.doesNotReject(() => ctx.mod.reactToLearnedNote('note-456', 'user-1'));
		assert.equal(ctx.reactions.length, 1);
		assert.ok(ctx.logs.some(line => line.includes('Failed to react to note note-456') && line.includes('ALREADY_REACTED')));

		await assert.doesNotReject(() => ctx.mod.reactToLearnedNote('note-789', 'user-show-fail'));
		assert.equal(ctx.reactions.length, 1);
		assert.ok(ctx.logs.some(line => line.includes('Failed to fetch user user-show-fail for note note-789') && line.includes('USER_NOT_FOUND')));
	} finally {
		ctx.restore();
	}
});

test('learn: フォロー中ユーザーの学習元ノートにだけリアクションし、未フォロー時は投稿だけ行う', { skip: skipSudachi }, async () => {
	const calls = [];
	const notes = [
		{ id: 'note-proper', userId: 'u-followed', visibility: 'public', cw: null, text: '初音ミク' },
		{ id: 'note-common', userId: 'u-unfollowed', visibility: 'public', cw: null, text: '武勇伝' },
		{ id: 'note-proper-fail', userId: 'u-followed-fail', visibility: 'public', cw: null, text: '東京タワー' },
	];
	let failReaction = false;
	const ctx = await setupModule({
		postImpl: async () => { calls.push('post'); },
		apiImpl: async (endpoint, param) => {
			if (endpoint === 'notes/global-timeline') return notes;
			if (endpoint === 'users/show') {
				return { id: param.userId, isFollowing: param.userId !== 'u-unfollowed' };
			}
			if (endpoint === 'notes/reactions/create') {
				calls.push(`react:${param.noteId}`);
				if (failReaction) throw new Error('REACTION_ERROR');
			}
			return [];
		},
	});
	try {
		ctx.config.sudachi = 'sudachipy';

		// 1回目: 未フォローユーザーの普通名詞(武勇伝)を学習 → 投稿はするがリアクションしない
		ctx.config.keywordProperRate = 0;
		await ctx.mod.learn();
		assert.equal(ctx.posts.length, 1);
		assert.deepEqual(ctx.reactions, []);
		assert.deepEqual(calls, ['post']);

		// 2回目: フォロー中ユーザーの固有名詞を学習 → 投稿後にリアクションする
		ctx.config.keywordProperRate = 1;
		await ctx.mod.learn();
		assert.equal(ctx.posts.length, 2);
		assert.equal(ctx.reactions.length, 1);
		assert.equal(ctx.reactions[0].reaction, ':ablobcatpnd_techo:');
		assert.ok(['note-proper', 'note-proper-fail'].includes(ctx.reactions[0].noteId));
		assert.deepEqual(calls.slice(1), ['post', `react:${ctx.reactions[0].noteId}`]);

		// 3回目: 残りのフォロー中ユーザーの固有名詞を学習。リアクションが失敗しても例外にならず投稿は完了する
		failReaction = true;
		await assert.doesNotReject(() => ctx.mod.learn());
		assert.equal(ctx.posts.length, 3);
		assert.equal(ctx.reactions.length, 2);
		assert.ok(ctx.logs.some(line => line.includes(`Failed to react to note ${ctx.reactions[1].noteId}`)));
	} finally {
		ctx.restore();
	}
});
