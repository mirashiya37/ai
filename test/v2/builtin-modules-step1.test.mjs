import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
	createRepositories,
	CustomEmojiCatalogService,
	EventRouter,
	FakeJstClock,
	LlmService,
	createMfmService,
	MisskeyClient,
	MisskeyStream,
	openDatabase,
	Scheduler,
} from '../../built/core/index.js';
import { AiRuntime } from '../../built/builtin/runtime/index.js';
import { createCoreModule } from '../../built/builtin/modules/core/index.js';
import { createPingModule } from '../../built/builtin/modules/ping/index.js';
import { createDiceModule } from '../../built/builtin/modules/dice/index.js';
import { createEmojiModule } from '../../built/builtin/modules/emoji/index.js';
import { createFollowModule } from '../../built/builtin/modules/follow/index.js';
import { createWelcomeModule } from '../../built/builtin/modules/welcome/index.js';
import { createServerModule } from '../../built/builtin/modules/server/index.js';
import { createSleepReportModule } from '../../built/builtin/modules/sleep-report/index.js';

function createHarness(options = {}) {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(options.nowMs ?? Date.parse('2026-12-22T12:00:00+09:00'));

	if (options.lastWakingAt !== undefined) {
		repos.kv.set('meta', 'root', { lastWakingAt: options.lastWakingAt }, options.lastWakingAt);
	}

	const apiCalls = [];
	let noteSeq = 1;
	const client = new MisskeyClient({
		apiUrl: 'https://example.test/api',
		token: 't',
		fetchFn: async (url, init) => {
			const endpoint = String(url).replace('https://example.test/api/', '');
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			apiCalls.push({ endpoint, body });

			if (endpoint === 'notes/create') {
				return new Response(
					JSON.stringify({ createdNote: { id: `bot-note-${noteSeq++}`, text: body.text ?? null } }),
					{ status: 200 },
				);
			}
			if (endpoint === 'users/show') {
				return new Response(
					JSON.stringify({
						id: body.userId ?? 'u1',
						username: 'alice',
						name: 'Alice',
						host: null,
						isFollowing: options.isFollowing ?? false,
					}),
					{ status: 200 },
				);
			}
			return new Response(JSON.stringify({}), { status: 200 });
		},
	});

	const sockets = [];
	const stream = new MisskeyStream({
		wsUrl: 'wss://example.test',
		token: 't',
		webSocketFactory: () => {
			const ws = new EventEmitter();
			ws.readyState = 1;
			ws.sent = [];
			ws.send = (d) => ws.sent.push(JSON.parse(d));
			ws.close = () => {
				ws.readyState = 3;
				ws.emit('close');
			};
			sockets.push(ws);
			queueMicrotask(() => ws.emit('open'));
			return ws;
		},
	});

	const router = new EventRouter({
		contexts: repos.contexts,
		selfUserId: 'bot',
		clock,
		onReact: async (noteId, reaction) => {
			await client.api('notes/reactions/create', { noteId, reaction });
		},
		sleepFn: async () => {},
	});
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers });

	const runtime = new AiRuntime({
		account: { id: 'bot', name: '藍', username: 'ai', host: null },
		version: '2.0.0-base',
		config: {
			host: 'https://example.test',
			wsUrl: 'wss://example.test',
			apiUrl: 'https://example.test/api',
			i: 't',
			master: 'masteruser',
			serverName: 'テスト鯖',
			memoryDir: 'data',
			sudachi: 'sudachipy',
			notingEnabled: true,
			chartEnabled: true,
			keywordEnabled: false,
			reversiEnabled: false,
			serverMonitoring: options.serverMonitoring ?? false,
			checkEmojisEnabled: false,
			aichatRandomTalkEnabled: false,
			aichatRandomTalkProbability: 0.02,
			aichatRandomTalkIntervalMinutes: 720,
			aichatGroundingWithGoogleSearchAlwaysEnabled: false,
		},
		client,
		stream,
		db,
		repos,
		router,
		scheduler,
		clock,
		mfm: createMfmService(),
		morph: { analyze: async () => [], analyzeBatch: async () => [] },
		render: { createCanvas: () => { throw new Error('unused'); } },
		llm: new LlmService({ apiKey: undefined }),
		emojiCatalog: new CustomEmojiCatalogService({ client, clock }),
		sleepFn: async () => {},
		refreshUserOnMessage: false,
	});

	const emitChannel = (channelName, type, body) => {
		const ws = sockets[0];
		const conn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === channelName);
		assert.ok(conn, `channel ${channelName} should be connected`);
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: conn.body.id, type, body } }));
	};

	return { runtime, repos, clock, apiCalls, emitChannel };
}

