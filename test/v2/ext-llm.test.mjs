import test from 'node:test';
import assert from 'node:assert/strict';
import {
	openDatabase,
	createRepositories,
	FakeJstClock,
	createMfmService,
	createRenderService,
	buildCustomEmojiCatalog,
	CustomEmojiCatalogService,
	MisskeyStream,
	Scheduler,
	EventRouter,
} from '../../built/core/index.js';
import { AiRuntime } from '../../built/builtin/index.js';
import { createAiChatModule } from '../../built/builtin/modules/aichat/index.js';
import { createNotingModule } from '../../built/builtin/modules/noting/index.js';
import {
	DEFAULT_GEMINI_MODEL,
	DEFAULT_GEMINI_PRO_MODEL,
	normalizeGeminiModel,
	resolveGeminiModel,
	isLocalUser,
	extractQueryTerms,
	pickCustomEmojisForPrompt,
	formatCustomEmojiPromptSection,
	extractCustomEmojiCodes,
	buildInputCustomEmojiHints,
	stripUnknownCustomEmojis,
	pickNote,
	pickNotingTopic,
	getJstPeriod,
	pickHintKeywords,
	mergeRecentNotesForPrompt,
	sanitizeGeminiNote,
	generateGeminiNote,
	createLlmExtension,
	DEFAULT_NOTING_TIPS_RATE,
	isNotingTipsActiveHour,
	normalizeNotingTipsRate,
	getAvailableNotingTips,
	pickNotingTip,
} from '../../built/extensions/llm-ext/index.js';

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

test('llm-ext/gemini-model: モデル解決・不正値フォールバック・ローカル判定', () => {
	assert.equal(normalizeGeminiModel('gemini-2.5-pro', DEFAULT_GEMINI_MODEL), 'gemini-2.5-pro');
	assert.equal(normalizeGeminiModel('bad/model?x=1', DEFAULT_GEMINI_MODEL), DEFAULT_GEMINI_MODEL);
	assert.equal(normalizeGeminiModel('   ', DEFAULT_GEMINI_MODEL), DEFAULT_GEMINI_MODEL);

	assert.equal(resolveGeminiModel({ variant: 'default' }), DEFAULT_GEMINI_MODEL);
	assert.equal(resolveGeminiModel({ variant: 'pro' }), DEFAULT_GEMINI_PRO_MODEL);
	assert.equal(resolveGeminiModel({ variant: 'pro', configProModel: 'my-pro' }), 'my-pro');

	assert.equal(isLocalUser({ host: null }), true);
	assert.equal(isLocalUser({ host: 'remote.example' }), false);
	assert.equal(isLocalUser(null), false);
});

test('llm-ext/custom-emojis-prompt: 検索語抽出・スコア優先選出・入力補足・出力捏造/センシティブ除去', async () => {
	const catalog = buildCustomEmojiCatalog([
		{ name: 'cat_happy', category: 'cat', aliases: ['ねこ', 'うれしい'], isSensitive: false },
		{ name: 'dog_run', category: 'dog', aliases: ['いぬ', 'はしる'], isSensitive: false },
		{ name: 'nsfw_bad', category: 'other', aliases: ['だめ'], isSensitive: true },
	]);

	// Sudachi 失敗時のフォールバック抽出
	const terms = await extractQueryTerms('https://example.invalid :cat_happy: カタカナテスト abc', {
		async tokenize() {
			throw new Error('no sudachi');
		},
	});
	assert.ok(terms.includes('かたかなてすと'));
	assert.ok(terms.includes('abc'));

	// スコア優先選出
	const pool = Array.from({ length: 60 }, (_, i) => ({
		name: i === 55 ? 'cat_happy' : `e_${i}`,
		category: 'cat',
		aliases: i === 55 ? ['ねこ'] : [],
		normalizedAliases: i === 55 ? ['ねこ'] : [],
		isSensitive: false,
	}));
	const picked = pickCustomEmojisForPrompt(pool, ['ねこ'], { maxTotal: 5, maxMatched: 2, random: () => 0.1 });
	assert.equal(picked[0].name, 'cat_happy');
	assert.equal(picked.length, 5);

	// 入力絵文字コード抽出(URL・インラインコード・リモートは除外)
	assert.deepEqual(
		extractCustomEmojiCodes('やあ :cat_happy: `:dog_run:` https://a.b:8080/c :remote@other.example:'),
		['cat_happy'],
	);

	// 入力補足
	const hints = buildInputCustomEmojiHints(['今日は :CAT_HAPPY: だよ'], catalog);
	assert.ok(hints.includes(':cat_happy: = ねこ、うれしい'));

	// 出力の捏造・センシティブ除去 + 大文字小文字正規化
	const cleaned = stripUnknownCustomEmojis('やった :CAT_HAPPY: :fake_emoji: :nsfw_bad: 12:34', catalog);
	assert.equal(cleaned, 'やった :cat_happy:   12:34');

	// プロンプト整形
	const section = formatCustomEmojiPromptSection(catalog.safe, { maxPerReply: 2 });
	assert.ok(section.includes(':cat_happy:(ねこ,うれしい)'));
});

