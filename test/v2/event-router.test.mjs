import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createRepositories,
	EventRouter,
	openDatabase,
	resolveReplyVisibility,
	ROUTING_STAGE_ORDER,
} from '../../built/core/index.js';
import { V2_BASE_ROUTING_MANIFEST, V2_ROUTING_MANIFEST } from '../../built/routing.js';

function makeMsg(overrides = {}) {
	return {
		id: 'note-100',
		userId: 'user-1',
		user: { id: 'user-1', name: 'Alice', username: 'alice', host: null, isBot: false },
		text: 'こんにちは',
		extractedText: 'こんにちは',
		isChat: false,
		replyId: null,
		visibility: 'public',
		includes: () => false,
		or: () => false,
		reply: async () => ({}),
		...overrides,
	};
}

test('resolveReplyVisibility: フォロワー限定はダイレクト(specified)にし、他は維持する', () => {
	assert.deepEqual(resolveReplyVisibility('public', 'u1'), { visibility: 'public', visibleUserIds: undefined });
	assert.deepEqual(resolveReplyVisibility('home', 'u1'), { visibility: 'home', visibleUserIds: undefined });
	assert.deepEqual(resolveReplyVisibility('followers', 'u1'), { visibility: 'specified', visibleUserIds: ['u1'] });
	assert.deepEqual(resolveReplyVisibility('specified', 'u1'), { visibility: 'specified', visibleUserIds: ['u1'] });
});

test('EventRouter: 自分自身と Bot のメッセージは無視しリアクションしない', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { contexts } = createRepositories(db);
		const reactions = [];
		const router = new EventRouter({
			contexts,
			selfUserId: 'ai-self',
			onReact: (id, r) => reactions.push([id, r]),
			sleepFn: async () => {},
		});

		const r1 = await router.handleMessage(makeMsg({ userId: 'ai-self' }));
		assert.equal(r1.ignored, true);

		const r2 = await router.handleMessage(
			makeMsg({ user: { id: 'bot-1', name: 'Bot', username: 'bot', host: null, isBot: true } }),
		);
		assert.equal(r2.ignored, true);
		assert.equal(reactions.length, 0);
	} finally {
		db.close();
	}
});

test('EventRouter: ACTIVE_CONTEXT は全 mentionHook より最優先。false 時のみ STAGE 1 へ進む', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { contexts } = createRepositories(db);
		const calls = [];
		const reactions = [];
		const sleeps = [];

		const router = new EventRouter({
			contexts,
			onReact: (id, r) => reactions.push([id, r]),
			sleepFn: async (ms) => sleeps.push(ms),
		});

		router.registerContextHook('talk', async (key) => {
			calls.push(`ctx:talk:${key}`);
			return { reaction: '🙌', immediate: true };
		});
		router.registerContextHook('fallback-mod', async () => {
			calls.push('ctx:fallback');
			return false;
		});
		router.registerMentionHook('SYSTEM_MASTER', 'keyword', async () => {
			calls.push('mention:keyword');
			return true;
		});

		// ケース1: コンテキストが応答すれば mentionHook(SYSTEM_MASTER)は呼ばれない
		contexts.upsert({
			id: 'c1',
			isChat: false,
			noteId: 'parent-1',
			userId: null,
			module: 'talk',
			key: 'nick',
			data: {},
			expiresAt: null,
			createdAt: 100,
		});
		const out1 = await router.handleMessage(makeMsg({ id: 'n1', replyId: 'parent-1' }));
		assert.equal(out1.usedContext, true);
		assert.equal(out1.handledBy, 'talk');
		assert.deepEqual(calls, ['ctx:talk:nick']);
		assert.deepEqual(reactions, [['n1', '🙌']]);
		assert.deepEqual(sleeps, []); // immediate: true

		// ケース2: contextHook が false を返したら STAGE 1(keyword) へフォールバック
		calls.length = 0;
		contexts.upsert({
			id: 'c2',
			isChat: false,
			noteId: 'parent-2',
			userId: null,
			module: 'fallback-mod',
			key: 'k',
			data: {},
			expiresAt: null,
			createdAt: 200,
		});
		const out2 = await router.handleMessage(makeMsg({ id: 'n2', replyId: 'parent-2' }));
		assert.equal(out2.usedContext, false);
		assert.equal(out2.handledBy, 'keyword');
		assert.deepEqual(calls, ['ctx:fallback', 'mention:keyword']);
		assert.deepEqual(sleeps, [1000]);
		assert.deepEqual(reactions[1], ['n2', 'love']);
	} finally {
		db.close();
	}
});

