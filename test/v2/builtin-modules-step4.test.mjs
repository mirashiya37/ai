import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as mfm from 'mfm-js';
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
} from '../../built/core/index.js';
import { AiRuntime } from '../../built/builtin/runtime/index.js';
import { genMaze as genMazeV2 } from '../../built/builtin/modules/maze/gen-maze.js';
import { renderMazeWithMeta, renderMazeWithMetaAsync } from '../../built/builtin/modules/maze/render-maze.js';
import { createMazeModule } from '../../built/builtin/modules/maze/index.js';
import { renderChart, renderChartAsync } from '../../built/builtin/modules/chart/render-chart.js';
import { createChartModule } from '../../built/builtin/modules/chart/index.js';
import { createKeywordModule } from '../../built/builtin/modules/keyword/index.js';
import { createCheckCustomEmojisModule } from '../../built/builtin/modules/check-custom-emojis/index.js';
import { createEmojiReactModule } from '../../built/builtin/modules/emoji-react/index.js';
import {
	createAiChatModule,
	finalizeAiChatPost,
	normalizeGeminiModelName,
	sanitizeAiChatOutput,
	truncateAiChatContent,
} from '../../built/builtin/modules/aichat/index.js';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createHarness(options = {}) {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(options.nowMs ?? Date.parse('2026-12-22T22:00:00+09:00'));

	const apiCalls = [];
	const uploads = [];
	let noteSeq = 1;
	const client = new MisskeyClient({
		apiUrl: 'https://example.test/api',
		token: 't',
		fetchFn: async (url, init) => {
			const endpoint = String(url).replace('https://example.test/api/', '');
			if (endpoint === 'drive/files/create') {
				uploads.push({ endpoint });
				return new Response(JSON.stringify({ id: `file-${uploads.length}`, name: 'img.png', type: 'image/png', url: 'https://example.test/f.png' }), { status: 200 });
			}
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			apiCalls.push({ endpoint, body });

			if (options.onApi) {
				const custom = options.onApi(endpoint, body);
				if (custom !== undefined) return custom;
			}
			if (endpoint === 'notes/create') {
				return new Response(
					JSON.stringify({ createdNote: { id: `bot-note-${noteSeq++}`, text: body.text ?? null } }),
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
		onReact: async (noteId, reaction) => {
			await client.api('notes/reactions/create', { noteId, reaction });
		},
		sleepFn: async () => {},
	});
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, timerPollMs: 60_000, dailyPollMs: 60_000 });
	const logs = [];

	const runtime = new AiRuntime({
		account: { id: 'bot', name: '藍', username: 'ai', host: null },
		version: '2.0.0-base',
		config: {
			host: options.host ?? 'https://example.test',
			wsUrl: 'wss://example.test',
			apiUrl: 'https://example.test/api',
			i: 't',
			master: 'masteruser',
			serverName: 'テスト鯖',
			memoryDir: 'data',
			sudachi: 'sudachipy',
			notingEnabled: true,
			chartEnabled: options.chartEnabled ?? true,
			keywordEnabled: options.keywordEnabled ?? true,
			reversiEnabled: false,
			serverMonitoring: false,
			checkEmojisEnabled: options.checkEmojisEnabled ?? true,
			geminiProApiKey: options.geminiProApiKey,
			prompt: 'あなたは藍です。',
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
		morph: options.morph ?? { tokenize: async () => [] },
		render: options.render ?? createRenderService(),
		llm: options.llm ?? new LlmService(),
		emojiCatalog: new CustomEmojiCatalogService({ client, clock }),
		extensions: options.extensions,
		logger: (m) => logs.push(m),
		sleepFn: async () => {},
		refreshUserOnMessage: false,
	});

	const emitChannel = (channelName, type, body) => {
		const ws = sockets[0];
		const conn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === channelName);
		assert.ok(conn, `channel ${channelName} should be connected`);
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: conn.body.id, type, body } }));
	};

	const sendMention = async (id, text, extra = {}) => {
		emitChannel('main', 'mention', {
			id,
			createdAt: '2026-12-22T13:00:00.000Z',
			userId: extra.userId ?? 'u1',
			user: extra.user ?? { id: 'u1', name: 'Alice', username: 'alice', host: null },
			text,
			cw: null,
			visibility: 'public',
			replyId: extra.replyId ?? null,
			renoteId: null,
		});
		await new Promise((r) => setTimeout(r, 25));
	};

	return { runtime, repos, clock, scheduler, apiCalls, uploads, logs, emitChannel, sendMention };
}

test('maze 回帰: genMaze が v1 互換ゴールデンハッシュと同一 seed で完全一致 & Skia renderMaze が PNG を生成', async () => {
	const expectedHashes = {
		'2026-11-22:default': '6e77006604d6e1a1',
		'2026-11-22:veryEasy': '6be647c0c916d4a4',
		'2026-11-22:easy': 'e530100197c7a23c',
		'2026-0-1:default': 'b190a80950ea376c',
		'2026-0-1:veryEasy': '83c1d6bfef8d87dd',
		'2026-0-1:easy': '8e8a859835778efe',
		'seed-alpha:default': 'ad068bb3f451066f',
		'seed-alpha:veryEasy': '72e0ebaec59504ed',
		'seed-alpha:easy': 'd52a6397fc3df03d',
	};
	for (const seed of ['2026-11-22', '2026-0-1', 'seed-alpha']) {
		for (const mode of [undefined, 'veryEasy', 'easy']) {
			const maze = genMazeV2(seed, mode);
			const digest = crypto.createHash('sha256').update(JSON.stringify(maze)).digest('hex').slice(0, 16);
			assert.equal(digest, expectedHashes[`${seed}:${mode ?? 'default'}`]);
		}
	}

	const render = createRenderService();
	const maze = genMazeV2('2026-11-22', 'veryEasy');
	const out1 = renderMazeWithMeta('2026-11-22', maze, render, { imageSize: 512, margin: 32 });
	const out2 = renderMazeWithMeta('2026-11-22', maze, render, { imageSize: 512, margin: 32 });
	const outAsync = await renderMazeWithMetaAsync('2026-11-22', maze, render, { imageSize: 512, margin: 32 });
	assert.deepEqual(out1.buffer.subarray(0, 8), PNG_SIG);
	assert.deepEqual(out1.meta, out2.meta);
	assert.deepEqual(outAsync.meta, out1.meta);
	assert.deepEqual(outAsync.buffer.subarray(0, 8), PNG_SIG);
});

