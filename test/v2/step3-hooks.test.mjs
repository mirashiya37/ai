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
	Scheduler,
} from '../../built-v2/core/index.js';
import { AiRuntime, startKazutoriGame } from '../../built-v2/builtin/index.js';
import { createTalkModule } from '../../built-v2/builtin/modules/talk/index.js';
import { createKeywordModule } from '../../built-v2/builtin/modules/keyword/index.js';
import { createAiChatModule } from '../../built-v2/builtin/modules/aichat/index.js';
import { createPollModule } from '../../built-v2/builtin/modules/poll/index.js';
import { createKazutoriModule } from '../../built-v2/builtin/modules/kazutori/index.js';

test('KeywordsRepository: listKeywordsLearnedAfter / deleteKeywordsOlderThan(refreshed_at考慮) / deleteAdjectivesOlderThan', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { keywords } = createRepositories(db);
		// cutoff = 1000
		keywords.insertKeyword({ keyword: '古い語', learnedAt: 500 });
		keywords.insertKeyword({ keyword: '更新済み古い語', learnedAt: 500, refreshedAt: 1500 });
		keywords.insertKeyword({ keyword: '境界ちょうど', learnedAt: 1000 });
		keywords.insertKeyword({ keyword: '新しい語', learnedAt: 2000 });

		keywords.insertAdjective({ keyword: '古い形容詞', learnedAt: 999 });
		keywords.insertAdjective({ keyword: '境界形容詞', learnedAt: 1000 });

		// >= 1000
		assert.deepEqual(
			keywords.listKeywordsLearnedAfter(1000).map((k) => k.keyword),
			['境界ちょうど', '新しい語'],
		);

		// < 1000 (refreshed_at=1500 は残る)
		const deletedKw = keywords.deleteKeywordsOlderThan(1000);
		assert.deepEqual(deletedKw.map((k) => k.keyword), ['古い語']);
		assert.deepEqual(
			keywords.listAllKeywords().map((k) => k.keyword),
			['更新済み古い語', '境界ちょうど', '新しい語'],
		);

		const deletedAdj = keywords.deleteAdjectivesOlderThan(1000);
		assert.deepEqual(deletedAdj.map((a) => a.keyword), ['古い形容詞']);
		assert.deepEqual(
			keywords.listAllAdjectives().map((a) => a.keyword),
			['境界形容詞'],
		);
	} finally {
		db.close();
	}
});

