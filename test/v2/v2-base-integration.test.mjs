import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
	createMfmService,
	createRenderService,
	createRepositories,
	CustomEmojiCatalogService,
	EventRouter,
	FakeJstClock,
	LlmService,
	MisskeyClient,
	MisskeyStream,
	openDatabase,
	ROUTING_STAGE_ORDER,
	Scheduler,
} from '../../built-v2/core/index.js';
import { AiRuntime, createBuiltinModules } from '../../built-v2/builtin/index.js';
import { V2_BASE_ROUTING_MANIFEST } from '../../built-v2/routing.js';

test('v2-base 結合: 標準25モジュールすべてが V2_BASE_ROUTING_MANIFEST と 1対1 一致して起動・応答・グレースフル停止できる', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-12-22T12:00:00+09:00'));
	const apiCalls = [];
	const client = new MisskeyClient({
		apiUrl: 'https://example.test/api',
		token: 't',
		fetchFn: async (url, init) => {
			const ep = String(url).replace('https://example.test/api/', '');
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			apiCalls.push({ ep, body });
			if (ep === 'notes/create') {
				return new Response(JSON.stringify({ createdNote: { id: `n-${apiCalls.length}` } }), { status: 200 });
			}
			if (ep === 'emojis') {
				return new Response(JSON.stringify({ emojis: [{ name: 'test_emoji', category: null, aliases: [] }] }), {
					status: 200,
				});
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

	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} });
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000, timerPollMs: 60_000 });

	const emojiCatalog = new CustomEmojiCatalogService({
		fetchEmojis: async () => {
			const res = await client.api('emojis', {});
			return Array.isArray(res?.emojis) ? res.emojis : [];
		},
		clock,
	});

	const runtime = new AiRuntime({
		account: { id: 'bot', name: '藍', username: 'ai', host: null },
		version: '2.0.1-v2-base',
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
			keywordEnabled: true,
			reversiEnabled: true,
			serverMonitoring: true,
			checkEmojisEnabled: true,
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
		morph: { tokenize: async () => [] },
		render: createRenderService(),
		llm: new LlmService(),
		emojiCatalog,
		sleepFn: async () => {},
		refreshUserOnMessage: false,
	});

	const modules = createBuiltinModules();
	assert.equal(modules.length, 25);

	runtime.registerModules(modules);
	runtime.start(V2_BASE_ROUTING_MANIFEST);
	await new Promise((r) => setTimeout(r, 20));

	const ws = sockets[0];
	const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');
	assert.ok(mainConn);

	// 絵文字カタログも本番と同じ組み立てで取得できることを確認
	const catalog = await emojiCatalog.getCatalog();
	assert.ok(catalog && catalog.all.length === 1);

	// modules コマンドで V2_BASE_ROUTING_MANIFEST の全 25 モジュールが漏れなく返ることを確認
	ws.emit(
		'message',
		JSON.stringify({
			type: 'channel',
			body: {
				id: mainConn.body.id,
				type: 'mention',
				body: {
					id: 'm-mods',
					createdAt: '2026-12-22T03:00:00.000Z',
					userId: 'u1',
					user: { id: 'u1', name: 'Alice', username: 'alice', host: null },
					text: '@ai modules',
					cw: null,
					visibility: 'public',
					replyId: null,
					renoteId: null,
				},
			},
		}),
	);
	await new Promise((r) => setTimeout(r, 30));

	const modReply = apiCalls.find((c) => c.ep === 'notes/create' && c.body.replyId === 'm-mods');
	assert.ok(modReply);
	const expectedNames = [
		...ROUTING_STAGE_ORDER.flatMap((stage) => V2_BASE_ROUTING_MANIFEST.stages[stage]),
		...V2_BASE_ROUTING_MANIFEST.passiveOnly,
	];
	assert.equal(expectedNames.length, 25);
	const returnedNames = modReply.body.text
		.replace(/^```\n?/, '')
		.replace(/\n?```$/, '')
		.split('\n')
		.filter(Boolean);
	assert.deepEqual(returnedNames, expectedNames);

	// グレースフル停止: WS クローズ・DB クローズ・二重 stop() 冪等性を検証
	await Promise.all([runtime.stop(), runtime.stop()]);
	assert.equal(ws.readyState, 3);
	assert.throws(() => {
		repos.kv.get('meta', 'root');
	});
});