test('chart Skia 描画 + maze/chart 定時投稿とメンション応答', async () => {
	const render = createRenderService();
	const chartSpec = {
		title: '@aliceさんの投稿数',
		datasets: [
			{ data: [1, 3, 5, 2, 4] },
			{ data: [0, 1, 2, 1, 0] },
		],
	};
	const png = renderChart(chartSpec, render);
	const pngAsync = await renderChartAsync(chartSpec, render);
	assert.deepEqual(png.subarray(0, 8), PNG_SIG);
	assert.deepEqual(pngAsync.subarray(0, 8), PNG_SIG);

	const h = createHarness({
		nowMs: Date.parse('2026-12-22T22:00:00+09:00'),
		extensions: {
			scheduleOverrides: { 'chart.daily-notes': 22 },
		},
		onApi: (ep) => {
			if (ep === 'charts/notes') {
				return new Response(
					JSON.stringify({ local: { diffs: { normal: [1, 2, 3], reply: [0, 1, 0], renote: [1, 1, 2] } } }),
					{ status: 200 },
				);
			}
			return undefined;
		},
	});
	try {
		h.runtime.registerModules([
			createMazeModule({ replyDelayMs: 10, renderOptions: { imageSize: 256, margin: 16 } }),
			createChartModule({ rng: () => 0.5 }),
		]);
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['maze', 'chart'] },
			passiveOnly: [],
		});
		const waitForUploads = async (expectedCount) => {
			const deadline = Date.now() + 2000;
			while (h.uploads.length < expectedCount && Date.now() < deadline) {
				await new Promise((r) => setTimeout(r, 15));
			}
		};

		// 22時台なので maze(既定22時) + chart(override 22時) の2枚がアップロード・投稿される
		await waitForUploads(2);
		assert.equal(h.uploads.length, 2);
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text?.includes('#AiMaze')));
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text?.includes('インスタンスの投稿数')));

		// メンションで迷路・チャート
		await h.sendMention('mz1', '@ai 接待迷路');
		await h.sendMention('ch1', '@ai チャート');
		await waitForUploads(4);
		assert.equal(h.uploads.length, 4);
	} finally {
		await h.runtime.stop();
	}
});

test('keyword: 固有名詞学習・MFM無害化・形態素解析エラー時の安全ログ停止', async () => {
	let shouldFailMorph = false;
	const h = createHarness({
		keywordEnabled: true,
		morph: {
			tokenize: async () => {
				if (shouldFailMorph) throw new Error('sudachipy not found');
				return [[['@evil東京', '名詞', '固有名詞', '地域', '*', '*', '*', '*', 'トウキョウ']]];
			},
		},
		onApi: (ep) => {
			if (ep === 'notes/local-timeline') {
				return new Response(
					JSON.stringify([
						{ id: 'tl-1', userId: 'u2', text: '@evil東京に行った', cw: null, visibility: 'public', replyId: null, renoteId: null, createdAt: '', user: { id: 'u2', username: 'bob', name: 'Bob', host: null } },
					]),
					{ status: 200 },
				);
			}
			return undefined;
		},
		extensions: {
			keywordPolicy: { minIntervalMs: 15, maxIntervalMs: 15 },
		},
	});
	try {
		h.runtime.registerModule(createKeywordModule({ rng: () => 0 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: ['keyword'], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 40));

		// 学習されて MFM 無害化(@ -> ＠)されて投稿される
		const learned = h.repos.keywords.listAllKeywords();
		assert.equal(learned.length, 1);
		assert.equal(learned[0].keyword, '@evil東京');
		const postCall = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.text?.includes('覚えました'));
		assert.ok(postCall);
		assert.ok(!postCall.body.text.includes('@evil'));

		// 形態素解析エラーでもクラッシュせずログ出力
		shouldFailMorph = true;
		await new Promise((r) => setTimeout(r, 35));
		assert.ok(h.logs.some((l) => l.includes('Morphological analysis failed')));
	} finally {
		await h.runtime.stop();
	}
});