test('llm-ext/gemini-note: 時間帯判定・トピック重複回避・ヒント優先・履歴マージ・MFM無害化と文字数判定', () => {
	assert.equal(getJstPeriod(new Date('2026-06-10T07:00:00+09:00')), '朝');
	assert.equal(getJstPeriod(new Date('2026-06-10T12:00:00+09:00')), '昼');
	assert.equal(getJstPeriod(new Date('2026-06-10T17:00:00+09:00')), '夕方');
	assert.equal(getJstPeriod(new Date('2026-06-10T21:00:00+09:00')), '夜');
	assert.equal(getJstPeriod(new Date('2026-06-10T02:00:00+09:00')), '深夜');

	// トピック重複回避
	const topic = pickNotingTopic({
		period: '朝',
		recentTopicIds: ['morning_air', 'morning_drink'],
		random: () => 0.0,
	});
	assert.notEqual(topic.id, 'morning_air');
	assert.notEqual(topic.id, 'morning_drink');

	// 学習語句ヒント: 20件超のとき末尾20件から優先
	const manyKw = Array.from({ length: 30 }, (_, i) => `kw${i}`);
	const hints = pickHintKeywords(manyKw, 2, () => 0.0);
	assert.equal(hints[0], 'kw10');

	// 履歴マージ & 制御文字/タグ無害化
	const merged = mergeRecentNotesForPrompt(['最新\n<tag>'], ['同時間帯', '最新\n<tag>']);
	assert.deepEqual(merged, ['同時間帯', '最新 ＜tag＞']);

	// sanitizeGeminiNote: 実在カスタム絵文字は許可し文字数から除外、捏造絵文字除去、MFM無害化
	const catalog = buildCustomEmojiCatalog([
		{ name: 'very_long_custom_emoji_name_12345', aliases: [], isSensitive: false },
	]);
	const sanitized = sanitizeGeminiNote(
		'おはよう :very_long_custom_emoji_name_12345: :fake: $[x2 攻撃]',
		catalog,
		{ maxVisibleLength: 25 },
	);
	assert.ok(sanitized?.includes(':very_long_custom_emoji_name_12345:'));
	assert.equal(sanitized?.includes(':fake:'), false);
	assert.equal(sanitized?.includes('$[x2'), false);

	// pickNote: 40% 学習語句枠
	assert.equal(pickNote(['fixed'], ['kw'], 0.4, () => 0.1), 'kw');
	assert.equal(pickNote(['fixed'], ['kw'], 0.4, () => 0.9), 'fixed');
});

