import test from 'node:test';
import assert from 'node:assert/strict';
import {
	openDatabase,
	createRepositories,
	FakeJstClock,
	createMfmService,
	createRenderService,
	MisskeyStream,
	Scheduler,
	EventRouter,
} from '../../built/core/index.js';
import { AiRuntime } from '../../built/builtin/index.js';
import {
	countTrendNotes,
	computeTrendEntries,
	rankItems,
	formatRankingAlt,
	renderRanking,
	renderRankingAsync,
	runTrendRankingPost,
	createTrendModule,
} from '../../built/extensions/trend/index.js';

function createFakeWsFactory() {
	const factory = () => {
		const listeners = new Map();
		const ws = {
			readyState: 1,
			on(event, fn) {
				if (!listeners.has(event)) listeners.set(event, []);
				listeners.get(event).push(fn);
			},
			send() {},
			close() {
				this.readyState = 3;
			},
			emit(event, ...args) {
				for (const fn of listeners.get(event) ?? []) fn(...args);
			},
		};
		queueMicrotask(() => ws.emit('open'));
		return ws;
	};
	return { factory };
}

test('trend/countTrendNotes & computeTrendEntries: 重複防止・表記ゆれ合算・1周期1回/人・タイブレーク', () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	try {
		countTrendNotes(
			repos,
			[
				// 同一投稿に YouTube と youtube が混在しても count は +1、表記ゆれは両方 +1
				{ id: 'n1', userId: 'u1', keywords: ['YouTube', 'youtube', 'YouTube'] },
				// 同一周期・同一ユーザー・同一語は2回目を数えない
				{ id: 'n2', userId: 'u1', keywords: ['YouTube'] },
				// 別ユーザーなら数える
				{ id: 'n3', userId: 'u2', keywords: ['YouTube', 'ラーメン'] },
				// 既出ノートIDはスキップ
				{ id: 'n3', userId: 'u3', keywords: ['ラーメン'] },
				// 日本語優先タイブレーク検証用
				{ id: 'n4', userId: 'u3', keywords: ['ラーメン', 'abc'] },
				{ id: 'n5', userId: 'u4', keywords: ['abc'] },
			],
			1000,
		);

		const daily = computeTrendEntries(repos.trend.listByPeriod('daily'), 10, 2);
		// すべて 2件: 日本語(ラーメン) > 英字(YouTube / abc)、YouTube は表記ゆれ最頻値 'YouTube'
		assert.deepEqual(daily, [
			{ keyword: 'ラーメン', count: 2 },
			{ keyword: 'YouTube', count: 2 },
			{ keyword: 'abc', count: 2 },
		]);

		// weekly / monthly にも同時加算されている
		assert.equal(computeTrendEntries(repos.trend.listByPeriod('weekly'), 10, 2).length, 3);
		assert.equal(computeTrendEntries(repos.trend.listByPeriod('monthly'), 10, 2).length, 3);
	} finally {
		db.close();
	}
});