test('check-custom-emojis & emoji-react: 初回reverse順序・sinceIdページング・エラー返信・HTLリアクション', async () => {
	let emojiMode = 'initial';
	const h = createHarness({
		nowMs: Date.parse('2026-12-22T12:00:00+09:00'),
		checkEmojisEnabled: true,
		onApi: (ep, body) => {
			if (ep === 'admin/emoji/list') {
				if (emojiMode === 'error') {
					return new Response(JSON.stringify({ error: { code: 'PERMISSION_DENIED' } }), { status: 403 });
				}
				if (emojiMode === 'initial') {
					// sinceId 無しは新しい順で返る: e2(新), e1(古)
					assert.equal(body.sinceId, undefined);
					assert.equal(body.limit, 5);
					return new Response(JSON.stringify([{ id: 'e2', name: 'inu' }, { id: 'e1', name: 'neko' }]), { status: 200 });
				}
				if (emojiMode === 'empty') {
					return new Response(JSON.stringify([]), { status: 200 });
				}
				if (emojiMode === 'paged') {
					assert.equal(body.sinceId, 'e2');
					const batch = Array.from({ length: 25 }, (_, i) => ({ id: `p${i + 1}`, name: `em${i + 1}` }));
					return new Response(JSON.stringify(batch), { status: 200 });
				}
			}
			return undefined;
		},
	});
	try {
		h.runtime.registerModules([
			createCheckCustomEmojisModule({ sleepFn: async () => {} }),
			createEmojiReactModule({ reactDelayMs: 5 }),
		]);
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['check-custom-emojis'] },
			passiveOnly: ['emoji-react'],
		});
		await new Promise((r) => setTimeout(r, 15));

		// 初回: 新しい順 [e2, e1] を reverse して [e1, e2] 順で返信し、最新 ID 'e2' を lastEmoji に保存する
		await h.sendMention('ce1', '@ai カスタム絵文字チェック');
		const firstReply = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ce1');
		assert.ok(firstReply);
		assert.ok(firstReply.body.text.indexOf(':neko:') < firstReply.body.text.indexOf(':inu:'));
		assert.equal(h.repos.kv.get('lastEmoji', 'root').id, 'e2');

		// 0件時は依頼者に返信
		emojiMode = 'empty';
		await h.sendMention('ce2', '@ai カスタム絵文字チェック');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ce2' && c.body.text?.includes('追加されて')));

		// sinceId 続き取得 + 25件の20件分割投稿で公開範囲(followers->specified)と返信チェーンを引き継ぐ
		emojiMode = 'paged';
		const beforePagedIdx = h.apiCalls.length;
		h.emitChannel('main', 'mention', {
			id: 'ce-paged',
			createdAt: '2026-12-22T13:00:00.000Z',
			userId: 'u1',
			user: { id: 'u1', name: 'Alice', username: 'alice', host: null },
			text: '@ai カスタム絵文字チェック',
			cw: null,
			visibility: 'followers',
			replyId: null,
			renoteId: null,
		});
		await new Promise((r) => setTimeout(r, 40));
		const pagedPosts = h.apiCalls.slice(beforePagedIdx).filter((c) => c.endpoint === 'notes/create');
		assert.equal(pagedPosts.length, 2);
		assert.equal(pagedPosts[0].body.visibility, 'specified');
		assert.equal(pagedPosts[1].body.visibility, 'specified');
		assert.deepEqual(pagedPosts[1].body.visibleUserIds, ['u1']);
		assert.ok(pagedPosts[1].body.replyId && pagedPosts[1].body.replyId !== 'ce-paged');
		assert.ok(pagedPosts[0].body.text.includes('(1/2)'));
		assert.ok(pagedPosts[1].body.text.includes('(2/2)'));
		assert.equal(h.repos.kv.get('lastEmoji', 'root').id, 'p25');

		// エラー時も依頼者に返信
		emojiMode = 'error';
		await h.sendMention('ce3', '@ai カスタム絵文字チェック');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ce3' && c.body.text?.includes('read:admin:emoji')));

		// emoji-react: ✊ -> 🖐 (即座) / 複数種類はキャンセル / ぴざ -> 🍕
		h.emitChannel('homeTimeline', 'note', { id: 'htl-1', text: '✊', reply: null, userId: 'u2', user: { id: 'u2', username: 'b', name: 'B', host: null }, cw: null, visibility: 'public', replyId: null, renoteId: null, createdAt: '' });
		h.emitChannel('homeTimeline', 'note', { id: 'htl-2', text: ':a: :b:', reply: null, userId: 'u2', user: { id: 'u2', username: 'b', name: 'B', host: null }, cw: null, visibility: 'public', replyId: null, renoteId: null, createdAt: '' });
		h.emitChannel('homeTimeline', 'note', { id: 'htl-3', text: 'ぴざ食べたい', reply: null, userId: 'u2', user: { id: 'u2', username: 'b', name: 'B', host: null }, cw: null, visibility: 'public', replyId: null, renoteId: null, createdAt: '' });
		await new Promise((r) => setTimeout(r, 30));

		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 'htl-1' && c.body.reaction === '🖐'));
		assert.equal(h.apiCalls.some((c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 'htl-2'), false);
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 'htl-3' && c.body.reaction === '🍕'));
	} finally {
		await h.runtime.stop();
	}
});