test('EventRouter: 未登録モジュールの孤立コンテキストは削除して STAGE 1 へフォールバックし、reaction: null はリアクション抑制', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { contexts } = createRepositories(db);
		const reactions = [];
		const router = new EventRouter({
			contexts,
			onReact: (id, r) => reactions.push([id, r]),
			sleepFn: async () => {},
		});

		contexts.upsert({
			id: 'orphan-1',
			isChat: false,
			noteId: 'parent-orphan',
			userId: null,
			module: 'removed-module',
			key: null,
			data: null,
			expiresAt: null,
			createdAt: 100,
		});

		const order = [];
		router.registerMentionHook('SYSTEM_MASTER', 'core', async () => {
			order.push('core');
			return undefined;
		});
		router.registerMentionHook('NATURAL_TALK', 'talk', async () => {
			order.push('talk');
			return false;
		});
		router.registerMentionHook('POST_TALK_FEATURE', 'follow', async () => {
			order.push('follow');
			return { reaction: null, immediate: true };
		});

		const out = await router.handleMessage(makeMsg({ id: 'n3', replyId: 'parent-orphan' }));
		assert.equal(contexts.findByNoteId('parent-orphan'), undefined);
		assert.deepEqual(order, ['core', 'talk', 'follow']);
		assert.equal(out.handledBy, 'follow');
		assert.equal(out.reaction, null);
		assert.equal(reactions.length, 0);
	} finally {
		db.close();
	}
});

test('V2_ROUTING_MANIFEST: 全28モジュールが重複なく配置され、v2-base は25モジュール', () => {
	const all = [
		...ROUTING_STAGE_ORDER.flatMap((s) => V2_ROUTING_MANIFEST.stages[s]),
		...V2_ROUTING_MANIFEST.passiveOnly,
	];
	assert.equal(all.length, 28);
	assert.equal(new Set(all).size, 28);

	const baseAll = [
		...ROUTING_STAGE_ORDER.flatMap((s) => V2_BASE_ROUTING_MANIFEST.stages[s]),
		...V2_BASE_ROUTING_MANIFEST.passiveOnly,
	];
	assert.equal(baseAll.length, 25);
	assert.equal(new Set(baseAll).size, 25);
});

test('EventRouter: 期限切れコンテキストをディスパッチ前にパージし mentionHook へ流す', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { contexts } = createRepositories(db);
		let now = 1000;
		const router = new EventRouter({
			contexts,
			clock: { nowMs: () => now },
			sleepFn: async () => {},
		});
		let ctxCalled = false;
		let mentionCalled = false;
		router.registerContextHook('core', async () => {
			ctxCalled = true;
			return true;
		});
		router.registerMentionHook('SYSTEM_MASTER', 'core', async () => {
			mentionCalled = true;
			return true;
		});
		contexts.upsert({
			id: 'c-exp',
			isChat: true,
			noteId: null,
			userId: 'u1',
			module: 'core',
			key: 'chat:u1',
			data: {},
			expiresAt: 1500,
			createdAt: 1000,
		});
		now = 2000;
		const out = await router.handleMessage(makeMsg({ id: 'ch1', isChat: true }));
		assert.equal(ctxCalled, false);
		assert.equal(mentionCalled, true);
		assert.equal(out.handledBy, 'core');
		assert.equal(out.usedContext, false);
		assert.equal(contexts.findByChatUser('u1'), undefined);
	} finally {
		db.close();
	}
});