test('llm-ext 統合: aichat ローカル限定・絵文字連携 & noting Gemini独り言(履歴保存・失敗時テンプレートフォールバック)', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T09:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} });
	const { factory, sockets } = createFakeWsFactory();

	const emojiCatalog = new CustomEmojiCatalogService({
		clock,
		fetchEmojis: async () => [
			{ name: 'cat_happy', category: 'cat', aliases: ['ねこ'], isSensitive: false },
			{ name: 'nsfw_x', category: 'other', aliases: [], isSensitive: true },
		],
	});

	const apiCalls = [];
	const llmCalls = [];
	let llmResponseText = 'こんにちは！ :cat_happy: :fake_emoji: :nsfw_x:';
	let failLlm = false;

	const llm = {
		async generateContent(req) {
			llmCalls.push(req);
			if (failLlm) throw new Error('llm boom');
			return { text: llmResponseText, finishReason: 'STOP', raw: {} };
		},
	};

	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'notes/create') return { createdNote: { id: `p-${apiCalls.length}` } };
			if (ep === 'notes/show') return { id: body.noteId, files: [] };
			return {};
		},
		async upload() {
			return { id: 'f1' };
		},
	};

	const llmExt = createLlmExtension({
		geminiModel: 'gemini-3.5-flash-lite',
		geminiProModel: 'gemini-3.8-flash',
		geminiCustomEmojiEnabled: true,
		geminiCustomEmojiCategories: [],
		geminiCustomEmojiIgnoredCategories: [],
		aichatLocalOnly: true,
		notingGeminiEnabled: true,
		notingGeminiRate: 1.0,
		notingGeminiPrompt: 'テスト用ベースプロンプト',
	});

	let capturedCtx;
	const stream = new MisskeyStream({
		wsUrl: 'wss://example.invalid',
		token: 'tok',
		webSocketFactory: factory,
	});

	const runtime = new AiRuntime({
		version: '2.0.1-v2',
		config: {
			host: 'https://example.invalid',
			wsUrl: 'wss://example.invalid',
			apiUrl: 'https://example.invalid/api',
			i: 'tok',
			serverName: 'テスト鯖',
			memoryDir: 'data',
			sudachi: 'sudachipy',
			keywordEnabled: true,
			chartEnabled: false,
			reversiEnabled: false,
			serverMonitoring: false,
			checkEmojisEnabled: false,
			notingEnabled: true,
			geminiProApiKey: 'secret-key',
			aichatRandomTalkEnabled: false,
			aichatRandomTalkProbability: 0,
			aichatRandomTalkIntervalMinutes: 60,
			aichatGroundingWithGoogleSearchAlwaysEnabled: false,
		},
		account: { id: 'bot', username: 'ai', name: '藍', host: null },
		client,
		stream,
		db,
		repos,
		scheduler,
		router,
		clock,
		mfm: createMfmService(),
		morph: { async tokenize() { return []; }, async dispose() {} },
		render: createRenderService(),
		llm,
		emojiCatalog,
		sleepFn: async () => {},
		refreshUserOnMessage: false,
		extensions: {
			aichatPolicy: llmExt.aichatPolicy,
			notingPolicy: llmExt.notingPolicy,
			registerExtraJobs: (ctx) => {
				capturedCtx = ctx;
			},
		},
	});

	runtime.registerModules([createAiChatModule(), createNotingModule({ intervalMs: 600_000 })]);
	runtime.start({
		stages: {
			SYSTEM_MASTER: [],
			PRE_TALK_FEATURE: ['aichat'],
			NATURAL_TALK: [],
			POST_TALK_FEATURE: [],
		},
		passiveOnly: ['noting'],
	});

	try {
		await new Promise((r) => setTimeout(r, 10));
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');

		// 1. リモートユーザーはローカル限定で拒否
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'm-remote',
						createdAt: '',
						userId: 'u-remote',
						user: { id: 'u-remote', name: 'R', username: 'r', host: 'other.example' },
						text: '@ai aichat こんにちは',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 30));
		const remoteReply = apiCalls.find((c) => c.ep === 'notes/create' && c.body.replyId === 'm-remote');
		assert.ok(remoteReply.body.text.includes('このサーバーの方限定'));
		assert.equal(llmCalls.length, 0);

		// 2. ローカルユーザー: モデル切替 + 入力絵文字補足(systemInstruction側) + 出力捏造/センシティブ除去 + 履歴に補足が混ざらない
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'm-local',
						createdAt: '',
						userId: 'u-local',
						user: { id: 'u-local', name: 'L', username: 'l', host: null },
						text: '@ai aichat :cat_happy: どう？',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 35));
		assert.equal(llmCalls.length, 1);
		assert.equal(llmCalls[0].model, 'gemini-3.5-flash-lite');
		const systemText = llmCalls[0].systemInstruction.parts[0].text;
		assert.ok(systemText.includes(':cat_happy: = ねこ'));
		const userPromptText = llmCalls[0].contents[0].parts[0].text;
		assert.equal(userPromptText, ':cat_happy: どう？');
		const localReply = apiCalls.find((c) => c.ep === 'notes/create' && c.body.replyId === 'm-local');
		assert.ok(localReply.body.text.includes(':cat_happy:'));
		assert.equal(localReply.body.text.includes(':fake_emoji:'), false);
		assert.equal(localReply.body.text.includes(':nsfw_x:'), false);

		// 2b. 未知絵文字のみで後処理後に空になる場合はエラー返信し履歴を保存しない
		llmResponseText = ':only_fake_emoji:';
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'm-empty',
						createdAt: '',
						userId: 'u-local',
						user: { id: 'u-local', name: 'L', username: 'l', host: null },
						text: '@ai aichat テスト',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 35));
		const emptyReply = apiCalls.find((c) => c.ep === 'notes/create' && c.body.replyId === 'm-empty');
		assert.ok(emptyReply);
		assert.equal(repos.aichat.getByPostId(emptyReply.body.replyId), undefined);

		// 3. notingPolicy.buildNote: 壊れた履歴が入っていても落ちずに Gemini 独り言成功 -> 履歴記録
		repos.kv.set(
			'noting.gemini',
			'history',
			{
				recentGeminiNotes: [123, null, '正常な履歴'],
				recentGeminiNotesByPeriod: { 朝: [null, '朝の正常履歴', 456] },
				recentNotingTopicsByPeriod: { 朝: [false, 'morning_air'] },
			},
			clock.nowMs(),
		);
		llmResponseText = 'いい朝ですね :cat_happy:';
		const note1 = await llmExt.notingPolicy.buildNote(capturedCtx, () => 0.1);
		assert.equal(note1, 'いい朝ですね :cat_happy:');
		const savedHistory = repos.kv.get('noting.gemini', 'history');
		assert.deepEqual(savedHistory.recentGeminiNotes, ['正常な履歴', 'いい朝ですね :cat_happy:']);

		// 4. Gemini 失敗時はテンプレート独り言へフォールバック
		failLlm = true;
		const note2 = await llmExt.notingPolicy.buildNote(capturedCtx, () => 0.1);
		assert.equal(typeof note2, 'string');
		assert.ok(note2.length > 0);
	} finally {
		await runtime.stop();
		db.close();
	}
});