test('aichat: Gemini応答・履歴引き継ぎ＆旧URLモデル名正規化・タイムアウト後の同スレッド再開', async () => {
	const llmRequests = [];
	const llmUrls = [];
	const llm = new LlmService({
		fetchFn: async (url, init) => {
			llmUrls.push(String(url));
			const body = JSON.parse(String(init.body));
			llmRequests.push(body);
			const replyText = `応答#${llmRequests.length}`;
			return new Response(
				JSON.stringify({ candidates: [{ content: { parts: [{ text: replyText }] }, finishReason: 'STOP' }] }),
				{ status: 200 },
			);
		},
	});

	const h = createHarness({
		geminiProApiKey: 'test-key-secret',
		llm,
		onApi: (ep, body) => {
			if (ep === 'notes/conversation') {
				if (body.noteId === 'ac2') return new Response(JSON.stringify([{ id: 'bot-note-1' }]), { status: 200 });
				if (body.noteId === 'ac3') return new Response(JSON.stringify([{ id: 'bot-note-2' }]), { status: 200 });
				if (body.noteId === 'ac-legacy') return new Response(JSON.stringify([{ id: 'legacy-bot-note' }]), { status: 200 });
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (ep === 'notes/show') {
				return new Response(JSON.stringify({ id: body.noteId, files: [] }), { status: 200 });
			}
			return undefined;
		},
	});
	try {
		h.runtime.registerModule(createAiChatModule({ threadTimeoutMs: 10_000 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['aichat'], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		// 1往復目
		await h.sendMention('ac1', '@ai aichat こんにちは');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text?.includes('応答#1')));
		assert.ok(h.repos.aichat.getByPostId('bot-note-1'));

		// 2往復目(contextHook で旧レコード削除＆新レコード作成)
		await h.sendMention('ac2', '@ai 続きの話', { replyId: 'bot-note-1' });
		assert.equal(llmRequests.length, 2);
		assert.equal(llmRequests[1].contents.length, 3);
		assert.equal(h.repos.aichat.getByPostId('bot-note-1'), undefined);
		assert.ok(h.repos.aichat.getByPostId('bot-note-2'));

		// タイムアウトでコンテキストと履歴レコードの両方が削除される
		h.clock.advanceMs(15_000);
		await h.scheduler.tickTimers();
		assert.equal(h.repos.contexts.listAll().length, 0);
		assert.equal(h.repos.aichat.getByPostId('bot-note-2'), undefined);

		// タイムアウト後に同じスレッドで改めて aichat メンションすると再応答できる
		await h.sendMention('ac3', '@ai aichat もう一回', { replyId: 'bot-note-2' });
		assert.equal(llmRequests.length, 3);
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ac3' && c.body.text?.includes('応答#3')));

		// 旧 URL 形式の api を持つ移行レコードを引き継いでもモデル名が正規化される
		h.repos.aichat.upsert({
			postId: 'legacy-bot-note',
			userId: 'u1',
			type: 'gemini',
			fromMention: true,
			api: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
			grounding: false,
			history: [{ role: 'user', content: '旧質問' }, { role: 'model', content: '旧応答' }],
			createdAt: h.clock.nowMs(),
		});
		h.repos.contexts.upsert({
			id: 'ctx-legacy',
			isChat: false,
			noteId: 'legacy-bot-note',
			userId: null,
			module: 'aichat',
			key: 'legacy-bot-note',
			data: undefined,
			expiresAt: null,
			createdAt: h.clock.nowMs(),
		});
		await h.sendMention('ac-legacy', '@ai 移行後の続き', { replyId: 'legacy-bot-note' });
		assert.equal(llmUrls[3], 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
	} finally {
		await h.runtime.stop();
	}
});

test('aichat: normalizeGeminiModelName 単体テスト & checkAccess 拒否時に二重返信しない', async () => {
	assert.equal(
		normalizeGeminiModelName('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'),
		'gemini-2.5-flash',
	);
	assert.equal(normalizeGeminiModelName('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
	assert.equal(normalizeGeminiModelName('https://example.test/invalid'), undefined);
	assert.equal(normalizeGeminiModelName(null), undefined);

	let fallbackCalled = false;
	const h = createHarness({
		geminiProApiKey: 'test-key-secret',
		extensions: {
			aichatPolicy: {
				checkAccess: () => ({ allowed: false, reply: 'ローカル限定です' }),
			},
		},
	});
	try {
		h.runtime.registerModules([
			createAiChatModule(),
			{
				name: 'fallback-after-aichat',
				install: () => ({
					mentionHook: async () => {
						fallbackCalled = true;
						return true;
					},
				}),
			},
		]);
		h.runtime.start({
			stages: {
				SYSTEM_MASTER: [],
				PRE_TALK_FEATURE: ['aichat'],
				NATURAL_TALK: ['fallback-after-aichat'],
				POST_TALK_FEATURE: [],
			},
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		await h.sendMention('ac-deny', '@ai aichat こんにちは');
		assert.equal(fallbackCalled, false, 'checkAccess with reply must stop fallback to prevent double reply');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text === 'ローカル限定です'));
	} finally {
		await h.runtime.stop();
	}
});

test('aichat v1 互換回帰: contextHook 拒否時の履歴保持 & Grounding 空本文/絵文字除去分離', async () => {
	let denyAccess = false;
	const llm = new LlmService({
		fetchFn: async () =>
			new Response(
				JSON.stringify({
					candidates: [
						{
							content: { parts: [{ text: ':unknown_emoji:' }] },
							finishReason: 'STOP',
							groundingMetadata: {
								groundingChunks: [{ web: { uri: 'https://example.test/doc', title: '資料 :keep_me:' } }],
								webSearchQueries: ['テスト'],
							},
						},
					],
				}),
				{ status: 200 },
			),
	});
	const h = createHarness({
		geminiProApiKey: 'test-key-secret',
		llm,
		extensions: {
			aichatPolicy: {
				checkAccess: () =>
					denyAccess ? { allowed: false, reply: 'ローカル限定です' } : { allowed: true },
				postProcessReply: (text) => text.replace(/:unknown_emoji:/g, ''),
			},
		},
		onApi: (ep, body) => {
			if (ep === 'notes/conversation') {
				if (body.noteId === 'ac-remote') {
					return new Response(JSON.stringify([{ id: 'bot-keep' }]), { status: 200 });
				}
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (ep === 'notes/show') {
				return new Response(JSON.stringify({ id: body.noteId, files: [] }), { status: 200 });
			}
			return undefined;
		},
	});
	try {
		h.runtime.registerModule(createAiChatModule());
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['aichat'], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		// 1. contextHook で拒否された場合、購読と履歴が保持される
		h.repos.aichat.upsert({
			postId: 'bot-keep',
			userId: 'u1',
			type: 'gemini',
			fromMention: true,
			api: 'gemini-2.5-flash',
			grounding: false,
			history: [{ role: 'user', content: '前の話' }],
			createdAt: h.clock.nowMs(),
		});
		h.repos.contexts.upsert({
			id: 'ctx-keep',
			isChat: false,
			noteId: 'bot-keep',
			userId: null,
			module: 'aichat',
			key: 'bot-keep',
			data: undefined,
			expiresAt: null,
			createdAt: h.clock.nowMs(),
		});
		denyAccess = true;
		await h.sendMention('ac-remote', '@ai 割り込み', { replyId: 'bot-keep' });
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text === 'ローカル限定です'));
		assert.ok(h.repos.aichat.getByPostId('bot-keep'), 'history must be preserved when rejected');
		assert.ok(h.repos.contexts.findByNoteId('bot-keep'), 'context must be preserved when rejected');

		// 2. 本文が postProcessReply 後に空なら Grounding リンクだけで投稿せずエラー返信する
		denyAccess = false;
		await h.sendMention('ac-empty-grounding', '@ai aichat ggg 調べて');
		assert.ok(
			h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ac-empty-grounding' && !c.body.text.includes('参考(1)')),
			'grounding suffix must not be appended to empty processed body',
		);

		// 3. URL プレビュー補足(通常 / sensitive / 失敗)が systemInstruction に入る
		const seenSys = [];
		const previewLlm = new LlmService({
			fetchFn: async (_url, init) => {
				const body = JSON.parse(String(init.body));
				seenSys.push(body.systemInstruction?.parts?.[0]?.text ?? '');
				return new Response(
					JSON.stringify({ candidates: [{ content: { parts: [{ text: 'URL確認OK' }] }, finishReason: 'STOP' }] }),
					{ status: 200 },
				);
			},
		});
		const previewMap = new Map([
			['https://ok.example/a', { url: 'https://ok.example/a', sitename: 'OKサイト', title: '記事タイトル', description: '記事説明', sensitive: false }],
			['https://nsfw.example/b', { url: 'https://nsfw.example/b', sitename: 'NSFWサイト', title: '秘密タイトル', description: '秘密説明', sensitive: true }],
		]);
		const previewServer = http.createServer((req, res) => {
			const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
			const target = parsed.searchParams.get('url');
			if (parsed.pathname === '/url' && target && previewMap.has(target)) {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(JSON.stringify(previewMap.get(target)));
				return;
			}
			res.writeHead(502);
			res.end('bad gateway');
		});
		await new Promise((resolve) => previewServer.listen(0, '127.0.0.1', resolve));
		const addr = previewServer.address();
		const previewHost = `http://127.0.0.1:${addr.port}`;
		try {
			const hUrl = createHarness({
				host: previewHost,
				geminiProApiKey: 'test-key-secret',
				llm: previewLlm,
				onApi: (ep, body) => {
					if (ep === 'notes/conversation') return new Response(JSON.stringify([]), { status: 200 });
					if (ep === 'notes/show') return new Response(JSON.stringify({ id: body.noteId, files: [] }), { status: 200 });
					return undefined;
				},
			});
			try {
				hUrl.runtime.registerModule(createAiChatModule());
				hUrl.runtime.start({
					stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['aichat'], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
					passiveOnly: [],
				});
				await new Promise((r) => setTimeout(r, 15));
				await hUrl.sendMention('ac-url-ok', '@ai aichat https://ok.example/a とは');
				await hUrl.sendMention('ac-url-nsfw', '@ai aichat https://nsfw.example/b とは');
				await hUrl.sendMention('ac-url-err', '@ai aichat https://err.example/c とは');
				assert.ok(seenSys[0]?.includes('記事タイトル') && seenSys[0]?.includes('記事説明'));
				assert.ok(seenSys[1]?.includes('NSFWサイト') && !seenSys[1]?.includes('秘密タイトル'));
				assert.ok(seenSys[2]?.includes('URLは無効でした'));
			} finally {
				await hUrl.runtime.stop();
			}
		} finally {
			previewServer.close();
		}
	} finally {
		await h.runtime.stop();
	}
});

test('chart は lowerBound > 0 データと rng=0 の random チャートを Y軸0起点・非負で描画する', async () => {
	const makeSpyRender = () => {
		const base = createRenderService({ fontFamily: 'sans-serif' });
		const labels = [];
		return {
			labels,
			service: {
				fontFamily: base.fontFamily,
				createCanvas: (w, h) => {
					const canvas = base.createCanvas(w, h);
					const origGetContext = canvas.getContext.bind(canvas);
					canvas.getContext = (type, ...args) => {
						const ctx = origGetContext(type, ...args);
						if (type === '2d' && ctx) {
							const origFillText = ctx.fillText.bind(ctx);
							ctx.fillText = (text, ...rest) => {
								labels.push(String(text));
								return origFillText(text, ...rest);
							};
						}
						return ctx;
					};
					return canvas;
				},
			},
		};
	};

	const numericLabels = (labels) =>
		labels.filter((t) => /^-?\d+(?:\.\d+)?$/.test(t.trim())).map((t) => Number(t.trim()));

	const spy1 = makeSpyRender();
	const png = renderChart({ title: 'フォロワー数', datasets: [{ data: [100, 110, 120] }] }, spy1.service);
	assert.deepEqual(png.subarray(0, 8), PNG_SIG);
	const nums1 = numericLabels(spy1.labels);
	assert.ok(nums1.length >= 2, `expected Y-axis labels, got: ${JSON.stringify(spy1.labels)}`);
	assert.equal(Math.min(...nums1), 0);

	const spy2 = makeSpyRender();
	const h = createHarness({ render: spy2.service });
	try {
		h.runtime.registerModule(createChartModule({ rng: () => 0 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['chart'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));
		await h.sendMention('ch-a8', '@ai チャート');
		const deadline = Date.now() + 2000;
		while (h.uploads.length < 1 && Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 15));
		}
		assert.equal(h.uploads.length, 1);
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ch-a8'));
		const nums2 = numericLabels(spy2.labels);
		assert.ok(nums2.length >= 2, `expected Y-axis labels, got: ${JSON.stringify(spy2.labels)}`);
		assert.equal(Math.min(...nums2), 0);
		assert.ok(nums2.every((n) => n >= 0));
	} finally {
		await h.runtime.stop();
	}
});

test('aichat: sanitizeAiChatOutput と truncateAiChatContent はメンション/fnのみ無害化しリンク・コード・絵文字を保護しつつ切り詰める', () => {
	const input =
		'こんにちは @alice さん！ @$[x2 bob] $[x4 強調 :happy:] ' +
		'参考: [公式](https://example.com/a) https://example.com/b `code @bob`\n' +
		'```\n@carol\n$[fg.color=f00 x]\n```';
	const out = sanitizeAiChatOutput(input);
	assert.ok(out.includes('@\u200Balice'));
	assert.ok(out.includes('@\u200Bbob'));
	assert.ok(!out.includes('$[x4'));
	assert.ok(out.includes('強調 :happy:'));
	assert.ok(out.includes('[公式](https://example.com/a)'));
	assert.ok(out.includes('https://example.com/b'));
	assert.ok(out.includes('`code @bob`'));
	assert.ok(out.includes('```\n@carol\n$[fg.color=f00 x]\n```'));

	// コードブロック終端や切り詰めでメンションが復活しないことを最終投稿文で mfm.parse 検証
	const hasMentionOrFn = (nodes) =>
		nodes.some(
			(n) =>
				n.type === 'mention' ||
				n.type === 'fn' ||
				(Array.isArray(n.children) && hasMentionOrFn(n.children)),
		);
	const wrappedCodeEnd = sanitizeAiChatOutput('```js\n@carol\n```\n (gemini) #aichat');
	assert.equal(hasMentionOrFn(mfm.parse(wrappedCodeEnd)), false);
	const truncatedInsideCode = truncateAiChatContent('```js\n@dave\nconst x = 1;\n```', '\n\n参考(1): [a](https://ex.test)', 45);
	assert.equal(hasMentionOrFn(mfm.parse(sanitizeAiChatOutput(truncatedInsideCode))), false);

	// 3段・6段・7段の入れ子 fn でもメンションが残らない（fail-closed）
	for (const depth of [3, 6, 7]) {
		const nested = '@' + '$[x2 '.repeat(depth) + 'alice' + ']'.repeat(depth);
		assert.equal(hasMentionOrFn(mfm.parse(sanitizeAiChatOutput(nested))), false);
	}

	// finalizeAiChatPost: 長いコードブロック + Grounding サフィックスでも文字数上限内に収まり blockCode として閉じ直される
	const longCodeBody = '```js\n' + 'const a = 1; // @secret\n'.repeat(180) + '```';
	const suffix = '\n\n参考(1): [Ref](https://ref.example)';
	const finNote = finalizeAiChatPost(longCodeBody, suffix, (c) => `${c} (gemini) #aichat`, 3000);
	assert.ok(Array.from(finNote.postText).length <= 3000);
	const parsedNote = mfm.parse(finNote.postText);
	assert.equal(hasMentionOrFn(parsedNote), false);
	assert.ok(parsedNote.some((n) => n.type === 'blockCode'));

	const finChat = finalizeAiChatPost(longCodeBody, suffix, (c) => `${c} (gemini) #aichat`, 2000);
	assert.ok(Array.from(finChat.postText).length <= 2000);
	assert.equal(hasMentionOrFn(mfm.parse(finChat.postText)), false);

	const truncated = truncateAiChatContent('あ'.repeat(20), '\n\n参考(1): [a](https://ex.test)', 35);
	assert.ok(Array.from(truncated).length <= 35);
	assert.ok(truncated.includes('…\n\n参考(1): [a](https://ex.test)'));
});

test('aichat: B1〜B6 (notes/show失敗保護・動画URL選択・二重返信防止・GGG/改行/URL上限・チャット終了&/通過・gemini-helium)', async () => {
	// B1: notes/show エラーでも Gemini 呼び出しへ進み、動画添付は thumbnailUrl ではなく url を使う
	let seenModels = [];
	let seenQuestions = [];
	let seenUrlCalls = 0;
	const fakeLlm = {
		async generateContent(req) {
			seenModels.push(req.model);
			const userText = req.contents.at(-1)?.parts?.[0]?.text ?? '';
			seenQuestions.push(userText);
			return {
				text: '回答です',
				raw: {
					candidates: [
						{
							groundingMetadata: {
								groundingChunks: [{ web: { uri: 'https://ref.example', title: 'Ref' } }],
							},
						},
					],
				},
			};
		},
	};
	const previewServer = http.createServer((req, res) => {
		seenUrlCalls += 1;
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ url: req.url, sitename: 'S', title: 'T', description: 'D', sensitive: false }));
	});
	await new Promise((resolve) => previewServer.listen(0, '127.0.0.1', resolve));
	const addr = previewServer.address();
	const previewHost = `http://127.0.0.1:${addr.port}`;

	const h = createHarness({
		host: previewHost,
		geminiProApiKey: 'secret-key',
		llm: fakeLlm,
		onApi: (ep, body) => {
			if (ep === 'notes/conversation') return new Response(JSON.stringify([]), { status: 200 });
			if (ep === 'notes/show' && body.noteId === 'ac-b1-err') {
				return new Response(JSON.stringify({ error: { message: 'not found' } }), { status: 500 });
			}
			if (ep === 'notes/show' && body.noteId === 'ac-b1-vid') {
				return new Response(
					JSON.stringify({
						id: 'ac-b1-vid',
						files: [{ type: 'video/mp4', thumbnailUrl: `${previewHost}/thumb.jpg`, url: `${previewHost}/video.mp4` }],
					}),
					{ status: 200 },
				);
			}
			return undefined;
		},
	});
	try {
		// downloadBuffer の URL 記録のため spy 化は不要。video サーバーでリクエスト先を記録する
		const videoHits = [];
		const prevListener = previewServer.listeners('request')[0];
		previewServer.removeAllListeners('request');
		previewServer.on('request', (req, res) => {
			if (req.url === '/video.mp4' || req.url === '/thumb.jpg') {
				videoHits.push(req.url);
				res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
				res.end(Buffer.from('vid'));
				return;
			}
			prevListener(req, res);
		});

		h.runtime.registerModule(createAiChatModule());
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['aichat'], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		// B1 + B4(GGG) + B6(&gemini-pro -> gemini-helium)
		await h.sendMention('ac-b1-err', '@ai aichat &gemini-pro GGG 調べて');
		assert.equal(seenModels[0], 'gemini-helium');
		assert.ok(!seenQuestions[0].includes('GGG'));
		const reply1 = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ac-b1-err');
		assert.ok(reply1.body.text.includes('回答です\n\n参考(1): [Ref](https://ref.example)'));

		// B1 video: url を選び thumbnailUrl を使わない
		await h.sendMention('ac-b1-vid', '@ai aichat 動画見て');
		assert.ok(videoHits.includes('/video.mp4'));
		assert.ok(!videoHits.includes('/thumb.jpg'));

		// B4: 重複URL除去＋最大3件
		seenUrlCalls = 0;
		await h.sendMention(
			'ac-b4-urls',
			'@ai aichat https://a.test/1 https://a.test/1 https://a.test/2 https://a.test/3 https://a.test/4',
		);
		assert.equal(seenUrlCalls, 3);
	} finally {
		await h.runtime.stop();
		previewServer.close();
	}

	// B1/B3 追加: 画像原寸失敗時のサムネイル切替＆MIME判定、Grounding title/queries 無害化、コードブロック終端の最終投稿文検証
	let lastInlineMime = null;
	const imgServer = http.createServer((req, res) => {
		if (req.url === '/orig.webp') {
			res.writeHead(500);
			res.end('fail');
			return;
		}
		if (req.url === '/thumb.png') {
			res.writeHead(200, { 'Content-Type': 'image/png' });
			res.end(Buffer.concat([PNG_SIG, Buffer.from('thumb')]));
			return;
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise((resolve) => imgServer.listen(0, '127.0.0.1', resolve));
	const imgAddr = imgServer.address();
	const imgHost = `http://127.0.0.1:${imgAddr.port}`;
	const hImg = createHarness({
		host: imgHost,
		geminiProApiKey: 'secret-key',
		llm: {
			async generateContent(req) {
				const parts = req.contents.at(-1)?.parts ?? [];
				const inline = parts.find((p) => p.inlineData);
				lastInlineMime = inline?.inlineData?.mimeType ?? null;
				return {
					text: '```js\n@inside\n```',
					raw: {
						candidates: [
							{
								groundingMetadata: {
									groundingChunks: [{ web: { uri: 'https://ref.example', title: 'Ref @evilTitle' } }],
									webSearchQueries: ['q @evilQuery'],
								},
							},
						],
					},
				};
			},
		},
		onApi: (ep, body) => {
			if (ep === 'notes/conversation') return new Response(JSON.stringify([]), { status: 200 });
			if (ep === 'notes/show' && body.noteId === 'ac-img-fb') {
				return new Response(
					JSON.stringify({
						id: 'ac-img-fb',
						files: [{ type: 'image/webp', url: `${imgHost}/orig.webp`, thumbnailUrl: `${imgHost}/thumb.png` }],
					}),
					{ status: 200 },
				);
			}
			return undefined;
		},
	});
	try {
		hImg.runtime.registerModule(createAiChatModule());
		hImg.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['aichat'], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));
		await hImg.sendMention('ac-img-fb', '@ai aichat 画像見て');
		assert.equal(lastInlineMime, 'image/png');
		const finalNote = hImg.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ac-img-fb');
		assert.ok(finalNote);
		const hasMentionOrFnDeep = (nodes) =>
			nodes.some(
				(n) =>
					n.type === 'mention' ||
					n.type === 'fn' ||
					(Array.isArray(n.children) && hasMentionOrFnDeep(n.children)),
			);
		assert.equal(hasMentionOrFnDeep(mfm.parse(finalNote.body.text)), false);
	} finally {
		await hImg.runtime.stop();
		imgServer.close();
	}

	// B2: APIキー未設定(aichat.nothing) / 空応答(aichat.error) でも後続モジュールへ流れない
	let fallbackCalled = 0;
	const hErr = createHarness({
		geminiProApiKey: undefined,
		onApi: (ep) => (ep === 'notes/conversation' ? new Response(JSON.stringify([]), { status: 200 }) : undefined),
	});
	try {
		hErr.runtime.registerModules([
			createAiChatModule(),
			{
				name: 'fallback-spy',
				install: () => ({
					mentionHook: async () => {
						fallbackCalled += 1;
						return true;
					},
				}),
			},
		]);
		hErr.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['aichat'], NATURAL_TALK: ['fallback-spy'], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));
		await hErr.sendMention('ac-b2-nokey', '@ai aichat テスト');
		assert.equal(fallbackCalled, 0);
		assert.ok(hErr.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ac-b2-nokey' && c.body.text.includes('APIキー')));
	} finally {
		await hErr.runtime.stop();
	}

	// B2: Gemini 空応答(aichat.error) でも後続モジュールへ流れない
	let emptyFallbackCalled = 0;
	const hEmpty = createHarness({
		geminiProApiKey: 'secret-key',
		llm: { async generateContent() { return { text: '', raw: {} }; } },
		onApi: (ep) => (ep === 'notes/conversation' ? new Response(JSON.stringify([]), { status: 200 }) : undefined),
	});
	try {
		hEmpty.runtime.registerModules([
			createAiChatModule(),
			{
				name: 'fallback-empty-spy',
				install: () => ({
					mentionHook: async () => {
						emptyFallbackCalled += 1;
						return true;
					},
				}),
			},
		]);
		hEmpty.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['aichat'], NATURAL_TALK: ['fallback-empty-spy'], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));
		await hEmpty.sendMention('ac-b2-empty', '@ai aichat テスト');
		assert.equal(emptyFallbackCalled, 0);
		assert.ok(hEmpty.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'ac-b2-empty' && c.body.text.includes('エラー')));
	} finally {
		await hEmpty.runtime.stop();
	}

	// B1: 合計10MB上限を超えた2枚目の画像はサムネイルへフォールバックして添付される
	let seenInlineCount = 0;
	const bigImgServer = http.createServer((req, res) => {
		if (req.url === '/big1.png' || req.url === '/big2.png') {
			const buf = Buffer.alloc(6 * 1024 * 1024, 0x01);
			PNG_SIG.copy(buf, 0);
			res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(buf.length) });
			res.end(buf);
			return;
		}
		if (req.url === '/thumb2.png') {
			const buf = Buffer.concat([PNG_SIG, Buffer.from('small')]);
			res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(buf.length) });
			res.end(buf);
			return;
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise((resolve) => bigImgServer.listen(0, '127.0.0.1', resolve));
	const bigHost = `http://127.0.0.1:${bigImgServer.address().port}`;
	const hBig = createHarness({
		host: bigHost,
		geminiProApiKey: 'secret-key',
		llm: {
			async generateContent(req) {
				seenInlineCount = (req.contents.at(-1)?.parts ?? []).filter((p) => p.inlineData).length;
				return { text: 'OK', raw: {} };
			},
		},
		onApi: (ep, body) => {
			if (ep === 'notes/conversation') return new Response(JSON.stringify([]), { status: 200 });
			if (ep === 'notes/show' && body.noteId === 'ac-b1-big') {
				return new Response(
					JSON.stringify({
						id: 'ac-b1-big',
						files: [
							{ type: 'image/png', url: `${bigHost}/big1.png`, thumbnailUrl: `${bigHost}/thumb2.png` },
							{ type: 'image/png', url: `${bigHost}/big2.png`, thumbnailUrl: `${bigHost}/thumb2.png` },
						],
					}),
					{ status: 200 },
				);
			}
			return undefined;
		},
	});
	try {
		hBig.runtime.registerModule(createAiChatModule());
		hBig.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['aichat'], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));
		await hBig.sendMention('ac-b1-big', '@ai aichat 2枚見て');
		const waitDeadline = Date.now() + 2000;
		while (seenInlineCount < 2 && Date.now() < waitDeadline) {
			await new Promise((r) => setTimeout(r, 20));
		}
		assert.equal(seenInlineCount, 2);
	} finally {
		await hBig.runtime.stop();
		bigImgServer.close();
	}

	// B5: チャットで /コマンド はセッション維持したまま通過し、終了語で解除する
	const slashHits = [];
	const hChat = createHarness({
		geminiProApiKey: 'secret-key',
		llm: fakeLlm,
		onApi: (ep) => {
			if (ep === 'chat/messages/create-to-user') {
				return new Response(JSON.stringify({ id: 'chat-reply-1' }), { status: 200 });
			}
			return undefined;
		},
	});
	try {
		hChat.runtime.registerModules([
			createAiChatModule(),
			{
				name: 'slash-spy',
				install: () => ({
					mentionHook: async (msg) => {
						slashHits.push(msg.extractedText);
						return true;
					},
				}),
			},
		]);
		hChat.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['aichat'], NATURAL_TALK: ['slash-spy'], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));
		const sendChatMsg = async (id, text) => {
			hChat.emitChannel('main', 'newChatMessage', {
				id,
				createdAt: '',
				fromUserId: 'u1',
				fromUser: { id: 'u1', name: 'Alice', username: 'alice', host: null },
				text,
			});
			await new Promise((r) => setTimeout(r, 35));
		};
		await sendChatMsg('ch-1', 'aichat こんにちは');
		await sendChatMsg('ch-2', '/forget foo');
		assert.deepEqual(slashHits, ['/forget foo']);
		assert.ok(hChat.repos.contexts.findByChatUser('u1')?.module === 'aichat');

		await sendChatMsg('ch-3', '終了');
		assert.equal(hChat.repos.contexts.findByChatUser('u1'), undefined);
		assert.ok(
			hChat.apiCalls.some(
				(c) => c.endpoint === 'chat/messages/create-to-user' && c.body.text?.includes('またお話ししましょう'),
			),
		);
	} finally {
		await hChat.runtime.stop();
	}
});