const STEP1_MANIFEST = {
	stages: {
		SYSTEM_MASTER: ['core'],
		PRE_TALK_FEATURE: [],
		NATURAL_TALK: [],
		POST_TALK_FEATURE: ['emoji', 'dice', 'ping', 'follow'],
	},
	passiveOnly: ['welcome', 'server', 'sleep-report'],
};

function registerStep1Modules(runtime, opts = {}) {
	runtime.registerModules([
		createCoreModule(),
		createPingModule(),
		createDiceModule({ rng: opts.diceRng ?? (() => 0.5) }),
		createEmojiModule({ rng: opts.emojiRng ?? (() => 0) }),
		createFollowModule(),
		createWelcomeModule({ renoteDelayMs: 10, reactDelayMs: 20 }),
		createServerModule({ sampleIntervalMs: 10, checkIntervalMs: 25, warnCooldownMs: 60_000 }),
		createSleepReportModule(),
	]);
}

test('Step 2-1 modules: core (名前記憶コンテキスト・引き継ぎ・modules・version) + ping + dice + emoji + follow', async () => {
	const h = createHarness({ isFollowing: false });
	try {
		registerStep1Modules(h.runtime);
		h.runtime.start(STEP1_MANIFEST);
		await new Promise((r) => setTimeout(r, 15));

	const sendMention = async (id, text, replyId = null) => {
		h.emitChannel('main', 'mention', {
			id,
			createdAt: '2026-12-22T03:00:00.000Z',
			userId: 'u1',
			user: { id: 'u1', name: 'Alice', username: 'alice', host: null },
			text,
			cw: null,
			visibility: 'public',
			replyId,
			renoteId: null,
		});
		await new Promise((r) => setTimeout(r, 25));
	};

	// 1. ping
	await sendMention('m1', '@ai ping');
	assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text === 'PONG!'));

	// 2. dice (2d6 with rng=0.5 -> 4 4)
	await sendMention('m2', '@ai 2d6');
	assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text === '4 4 です！'));

	// 3. emoji
	await sendMention('m3', '@ai 絵文字');
	assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text.includes('こんなのはどうですか？→')));

	// 4. core: version & modules
	await sendMention('m4', '@ai version');
	assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text.includes('v2.0.0-base')));
	await sendMention('m5', '@ai modules');
	assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text.includes('sleep-report')));

	// 5. core: setName (敬称なし -> 「さん付け？」 -> 第三者の「はい」は無視 -> 本人の「はい」で確定)
	const beforeCount = h.apiCalls.length;
	await sendMention('m6', '@ai ありすって呼んで');
	const sanCall = h.apiCalls.slice(beforeCount).find((c) => c.endpoint === 'notes/create');
	assert.equal(sanCall.body.text, 'さん付けした方がいいですか？');

	const botReplyId = h.repos.contexts.listAll()[0].noteId;
	h.emitChannel('main', 'mention', {
		id: 'm7-other',
		createdAt: '2026-12-22T03:00:00.000Z',
		userId: 'u2',
		user: { id: 'u2', name: 'Bob', username: 'bob', host: null },
		text: '@ai はい',
		cw: null,
		visibility: 'public',
		replyId: botReplyId,
		renoteId: null,
	});
	await new Promise((r) => setTimeout(r, 25));
	assert.equal(h.repos.friends.getByUserId('u2')?.name ?? null, null);
	assert.equal(h.repos.contexts.listAll().filter((c) => c.module === 'core').length, 1);

	await sendMention('m7', '@ai はい', botReplyId);
	assert.equal(h.repos.friends.getByUserId('u1').name, 'ありすさん');

	// 5b. core: 記憶引き継ぎはチャット限定 & 使い捨て
	const emitChat = async (id, userId, username, text) => {
		h.emitChannel('main', 'newChatMessage', {
			id,
			createdAt: '2026-12-22T03:00:00.000Z',
			fromUserId: userId,
			fromUser: { id: userId, name: username, username, host: null },
			text,
		});
		await new Promise((r) => setTimeout(r, 25));
	};
	await sendMention('m-tr-pub', '@ai 引き継ぎ');
	assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'm-tr-pub' && c.body.text.includes('チャット')));
	await emitChat('c-tr-1', 'u1', 'alice', '引き継ぎ');
	const codeMsg = h.apiCalls.find((c) => c.endpoint === 'chat/messages/create-to-user' && c.body.text?.includes('合言葉は「'));
	assert.ok(codeMsg);
	const codeMatch = codeMsg.body.text.match(/「(.+?)」/);
	assert.ok(codeMatch?.[1]);
	const issuedCode = codeMatch[1];
	await emitChat('c-tr-2', 'u2', 'bob', `「${issuedCode}」`);
	assert.equal(h.repos.friends.getByUserId('u2')?.name, 'ありすさん');
	// 2回目は失敗
	await emitChat('c-tr-3', 'u3', 'charlie', `「${issuedCode}」`);
	assert.equal(h.repos.friends.getByUserId('u3')?.name ?? null, null);
	assert.ok(h.apiCalls.some((c) => c.endpoint === 'chat/messages/create-to-user' && c.body.toUserId === 'u3' && c.body.text?.includes('間違ってませんか')));

	// 5c. core: チャットのさん付け確認は「はい/いいえ」以外の発言で解除され、コマンドが通る
	await emitChat('c-name-1', 'u1', 'alice', 'ぼぶって呼んで');
	const chatNameCtx = h.repos.contexts.findByChatUser('u1');
	assert.ok(chatNameCtx);
	assert.equal(chatNameCtx.key, 'chat:u1');
	assert.ok(chatNameCtx.expiresAt != null && chatNameCtx.expiresAt > h.clock.nowMs());
	await emitChat('c-name-esc', 'u1', 'alice', 'version');
	assert.equal(h.repos.contexts.findByChatUser('u1'), undefined);
	assert.ok(
		h.apiCalls.some(
			(c) =>
				c.endpoint === 'chat/messages/create-to-user' &&
				c.body.toUserId === 'u1' &&
				c.body.text?.includes('v2.0.0-base'),
		),
	);

	// 5d. core: チャットのさん付け確認で「うん」->「さん」付き、「ううん」->敬称なし
	await emitChat('c-name-un1', 'u1', 'alice', 'ぽちって呼んで');
	assert.ok(h.repos.contexts.findByChatUser('u1'));
	await emitChat('c-name-un2', 'u1', 'alice', 'うん');
	assert.equal(h.repos.friends.getByUserId('u1')?.name, 'ぽちさん');
	await emitChat('c-name-uun1', 'u1', 'alice', 'たまって呼んで');
	assert.ok(h.repos.contexts.findByChatUser('u1'));
	await emitChat('c-name-uun2', 'u1', 'alice', 'ううん');
	assert.equal(h.repos.friends.getByUserId('u1')?.name, 'たま');

	// 5e. core: 「はい、大丈夫です」は肯定、「つけてほしくない」は否定、「占いお願い」等は確認解除
	await emitChat('c-name-ok1', 'u1', 'alice', 'ころって呼んで');
	await emitChat('c-name-ok2', 'u1', 'alice', 'はい、大丈夫です');
	assert.equal(h.repos.friends.getByUserId('u1')?.name, 'ころさん');
	await emitChat('c-name-no1', 'u1', 'alice', 'みけって呼んで');
	await emitChat('c-name-no2', 'u1', 'alice', 'つけてほしくない');
	assert.equal(h.repos.friends.getByUserId('u1')?.name, 'みけ');
	await emitChat('c-name-no3', 'u1', 'alice', 'とらって呼んで');
	await emitChat('c-name-no4', 'u1', 'alice', 'つけて欲しくない');
	assert.equal(h.repos.friends.getByUserId('u1')?.name, 'とら');
	await emitChat('c-name-ign1', 'u1', 'alice', 'くろって呼んで');
	await emitChat('c-name-ign2', 'u1', 'alice', '占いお願い');
	assert.equal(h.repos.contexts.findByChatUser('u1'), undefined);
	assert.equal(h.repos.friends.getByUserId('u1')?.name, 'とら');

	// 5f. core: チャットのさん付け確認は 10 分経過後に失効し「はい」で名前が変わらない
	await emitChat('c-name-ttl1', 'u1', 'alice', 'しろって呼んで');
	assert.ok(h.repos.contexts.findByChatUser('u1'));
	h.clock.advanceMs(10 * 60 * 1000 + 1);
	await emitChat('c-name-ttl2', 'u1', 'alice', 'はい');
	assert.equal(h.repos.contexts.findByChatUser('u1'), undefined);
	assert.equal(h.repos.friends.getByUserId('u1')?.name, 'とら');

	// 6. follow: users/show 再取得 -> 未フォローなので following/create + like リアクション
		await sendMention('m8', '@ai フォローして');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'following/create' && c.body.userId === 'u1'));
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 'm8' && c.body.reaction === 'like'));
	} finally {
		await h.runtime.stop();
	}
});