test('Step 3-0 拡張フック: talkContextHook / runLearn / prepareQuestion / poll.onTimeout / kazutori.onCrawlTick & startKazutoriGame', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-12-22T12:00:00+09:00'));
	const apiCalls = [];
	const llmQuestions = [];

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
			if (ep === 'notes/conversation') return new Response(JSON.stringify([]), { status: 200 });
			if (ep === 'notes/show') return new Response(JSON.stringify({ id: body.noteId, files: [] }), { status: 200 });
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
	const llm = new LlmService({
		fetchFn: async (_url, init) => {
			const parsed = JSON.parse(String(init.body));
			llmQuestions.push(parsed.contents[0].parts[0].text);
			return new Response(
				JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }),
				{ status: 200 },
			);
		},
	});

	let talkCtxCalled = false;
	let runLearnCalled = 0;
	let pollTimeoutHandled = false;
	let kazutoriCrawlTicks = 0;
	let capturedCtx = null;

	const runtime = new AiRuntime({
		account: { id: 'bot', name: '藍', username: 'ai', host: null },
		version: '2.0.1-v2',
		config: {
			host: 'https://example.test',
			wsUrl: 'wss://example.test',
			apiUrl: 'https://example.test/api',
			i: 't',
			master: 'masteruser',
			serverName: 'テスト鯖',
			memoryDir: 'data',
			sudachi: 'sudachipy',
			notingEnabled: false,
			chartEnabled: false,
			keywordEnabled: true,
			reversiEnabled: false,
			serverMonitoring: false,
			checkEmojisEnabled: false,
			geminiProApiKey: 'test-key',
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
		llm,
		emojiCatalog: new CustomEmojiCatalogService({ fetchEmojis: async () => [], clock }),
		extensions: {
			talkContextHook: async () => {
				talkCtxCalled = true;
				return true;
			},
			keywordPolicy: {
				minIntervalMs: 15,
				maxIntervalMs: 15,
				runLearn: async () => {
					runLearnCalled++;
				},
			},
			aichatPolicy: {
				prepareQuestion: (q) => `${q} [絵文字補足]`,
			},
			pollPolicy: {
				onTimeout: async (data) => {
					if (data && data.kind === 'remind5m') {
						pollTimeoutHandled = true;
						return true;
					}
					return false;
				},
			},
			kazutoriPolicy: {
				limitMinutes: 15,
				onCrawlTick: async () => {
					kazutoriCrawlTicks++;
				},
			},
			registerExtraJobs: (ctx) => {
				capturedCtx = ctx;
			},
		},
		sleepFn: async () => {},
		refreshUserOnMessage: false,
	});

	try {
		runtime.registerModules([
			createKeywordModule(),
			createAiChatModule(),
			createTalkModule(),
			createKazutoriModule({ crawlIntervalMs: 15 }),
			createPollModule({ intervalMs: 60_000 }),
		]);
		runtime.start({
			stages: {
				SYSTEM_MASTER: ['keyword'],
				PRE_TALK_FEATURE: ['aichat'],
				NATURAL_TALK: ['talk'],
				POST_TALK_FEATURE: ['kazutori', 'poll'],
			},
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 35));

		// 1. KeywordPolicy.runLearn が呼ばれている
		assert.ok(runLearnCalled >= 1);

		// 2. talkContextHook がコンテキスト返信で呼ばれる
		repos.contexts.upsert({
			id: 'talk-ctx-1',
			isChat: false,
			noteId: 'talk-parent',
			userId: null,
			module: 'talk',
			key: 'adana-u1',
			data: {},
			expiresAt: null,
			createdAt: clock.nowMs(),
		});
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'm-talk',
						createdAt: '',
						userId: 'u1',
						user: { id: 'u1', name: 'A', username: 'a', host: null },
						text: '@ai はい',
						cw: null,
						visibility: 'public',
						replyId: 'talk-parent',
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(talkCtxCalled, true);

		// 3. AiChatPolicy.prepareQuestion が質問を加工して LLM へ渡す
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'm-ai',
						createdAt: '',
						userId: 'u1',
						user: { id: 'u1', name: 'A', username: 'a', host: null },
						text: '@ai aichat テスト',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(llmQuestions[0], 'テスト [絵文字補足]');

		// 4. PollPolicy.onTimeout が true を返すと結果発表をスキップ
		scheduler.schedulePersistentTimer('poll', 100, { kind: 'remind5m', noteId: 'p1' });
		clock.advanceMs(200);
		await scheduler.tickTimers();
		assert.equal(pollTimeoutHandled, true);
		assert.equal(apiCalls.some((c) => c.ep === 'notes/show' && c.body.noteId === 'p1'), false);

		// 5. startKazutoriGame: 同時呼出 in_progress 排他・開始・already_started・onCrawlTick・15分終了後 cooldown
		const origPost = capturedCtx.post;
		let releasePost;
		const postGate = new Promise((resolve) => {
			releasePost = resolve;
		});
		let postCount = 0;
		capturedCtx.post = async (params) => {
			postCount += 1;
			if (postCount === 1) await postGate;
			return origPost(params);
		};
		const p1 = startKazutoriGame(capturedCtx, { limitMinutes: 15 });
		const rConcurrent = await startKazutoriGame(capturedCtx, { limitMinutes: 15 });
		assert.equal(rConcurrent.started, false);
		assert.equal(rConcurrent.reason, 'in_progress');
		releasePost();
		const r1 = await p1;
		capturedCtx.post = origPost;
		assert.equal(r1.started, true);
		const rDup = await startKazutoriGame(capturedCtx);
		assert.equal(rDup.started, false);
		assert.equal(rDup.reason, 'already_started');

		await new Promise((r) => setTimeout(r, 30));
		assert.ok(kazutoriCrawlTicks >= 1);

		// 15分経過で終了 -> 1時間以内は cooldown
		clock.advanceMs(15 * 60 * 1000 + 500);
		await new Promise((r) => setTimeout(r, 30));
		const ticksAfterEnd = kazutoriCrawlTicks;
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(kazutoriCrawlTicks, ticksAfterEnd);

		const rCool = await startKazutoriGame(capturedCtx);
		assert.equal(rCool.started, false);
		assert.equal(rCool.reason, 'cooldown');
	} finally {
		await runtime.stop();
	}
});