test('llm-ext/noting-tips: アクティブ時間帯・設定連動フィルタ・重複回避', () => {
	const activeHours = new Set([12, 13, 18, 19, 20, 21, 22, 23]);
	for (let h = 0; h < 24; h++) {
		assert.equal(isNotingTipsActiveHour(h), activeHours.has(h), `hour=${h}`);
	}

	assert.equal(normalizeNotingTipsRate(0.25), 0.25);
	assert.equal(normalizeNotingTipsRate(0), 0);
	assert.equal(normalizeNotingTipsRate(1), 1);
	assert.equal(normalizeNotingTipsRate(-0.1), DEFAULT_NOTING_TIPS_RATE);
	assert.equal(normalizeNotingTipsRate(1.5), DEFAULT_NOTING_TIPS_RATE);
	assert.equal(normalizeNotingTipsRate(Number.NaN), DEFAULT_NOTING_TIPS_RATE);
	assert.equal(normalizeNotingTipsRate(undefined), DEFAULT_NOTING_TIPS_RATE);

	const minimal = getAvailableNotingTips({ keywordEnabled: false, chartEnabled: false });
	const minimalIds = minimal.map((t) => t.id);
	assert.equal(minimal.length, 11);
	assert.equal(minimalIds.includes('learnedKeywords'), false);
	assert.equal(minimalIds.includes('know'), false);
	assert.equal(minimalIds.includes('chart'), false);

	const full = getAvailableNotingTips({ keywordEnabled: true, chartEnabled: true });
	const fullIds = full.map((t) => t.id);
	assert.equal(full.length, 14);
	assert.equal(fullIds.includes('learnedKeywords'), true);
	assert.equal(fullIds.includes('know'), true);
	assert.equal(fullIds.includes('chart'), true);

	// 重複回避: 14件なら12回連続で被らず、かつ無効IDが履歴に混ざっていても安全
	let recent = ['nonexistent_id'];
	const pickedIds = [];
	for (let i = 0; i < 12; i++) {
		const res = pickNotingTip(full, recent, () => 0);
		assert.ok(res);
		assert.equal(pickedIds.includes(res.tip.id), false);
		pickedIds.push(res.tip.id);
		recent = res.nextRecentTipIds;
	}
	assert.equal(recent.length, 12);

	// 境界ケース: 0件 / 1件 / 2件
	assert.equal(pickNotingTip([], []), null);
	const one = pickNotingTip([full[0]], [full[0].id], () => 0);
	assert.equal(one.tip.id, full[0].id);
	assert.deepEqual(one.nextRecentTipIds, []);
	const two = pickNotingTip(full.slice(0, 2), [full[0].id], () => 0);
	assert.equal(two.tip.id, full[1].id);
	assert.deepEqual(two.nextRecentTipIds, [full[1].id]);
});