test('Step 2-1 passive modules: welcome (初投稿歓迎) & sleep-report (2時間睡眠報告) & server (CPU警告)', async () => {
	const now = Date.parse('2026-12-22T12:00:00+09:00');
	const h = createHarness({
		nowMs: now,
		lastWakingAt: now - 2 * 60 * 60 * 1000, // 2時間前
		serverMonitoring: true,
	});
	try {
		registerStep1Modules(h.runtime);
		h.runtime.start(STEP1_MANIFEST);
		await new Promise((r) => setTimeout(r, 15));

	// sleep-report が起動時に2時間睡眠報告を投稿
	assert.ok(
		h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text === 'んぅ、2時間くらい寝ちゃってたみたいです'),
	);

	// welcome: isFirstNote のローカル投稿に RN と congrats リアクション
	h.emitChannel('localTimeline', 'note', {
		id: 'first-note-1',
		isFirstNote: true,
		userId: 'newbie',
		user: { id: 'newbie', name: 'New', username: 'newbie', host: null },
		text: 'はじめまして',
		cw: null,
		visibility: 'public',
		replyId: null,
		renoteId: null,
		createdAt: '2026-12-22T03:00:00.000Z',
	});

	// server: 高負荷 CPU(0.95) で警告投稿
	h.emitChannel('serverStats', 'stats', { cpu_usage: 0.95 });

	await new Promise((r) => setTimeout(r, 120));

	assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.renoteId === 'first-note-1'));
	assert.ok(
		h.apiCalls.some((c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 'first-note-1' && c.body.reaction === 'congrats'),
	);
		assert.ok(
			h.apiCalls.some(
				(c) => c.endpoint === 'notes/create' && c.body.text === 'サーバーの負荷が高そうです。大丈夫でしょうか...？',
			),
		);
	} finally {
		await h.runtime.stop();
	}
});