test('trend/render-ranking: rankItems・formatRankingAlt(500字制限)・Skia PNG 1280x768生成', async () => {
	const items = [
		{ keyword: 'ラーメン', count: 10 },
		{ keyword: 'カレー', count: 10 },
		{ keyword: 'うどん', count: 5 },
	];
	assert.deepEqual(rankItems(items), [
		{ keyword: 'ラーメン', count: 10, rank: 1 },
		{ keyword: 'カレー', count: 10, rank: 1 },
		{ keyword: 'うどん', count: 5, rank: 3 },
	]);

	assert.equal(
		formatRankingAlt(items, 'テスト'),
		'テスト: 1. ラーメン(10件) / 1. カレー(10件) / 3. うどん(5件)',
	);

	// 500文字超過時の切り詰め(末尾 …)
	const many = Array.from({ length: 40 }, (_, i) => ({
		keyword: `すごく長いテストキーワード${i}😀`,
		count: 100 - i,
	}));
	const alt = formatRankingAlt(many, 'タイトル');
	assert.ok(alt.length <= 500);
	assert.ok(alt.endsWith('…'));

	// Skia 1280x768 PNG 生成
	const render = createRenderService();
	const png = renderRanking(render, items, '今日テスト鯖でよく見かけた言葉');
	assert.equal(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
	const width = png.readUInt32BE(16);
	const height = png.readUInt32BE(20);
	assert.equal(width, 1280);
	assert.equal(height, 768);

	// 0件でも有効な PNG を返す
	const emptyPng = renderRanking(render, [], '空');
	assert.equal(emptyPng.readUInt32BE(16), 1280);
	assert.equal(emptyPng.readUInt32BE(20), 768);

	// 非同期エンコード版も同一サイズで有効な PNG を返す
	const asyncPng = await renderRankingAsync(render, items, '今日テスト鯖でよく見かけた言葉');
	assert.equal(asyncPng.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
	assert.equal(asyncPng.readUInt32BE(16), 1280);
	assert.equal(asyncPng.readUInt32BE(20), 768);
});

test('trend module: 10分収集(初回1ページ・2回目untilId遡り・Bot除外・/forget+設定除外)・lastNoteId保存', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T12:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const router = new EventRouter({ botUserId: 'bot', repos, clock });
	const { factory } = createFakeWsFactory();

	repos.keywords.addIgnored('除外語', 100);

	const pages = [
		[
			{ id: '0000000010', userId: 'u1', user: { id: 'u1', isBot: false }, text: 'ブルアカ 除外語 設定NG', visibility: 'public', cw: null },
			{ id: '0000000009', userId: 'u-bot', user: { id: 'u-bot', isBot: true }, text: 'ブルアカ', visibility: 'public', cw: null },
			{ id: '0000000008', userId: 'u2', user: { id: 'u2', isBot: false }, text: 'ブルアカ', visibility: 'public', cw: null },
		],
	];

	const client = {
		async api(ep) {
			if (ep === 'notes/global-timeline') return pages.shift() ?? [];
			return {};
		},
		async upload() {
			return { id: 'f1' };
		},
	};

	const morph = {
		async tokenize(texts) {
			return texts.map((t) =>
				t.split(/\s+/).map((w) => [w, '名詞', '固有名詞', '一般', '*', '*', '*', w, 'ヨミ']),
			);
		},
		async dispose() {},
	};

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
			chartEnabled: true,
			reversiEnabled: false,
			serverMonitoring: false,
			checkEmojisEnabled: false,
			notingEnabled: false,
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
		morph,
		render: createRenderService(),
		llm: { async generate() { return null; } },
		emojiCatalog: { async getEmojis() { return []; }, invalidate() {} },
		sleepFn: async () => {},
		refreshUserOnMessage: false,
	});

	runtime.registerModules([
		createTrendModule(
			{ trendIgnoredKeywords: ['設定NG'] },
			{ collectIntervalMs: 600_000, fetchIntervalMs: 0 },
		),
	]);
	runtime.start({
		stages: {
			SYSTEM_MASTER: [],
			PRE_TALK_FEATURE: [],
			NATURAL_TALK: [],
			POST_TALK_FEATURE: [],
		},
		passiveOnly: ['trend'],
	});

	try {
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(repos.kv.get('trend', 'lastNoteId'), '0000000010');
		const daily = computeTrendEntries(repos.trend.listByPeriod('daily'), 10, 2);
		assert.deepEqual(daily, [{ keyword: 'ブルアカ', count: 2 }]);
	} finally {
		await runtime.stop();
		db.close();
	}
});

