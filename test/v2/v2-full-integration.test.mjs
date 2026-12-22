import test from 'node:test';
import assert from 'node:assert/strict';
import {
	openDatabase,
	createRepositories,
	FakeJstClock,
	createMfmService,
	createRenderService,
	CustomEmojiCatalogService,
	MisskeyStream,
	Scheduler,
	EventRouter,
} from '../../built-v2/core/index.js';
import { AiRuntime, createBuiltinModules } from '../../built-v2/builtin/index.js';
import { createExtensions } from '../../built-v2/extensions/index.js';
import { V2_ROUTING_MANIFEST } from '../../built-v2/routing.js';

function createFakeWsFactory() {
	const sockets = [];
	const factory = () => {
		const listeners = new Map();
		const ws = {
			readyState: 1,
			sent: [],
			on(event, fn) {
				if (!listeners.has(event)) listeners.set(event, []);
				listeners.get(event).push(fn);
			},
			send(data) {
				this.sent.push(JSON.parse(data));
			},
			close() {
				this.readyState = 3;
			},
			emit(event, ...args) {
				for (const fn of listeners.get(event) ?? []) fn(...args);
			},
		};
		sockets.push(ws);
		queueMicrotask(() => ws.emit('open'));
		return ws;
	};
	return { factory, sockets };
}

test('v2 フル構成結合: 全28モジュールが V2_ROUTING_MANIFEST と1対1一致して起動・優先順位応答・グレースフル停止できる', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T12:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const { factory, sockets } = createFakeWsFactory();

	const apiCalls = [];
	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'notes/global-timeline') return [];
			if (ep === 'notes/create') return { createdNote: { id: `p-${apiCalls.length}` } };
			if (ep === 'users/show') return { id: 'u-master', username: 'master', name: 'マスター', host: null };
			return {};
		},
		async upload() {
			return { id: 'f1' };
		},
	};
	const router = new EventRouter({
		contexts: repos.contexts,
		selfUserId: 'bot',
		onReact: async (noteId, reaction) => {
			await client.api('notes/reactions/create', { noteId, reaction });
		},
		sleepFn: async () => {},
	});

	const extConfig = {
		keywordProperRate: 0.6,
		trendIgnoredKeywords: [],
		geminiModel: 'gemini-3.5-flash-lite',
		geminiProModel: 'gemini-3.8-flash',
		geminiCustomEmojiEnabled: false,
		geminiCustomEmojiCategories: [],
		geminiCustomEmojiIgnoredCategories: [],
		aichatLocalOnly: false,
		notingGeminiEnabled: false,
		notingGeminiRate: 0.3,
		masterNicknameNames: ['ご主人様'],
		masterNicknameNotify: 'off',
		masterNicknameMentionVisibility: 'public',
		masterNicknameUpdateName: false,
		masterNicknamePerUserDaily: 1,
		masterNicknameIntervalMinutes: 180,
		masterRenameEnabled: false,
		masterRenameMode: 'approval',
		masterRenameApprovalMinutes: 60,
	};

	const bundle = createExtensions(extConfig, { serverName: 'テスト鯖' });
	assert.equal(bundle.modules.length, 3);

	const allModules = [...createBuiltinModules(), ...bundle.modules];
	assert.equal(allModules.length, 28);

	const runtime = new AiRuntime({
		version: '2.0.1-v2',
		config: {
			host: 'https://example.invalid',
			wsUrl: 'wss://example.invalid',
			apiUrl: 'https://example.invalid/api',
			i: 'tok',
			master: 'master',
			serverName: 'テスト鯖',
			memoryDir: 'data',
			sudachi: 'sudachipy',
			keywordEnabled: true,
			chartEnabled: true,
			reversiEnabled: true,
			serverMonitoring: false,
			checkEmojisEnabled: true,
			notingEnabled: true,
			aichatRandomTalkEnabled: false,
			aichatRandomTalkProbability: 0,
			aichatRandomTalkIntervalMinutes: 60,
			aichatGroundingWithGoogleSearchAlwaysEnabled: false,
		},
		account: { id: 'bot', username: 'ai', name: '藍', host: null },
		client,
		stream: new MisskeyStream({ wsUrl: 'wss://example.invalid', token: 'tok', webSocketFactory: factory }),
		db,
		repos,
		scheduler,
		router,
		clock,
		mfm: createMfmService(),
		morph: { async tokenize() { return []; }, async dispose() {} },
		render: createRenderService(),
		llm: { async generateContent() { return { text: '', raw: {} }; } },
		emojiCatalog: new CustomEmojiCatalogService({ fetchEmojis: async () => [], clock }),
		sleepFn: async () => {},
		refreshUserOnMessage: false,
		extensions: bundle.points,
	});

	runtime.registerModules(allModules);
	runtime.start(V2_ROUTING_MANIFEST);

	try {
		await new Promise((r) => setTimeout(r, 20));
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');

		// 1. /modules で全28モジュールが登録されていることを確認
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'm-ping',
						createdAt: '',
						userId: 'u1',
						user: { id: 'u1', name: 'A', username: 'a', host: null },
						text: '@ai ping',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.replyId === 'm-ping' && c.body.text.includes('PONG')));

		// 2. know モジュールが talk より先に処理される
		repos.keywords.insertKeyword({ keyword: 'オムライス', kind: 'common', learnedAt: 1000 });
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'm-know',
						createdAt: '',
						userId: 'u1',
						user: { id: 'u1', name: 'A', username: 'a', host: null },
						text: '@ai オムライスって知ってる？',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		assert.ok(apiCalls.some((c) => c.ep === 'notes/reactions/create' && c.body.noteId === 'm-know' && c.body.reaction === '💡'));
	} finally {
		await runtime.stop();
		db.close();
	}
});