test('llm-ext/noting-tips: notingPolicy.buildNote での時間帯制御・KV履歴・オフ切替', async () => {
	const clock = new FakeJstClock(Date.parse('2026-04-20T09:00:00+09:00')); // 非アクティブ時間帯(9時)
	const { factory } = createFakeWsFactory();

	const createCtx = (extOpts) => {
		const db = openDatabase({ filePath: ':memory:' });
		const repos = createRepositories(db);
		const llmExt = createLlmExtension({
			geminiModel: 'gemini-3.5-flash-lite',
			geminiProModel: 'gemini-3.8-flash',
			geminiCustomEmojiEnabled: false,
			geminiCustomEmojiCategories: [],
			geminiCustomEmojiIgnoredCategories: [],
			aichatLocalOnly: false,
			notingGeminiEnabled: false,
			notingGeminiRate: 0,
			...extOpts,
		});
		let capturedCtx;
		const stream = new MisskeyStream({
			wsUrl: 'wss://example.invalid',
			token: 'tok',
			webSocketFactory: factory,
		});
		const runtime = new AiRuntime({
			version: '2.0.1-v2',
			config: {
				host: 'https://example.invalid',
				wsUrl: 'wss://example.invalid',
				apiUrl: 'https://example.invalid/api',
				i: 'tok',
				serverName: 'テスト鯖',
				memoryDir: 'data',
				sudachi: 'sudachipy',
				keywordEnabled: true,
				chartEnabled: false,
				reversiEnabled: false,
				serverMonitoring: false,
				checkEmojisEnabled: false,
				notingEnabled: true,
				aichatRandomTalkEnabled: false,
				aichatRandomTalkProbability: 0,
				aichatRandomTalkIntervalMinutes: 60,
				aichatGroundingWithGoogleSearchAlwaysEnabled: false,
			},
			account: { id: 'bot', username: 'ai', name: '藍', host: null },
			client: {
				async api() { return {}; },
				async upload() { return { id: 'f1' }; },
			},
			stream,
			db,
			repos,
			scheduler: new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 }),
			router: new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} }),
			clock,
			mfm: createMfmService(),
			morph: { async tokenize() { return []; }, async dispose() {} },
			render: createRenderService(),
			llm: { async generate() { return { text: '', raw: {} }; } },
			emojiCatalog: new CustomEmojiCatalogService({ fetchEmojis: async () => [], clock }),
			sleepFn: async () => {},
			refreshUserOnMessage: false,
			extensions: {
				notingPolicy: llmExt.notingPolicy,
				registerExtraJobs: (ctx) => {
					capturedCtx = ctx;
				},
			},
		});
		runtime.registerModules([createNotingModule({ intervalMs: 600_000 })]);
		runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
			passiveOnly: ['noting'],
		});
		return { llmExt, runtime, ctx: capturedCtx, repos };
	};

	const tipTexts = new Set(getAvailableNotingTips({ keywordEnabled: true, chartEnabled: false }).map((t) => t.text));

	const run1 = createCtx({ notingTipsEnabled: true, notingTipsRate: 1.0 });
	try {
		// JST 9:00(非アクティブ)は tipsRate=1.0 でも機能紹介が出ない
		const morningNote = await run1.llmExt.notingPolicy.buildNote(run1.ctx, () => 0.0);
		assert.equal(tipTexts.has(morningNote), false);
		assert.equal(run1.repos.kv.get('noting.tips', 'history'), undefined);

		// JST 12:30(昼休みアクティブ)は機能紹介が出て履歴に保存される
		clock.setMs(Date.parse('2026-04-20T12:30:00+09:00'));
		const noonTip = await run1.llmExt.notingPolicy.buildNote(run1.ctx, () => 0.0);
		assert.equal(tipTexts.has(noonTip), true);
		const hist1 = run1.repos.kv.get('noting.tips', 'history');
		assert.equal(hist1.recentTipIds.length, 1);

		// JST 20:00(夜アクティブ)は1回目と別の機能紹介が出る
		clock.setMs(Date.parse('2026-04-20T20:00:00+09:00'));
		const nightTip = await run1.llmExt.notingPolicy.buildNote(run1.ctx, () => 0.0);
		assert.equal(tipTexts.has(nightTip), true);
		assert.notEqual(nightTip, noonTip);
		const hist2 = run1.repos.kv.get('noting.tips', 'history');
		assert.equal(hist2.recentTipIds.length, 2);
	} finally {
		await run1.runtime.stop();
	}

	// notingTipsEnabled: false ならアクティブ時間帯でも出ない
	const run2 = createCtx({ notingTipsEnabled: false, notingTipsRate: 1.0 });
	try {
		clock.setMs(Date.parse('2026-04-20T21:00:00+09:00'));
		const noteOff = await run2.llmExt.notingPolicy.buildNote(run2.ctx, () => 0.0);
		assert.equal(tipTexts.has(noteOff), false);
	} finally {
		await run2.runtime.stop();
	}
});