test('trend/ranking-job: 日曜月末23時3枚まとめ投稿・トップ10強制学習・アップロード失敗テキストフォールバック・投稿失敗時スナップショット復元', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	// 2026-05-31 22:55 JST(起動時に23時ジョブが先に走らないようにする)
	const clock = new FakeJstClock(Date.parse('2026-05-31T22:55:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const router = new EventRouter({ botUserId: 'bot', repos, clock });
	const { factory } = createFakeWsFactory();

	let failUpload = false;
	let failPost = false;
	const uploaded = [];
	const posted = [];
	const altUpdates = [];

	const client = {
		async api(ep, body = {}) {
			if (ep === 'drive/files/update') {
				altUpdates.push(body);
				return {};
			}
			if (ep === 'notes/create') {
				if (failPost) throw new Error('post failed');
				posted.push(body);
				return { createdNote: { id: `p-${posted.length}` } };
			}
			return {};
		},
		async upload(_buf, opts) {
			if (failUpload) throw new Error('upload failed');
			const id = `file-${uploaded.length + 1}`;
			uploaded.push({ id, filename: opts.filename });
			return { id };
		},
	};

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
			chartEnabled: true,
			reversiEnabled: false,
			serverMonitoring: false,
			checkEmojisEnabled: false,
			notingEnabled: false,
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
		llm: { async generate() { return null; } },
		emojiCatalog: { async getEmojis() { return []; }, invalidate() {} },
		sleepFn: async () => {},
		refreshUserOnMessage: false,
		extensions: {
			registerExtraJobs: (ctx) => {
				capturedCtx = ctx;
			},
		},
	});

	runtime.registerModules([
		createTrendModule({ trendIgnoredKeywords: [] }, { collectIntervalMs: 600_000, fetchIntervalMs: 0 }),
	]);
	runtime.start({
		stages: {
			SYSTEM_MASTER: [],
			PRE_TALK_FEATURE: [],
			NATURAL_TALK: [],
			POST_TALK_FEATURE: [],
		},
		passiveOnly: ['trend'],
	});

	try {
		// 集計データ投入
		countTrendNotes(
			repos,
			[
				{ id: 't1', userId: 'u1', keywords: ['ラーメン', '$[x2 攻撃]'] },
				{ id: 't2', userId: 'u2', keywords: ['ラーメン', '$[x2 攻撃]'] },
			],
			clock.nowMs(),
		);

		// 23:05 JST へ進めてから実行
		clock.advanceMs(10 * 60 * 1000);

		// 1. 投稿失敗時はスナップショット復元 & 例外再送出
		failPost = true;
		await assert.rejects(() => runTrendRankingPost(capturedCtx), /post failed/);
		assert.equal(computeTrendEntries(repos.trend.listByPeriod('daily'), 10, 2).length, 2);
		assert.equal(computeTrendEntries(repos.trend.listByPeriod('weekly'), 10, 2).length, 2);
		assert.equal(computeTrendEntries(repos.trend.listByPeriod('monthly'), 10, 2).length, 2);
		failPost = false;
		uploaded.length = 0;
		altUpdates.length = 0;

		// 2. 日曜月末 23時 -> 日次/週次/月次の3枚まとめ投稿 + alt設定 + トップ10強制学習
		await runTrendRankingPost(capturedCtx);
		assert.equal(uploaded.length, 3);
		assert.deepEqual(
			uploaded.map((u) => u.filename),
			['trend-ranking.png', 'trend-ranking-weekly.png', 'trend-ranking-monthly.png'],
		);
		assert.equal(altUpdates.length, 3);
		assert.equal(posted.length, 1);
		assert.equal(posted[0].fileIds.length, 3);
		assert.ok(posted[0].text.includes('ランクインした言葉はしっかり覚えておきますね！'));
		assert.equal(repos.keywords.findKeywordsByNormalized('ラーメン').length, 1);

		// 3. 画像アップロード失敗時は MFM 無害化テキストフォールバックで投稿
		countTrendNotes(
			repos,
			[
				{ id: 't3', userId: 'u1', keywords: ['$[x2 攻撃]'] },
				{ id: 't4', userId: 'u2', keywords: ['$[x2 攻撃]'] },
			],
			clock.nowMs(),
		);
		failUpload = true;
		await runTrendRankingPost(capturedCtx);
		assert.equal(posted.length, 2);
		assert.equal(posted[1].fileIds, undefined);
		assert.ok(posted[1].text.includes(capturedCtx.mfm.neutralize('$[x2 攻撃]')));
		assert.equal(posted[1].text.includes('$[x2 攻撃]'), false);
	} finally {
		await runtime.stop();
		db.close();
	}
});