test('llm-ext: B7 ネストMFM内カスタム絵文字保持 & B8 出力チェックへのカテゴリフィルタ適用', async () => {
	const catalog = buildCustomEmojiCatalog([
		{ name: 'ok_emoji', category: 'general', aliases: ['ok'], isSensitive: false },
		{ name: 'ng_emoji', category: 'blocked', aliases: ['ng'], isSensitive: false },
	]);

	// B7: sanitizeGeminiNote がネストした MFM (**bold :ok_emoji:** / > quote) 内の正当な絵文字を保持
	const sanitized = sanitizeGeminiNote('**わーい :ok_emoji:**\n> 引用 :ok_emoji:\n今日も楽しい :unknown:', catalog);
	assert.equal(sanitized, 'わーい :ok_emoji:引用 :ok_emoji:今日も楽しい');

	// B8: aichatPolicy.postProcessReply が除外カテゴリ絵文字を除去
	const llmExt = createLlmExtension({
		geminiModel: DEFAULT_GEMINI_MODEL,
		geminiProModel: DEFAULT_GEMINI_PRO_MODEL,
		geminiCustomEmojiEnabled: true,
		geminiCustomEmojiCategories: [],
		geminiCustomEmojiIgnoredCategories: ['blocked'],
		aichatLocalOnly: false,
		notingGeminiEnabled: true,
		notingGeminiRate: 1.0,
		notingGeminiPrompt: undefined,
	});
	const clock = new FakeJstClock(Date.parse('2026-04-20T12:00:00+09:00'));
	const fakeCtx = {
		emojiCatalog: { async getCatalog() { return catalog; } },
	};
	const processed = await llmExt.aichatPolicy.postProcessReply('テスト :ok_emoji: :ng_emoji:', fakeCtx);
	assert.equal(processed, 'テスト :ok_emoji: ');

	// B8: generateGeminiNote も除外カテゴリ絵文字を出力から除去
	const noteText = await generateGeminiNote({
		llm: { async generateContent() { return { text: 'いい天気 :ok_emoji: :ng_emoji:', finishReason: 'STOP', raw: {} }; } },
		apiKey: 'k',
		now: new Date(clock.nowMs()),
		customEmojiCatalog: catalog,
		customEmojiIgnoredCategories: ['blocked'],
	});
	assert.equal(noteText, 'いい天気 :ok_emoji:');
});
