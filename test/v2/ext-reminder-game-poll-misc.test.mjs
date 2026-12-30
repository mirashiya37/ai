import test from 'node:test';
import assert from 'node:assert/strict';
import {
	openDatabase,
	createRepositories,
	migrateFromLegacy,
	FakeJstClock,
	createMfmService,
	createRenderService,
	CustomEmojiCatalogService,
	MisskeyApiError,
	MisskeyStream,
	Scheduler,
	EventRouter,
} from '../../built/core/index.js';
import { AiRuntime, startKazutoriGame } from '../../built/builtin/index.js';
import { createReminderModule } from '../../built/builtin/modules/reminder/index.js';
import { createKazutoriModule } from '../../built/builtin/modules/kazutori/index.js';
import { createPollModule } from '../../built/builtin/modules/poll/index.js';
import { createCheckCustomEmojisModule } from '../../built/builtin/modules/check-custom-emojis/index.js';
import { createEmojiReactModule } from '../../built/builtin/modules/emoji-react/index.js';
import {
	parseWhen,
	checkWhen,
	createReminderExtension,
} from '../../built/extensions/reminder-ext/index.js';
import { createGameExtension } from '../../built/extensions/game-ext/index.js';
import { createPollExtension } from '../../built/extensions/poll-ext/index.js';
import { splitEmojis, createMiscExtension } from '../../built/extensions/misc-ext/index.js';
import { extSerifs } from '../../built/extensions/serifs-ext.js';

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

test('reminder-ext/parse-when: 日本語日時パース・JST固定(TZ非依存)・年またぎ・境界チェック', () => {
	// 2026-06-10 10:00:00 JST = 2026-06-10 01:00:00 UTC
	const now = new Date('2026-06-10T10:00:00+09:00');

	const rel = parseWhen('30分後 洗濯物', now);
	assert.equal(rel?.rest, '洗濯物');
	assert.equal(rel?.at.toISOString(), '2026-06-10T01:30:00.000Z');

	const tmr = parseWhen('明日9時半 会議', now);
	assert.equal(tmr?.rest, '会議');
	// 2026-06-11 09:30:00 JST = 2026-06-11 00:30:00 UTC
	assert.equal(tmr?.at.toISOString(), '2026-06-11T00:30:00.000Z');

	// 時刻のみ指定: 当日未来 -> 当日 JST、当日過去 -> 翌日 JST
	const laterToday = parseWhen('15時 おやつ', now);
	assert.equal(laterToday?.at.toISOString(), '2026-06-10T06:00:00.000Z');
	const nextDay = parseWhen('8時 ゴミ出し', now);
	assert.equal(nextDay?.at.toISOString(), '2026-06-10T23:00:00.000Z');

	// 月末・年末の時刻のみ指定が翌月1日・翌年1月1日へ繰り上がる
	const monthEnd = new Date('2026-06-30T01:00:00.000Z'); // 2026-06-30 10:00 JST
	assert.equal(parseWhen('9時 月末テスト', monthEnd)?.at.toISOString(), '2026-07-01T00:00:00.000Z');
	const yearEnd = new Date('2026-12-31T01:00:00.000Z'); // 2026-12-31 10:00 JST
	assert.equal(parseWhen('9時 年末テスト', yearEnd)?.at.toISOString(), '2027-01-01T00:00:00.000Z');

	// 境界でない「明日の準備」は日時として読まない
	assert.equal(parseWhen('明日の準備', now), null);

	// 不正日付は null
	assert.equal(parseWhen('2/30 テスト', now), null);

	// 年またぎ: 6/10 時点で 1/5 は来年 2027-01-05 09:00:00 JST = 2027-01-05 00:00:00 UTC
	const nextYear = parseWhen('1/5 仕事始め', now);
	assert.equal(nextYear?.at.toISOString(), '2027-01-05T00:00:00.000Z');

	assert.equal(checkWhen(new Date(now.getTime() + 30_000), now), 'past');
	assert.equal(checkWhen(new Date(now.getTime() + 400 * 86400_000), now), 'far');
	assert.equal(checkWhen(new Date(now.getTime() + 3600_000), now), 'ok');
});

test('reminder-ext: 相手(friend)不在時に孤立リマインダが自動削除される', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const repos = createRepositories(db);
		const clock = new FakeJstClock(Date.parse('2026-06-10T10:00:00+09:00'));
		const logs = [];
		const { reminderPolicy } = createReminderExtension({ rng: () => 0.9 });

		repos.reminders.upsert({
			id: 'orphan-1',
			userId: 'ghost-user',
			noteId: 'orphan-1',
			isChat: false,
			quoteId: null,
			thing: '確認',
			notifyAt: clock.nowMs(),
			times: 0,
			createdAt: clock.nowMs(),
			extra: { scheduled: true },
		});
		repos.contexts.upsert({
			id: 'ctx-orphan-1',
			module: 'reminder',
			key: 'orphan-1',
			isChat: false,
			noteId: 'orphan-1',
			userId: null,
			data: { id: 'orphan-1' },
			expiresAt: null,
			createdAt: clock.nowMs(),
		});

		const handled = await reminderPolicy.onRemindTick('orphan-1', {
			clock,
			repos,
			lookupFriend: () => undefined,
			unsubscribeReply: (mod, key) => repos.contexts.deleteByModuleAndKey(mod, key),
			scheduleTimer: () => {},
			post: async () => ({}),
			sendChat: async () => ({}),
			log: (_tag, msg) => logs.push(msg),
			mfm: createMfmService(),
			serifs: {},
		});

		assert.equal(handled, true);
		assert.equal(repos.reminders.getById('orphan-1'), undefined);
		assert.equal(repos.contexts.findByNoteId('orphan-1'), undefined);
		assert.ok(logs.some((l) => l.includes('orphan-1')));
	} finally {
		db.close();
	}
});

test('reminder-ext: 日時指定1回通知・24h4段階催促・61回目忘却・400削除', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T10:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const { factory, sockets } = createFakeWsFactory();

	const apiCalls = [];
	let fail400 = false;
	let fail500 = false;
	const noteVisibilityMap = new Map();
	const noteShowErrorMap = new Map();
	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'notes/show') {
				if (noteShowErrorMap.has(body.noteId)) {
					throw new MisskeyApiError(noteShowErrorMap.get(body.noteId), ep, 'show error');
				}
				if (noteVisibilityMap.has(body.noteId)) {
					return { id: body.noteId, visibility: noteVisibilityMap.get(body.noteId) };
				}
			}
			if (ep === 'notes/create') {
				if (fail400) throw new MisskeyApiError(400, ep, 'deleted');
				if (fail500) throw new MisskeyApiError(500, ep, 'server error');
				return { createdNote: { id: `p-${apiCalls.length}` } };
			}
			return {};
		},
		async upload() {
			return { id: 'f1' };
		},
	};
	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} });
	const { reminderPolicy } = createReminderExtension({ rng: () => 0.15 }); // Math.floor(0.15*10) === 1 -> 忘却当選

	let capturedCtx;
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
			keywordEnabled: false,
			chartEnabled: false,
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
		extensions: {
			reminderPolicy,
			registerExtraJobs: (ctx) => {
				capturedCtx = ctx;
			},
		},
	});

	runtime.registerModules([createReminderModule()]);
	runtime.start({
		stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: ['reminder'], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
		passiveOnly: [],
	});

	try {
		await new Promise((r) => setTimeout(r, 15));
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');

		// 1. 日時指定登録(30分後) -> 予定時刻返信 -> 発火で1回通知して自動削除
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'r-sched',
						createdAt: '',
						userId: 'u1',
						user: { id: 'u1', name: 'A', username: 'a', host: null },
						text: '@ai remind 30分後 洗濯物',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.text.includes('$[unixtime')));
		assert.ok(repos.reminders.getById('r-sched'));

		clock.advanceMs(31 * 60 * 1000);
		await scheduler.tickTimers();
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.text.includes('時間ですよ！')));
		assert.equal(repos.reminders.getById('r-sched'), undefined);

		// 1b. 日時指定 DM(specified) -> renoteId なしの replyId + specified + visibleUserIds で通知
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'r-sched-dm',
						createdAt: '',
						userId: 'u1',
						user: { id: 'u1', name: 'A', username: 'a', host: null },
						text: '@ai remind 10分後 内緒の用事',
						cw: null,
						visibility: 'specified',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		clock.advanceMs(11 * 60 * 1000);
		await scheduler.tickTimers();
		const schedDmNotify = apiCalls.find((c) => c.ep === 'notes/create' && c.body.replyId === 'r-sched-dm' && c.body.text.includes('時間ですよ！'));
		assert.ok(schedDmNotify);
		assert.equal(schedDmNotify.body.renoteId, undefined);
		assert.equal(schedDmNotify.body.visibility, 'specified');
		assert.deepEqual(schedDmNotify.body.visibleUserIds, ['u1']);

		// 1c. extra.visibility 未保存のレガシーレコードでも notes/show で補完して specified 返信
		noteVisibilityMap.set('r-legacy-dm', 'specified');
		repos.reminders.upsert({
			id: 'r-legacy-dm',
			userId: 'u1',
			noteId: 'r-legacy-dm',
			isChat: false,
			thing: 'レガシーDM',
			quoteId: null,
			notifyAt: clock.nowMs(),
			times: 0,
			createdAt: 1000,
			extra: { scheduled: true },
		});
		await reminderPolicy.onRemindTick('r-legacy-dm', capturedCtx);
		const legacyDmNotify = apiCalls.find((c) => c.ep === 'notes/create' && c.body.replyId === 'r-legacy-dm');
		assert.ok(legacyDmNotify);
		assert.equal(legacyDmNotify.body.renoteId, undefined);
		assert.equal(legacyDmNotify.body.visibility, 'specified');
		assert.deepEqual(legacyDmNotify.body.visibleUserIds, ['u1']);

		// 1d. extra.visibility 未保存のレガシーレコードで notes/show が 500 -> 投稿せず削除せずリトライ
		noteShowErrorMap.set('r-legacy-500', 500);
		repos.reminders.upsert({
			id: 'r-legacy-500',
			userId: 'u1',
			noteId: 'r-legacy-500',
			isChat: false,
			thing: 'レガシー500',
			quoteId: null,
			notifyAt: clock.nowMs(),
			times: 0,
			createdAt: 1000,
			extra: { scheduled: true },
		});
		await reminderPolicy.onRemindTick('r-legacy-500', capturedCtx);
		assert.ok(repos.reminders.getById('r-legacy-500'));
		assert.equal(repos.reminders.getById('r-legacy-500').extra.retryCount, 1);
		assert.equal(
			apiCalls.some((c) => c.ep === 'notes/create' && (c.body.replyId === 'r-legacy-500' || c.body.renoteId === 'r-legacy-500')),
			false,
		);

		// 1e. extra.visibility 未保存のレガシーレコードで notes/show が 404 -> 自動削除
		noteShowErrorMap.set('r-legacy-404', 404);
		repos.reminders.upsert({
			id: 'r-legacy-404',
			userId: 'u1',
			noteId: 'r-legacy-404',
			isChat: false,
			thing: 'レガシー404',
			quoteId: null,
			notifyAt: clock.nowMs(),
			times: 0,
			createdAt: 1000,
			extra: { scheduled: true },
		});
		await reminderPolicy.onRemindTick('r-legacy-404', capturedCtx);
		assert.equal(repos.reminders.getById('r-legacy-404'), undefined);

		// 2. 61回目忘却(times=60 -> 次回 61 で forget)
		repos.reminders.upsert({
			id: 'r-old',
			userId: 'u1',
			noteId: 'r-old',
			isChat: false,
			thing: '古いタスク',
			quoteId: null,
			notifyAt: clock.nowMs(),
			times: 60,
			createdAt: 1000,
			extra: {},
		});
		await reminderPolicy.onRemindTick('r-old', capturedCtx);
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.text.includes('なに言おうとしたんでしたっけ')));
		assert.equal(repos.reminders.getById('r-old'), undefined);

		// 3. 400(引用元削除)で自動解除
		repos.reminders.upsert({
			id: 'r-del',
			userId: 'u1',
			noteId: 'r-del',
			isChat: false,
			thing: '消えた投稿',
			quoteId: null,
			notifyAt: clock.nowMs(),
			times: 0,
			createdAt: 1000,
			extra: {},
		});
		fail400 = true;
		await reminderPolicy.onRemindTick('r-del', capturedCtx);
		assert.equal(repos.reminders.getById('r-del'), undefined);
		fail400 = false;

		// 4. v1 移行データ互換: v1 で notifyAt を持つリマインダーは scheduled=true として移行され、1回 time で通知して削除される
		const legacyMemory = JSON.stringify({
			collections: [
				{
					name: 'reminds',
					data: [
						{
							id: 'r-mig-sched',
							userId: 'u1',
							isChat: false,
							thing: '移行予定',
							quoteId: null,
							notifyAt: clock.nowMs() + 60_000,
							times: 0,
							createdAt: 1000,
						},
						{
							id: 'r-mig-daily',
							userId: 'u1',
							isChat: false,
							thing: '移行毎日',
							quoteId: null,
							notifyAt: null,
							times: 1,
							createdAt: 1000,
						},
					],
				},
			],
		});
		const migDb = openDatabase({ filePath: ':memory:' });
		try {
			migrateFromLegacy(migDb, { memoryJsonText: legacyMemory, nowMs: clock.nowMs() });
			const migRepos = createRepositories(migDb);
			const schedRec = migRepos.reminders.getById('r-mig-sched');
			const dailyRec = migRepos.reminders.getById('r-mig-daily');
			assert.equal(schedRec?.extra?.scheduled, true);
			assert.equal(dailyRec?.extra?.scheduled, undefined);

			// 移行済み日時指定レコードを発火させると time セリフで1回通知して削除される
			repos.reminders.upsert(schedRec);
			const postsBefore = apiCalls.filter((c) => c.ep === 'notes/create').length;
			await reminderPolicy.onRemindTick('r-mig-sched', capturedCtx);
			const newPosts = apiCalls.filter((c) => c.ep === 'notes/create').slice(postsBefore);
			assert.equal(newPosts.length, 1);
			assert.ok(newPosts[0].body.text.includes('時間ですよ！'));
			assert.equal(repos.reminders.getById('r-mig-sched'), undefined);

			// 5. 日時指定リマインダーの一時エラー(500): 最大3回リトライ後に安全削除される
			repos.reminders.upsert({
				id: 'r-retry',
				userId: 'u1',
				noteId: 'r-retry',
				isChat: false,
				thing: '一時エラー予定',
				quoteId: null,
				notifyAt: clock.nowMs(),
				times: 0,
				createdAt: 1000,
				extra: { scheduled: true },
			});
			fail500 = true;
			for (let attempt = 1; attempt <= 3; attempt++) {
				await reminderPolicy.onRemindTick('r-retry', capturedCtx);
				assert.equal(repos.reminders.getById('r-retry')?.extra?.retryCount, attempt);
			}
			// 4回目失敗で上限超過 -> 自動削除
			await reminderPolicy.onRemindTick('r-retry', capturedCtx);
			assert.equal(repos.reminders.getById('r-retry'), undefined);
			fail500 = false;
		} finally {
			migDb.close();
		}
	} finally {
		await runtime.stop();
		db.close();
	}
});

test('game-ext & poll-ext: kazutori 15分・5分/1分リマインド・8-23時自動開催・poll 2割最近覚えた言葉＆リマインド遅延スキップ', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T10:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const { factory } = createFakeWsFactory();

	for (const kw of ['ラーメン', 'カレー', 'うどん', 'そば']) {
		repos.keywords.insertKeyword({ keyword: kw, kind: 'common', learnedAt: 1000 });
	}

	const apiCalls = [];
	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'notes/create') return { createdNote: { id: `p-${apiCalls.length}` } };
			return {};
		},
		async upload() {
			return { id: 'f1' };
		},
	};
	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} });
	const gameExt = createGameExtension({ rng: () => 0.01, autoStartIntervalMs: 3_600_000 });
	const { pollPolicy } = createPollExtension();

	let capturedCtx;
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
			notingEnabled: false,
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
		extensions: {
			kazutoriPolicy: gameExt.kazutoriPolicy,
			reversiPolicy: gameExt.reversiPolicy,
			onGameWin: gameExt.onGameWin,
			pollPolicy,
			registerExtraJobs: (ctx) => {
				capturedCtx = ctx;
			},
		},
	});

	runtime.registerModules([
		createKazutoriModule({ crawlIntervalMs: 60_000 }),
		createPollModule({ intervalMs: 3_600_000 }),
	]);
	runtime.start({
		stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['kazutori', 'poll'] },
		passiveOnly: [],
	});

	try {
		// 1. kazutori 自動開催(10時・5%当選) -> 残り5分純粋RN -> 残り1分引用RN
		const started = await gameExt.tryAutoStartKazutori(capturedCtx, () => 0.01);
		assert.equal(started, true);
		const active = repos.gameSessions.listByType('kazutori', 'active')[0];
		assert.ok(active);

		// 10分経過(残り5分)
		await gameExt.kazutoriPolicy.onCrawlTick(active, 10 * 60 * 1000, capturedCtx);
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.renoteId === active.id && c.body.text === undefined));

		// 14分経過(残り1分)
		await gameExt.kazutoriPolicy.onCrawlTick(active, 14 * 60 * 1000, capturedCtx);
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.renoteId === active.id && c.body.text === 'あと1分ですよ！'));

		// 2. poll-ext: 2割「最近覚えた言葉」アンケート & リマインド(通常 + 遅延スキップ)
		const extraPoll = await pollPolicy.buildExtraPoll(capturedCtx, () => 0.05);
		assert.equal(extraPoll?.title, '最近覚えた言葉');
		assert.equal(extraPoll?.choices.length, 4);

		const nowMs = clock.nowMs();
		// 期限前: 5分リマインド送信
		const h5 = await pollPolicy.onTimeout({ kind: 'remind5m', noteId: 'poll-1', endsAt: nowMs + 5 * 60_000 }, capturedCtx);
		assert.equal(h5, true);
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.renoteId === 'poll-1'));

		// 遅延発火(endsAt 超過): スキップして true
		const countBefore = apiCalls.length;
		const hLate = await pollPolicy.onTimeout({ kind: 'remind1m', noteId: 'poll-2', endsAt: nowMs - 1000 }, capturedCtx);
		assert.equal(hLate, true);
		assert.equal(apiCalls.length, countBefore);
	} finally {
		await runtime.stop();
		db.close();
	}
});

test('misc-ext: check-custom-emojis 20件CW分割＆権限エラー通知・emoji-react 30分キャッシュ照合＆2種キャンセル・時刻上書き', async () => {
	assert.equal(splitEmojis([1, 2, 3, 4, 5], 2, 1000, (_, c) => c.join(',')).length, 3);

	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T08:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const { factory } = createFakeWsFactory();

	const apiCalls = [];
	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'users/show') return { id: 'u-master', username: 'master', host: null };
			if (ep === 'notes/create') return { createdNote: { id: `p-${apiCalls.length}` } };
			if (ep === 'chat/messages/create-to-user') return { id: `c-${apiCalls.length}` };
			return {};
		},
		async upload() {
			return { id: 'f1' };
		},
	};
	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} });
	const miscExt = createMiscExtension({ postIntervalMs: 0 });
	assert.deepEqual(miscExt.scheduleOverrides, {
		'chart.daily-notes': 22,
		'maze.daily': 20,
		'check-custom-emojis.daily': 8,
	});

	const emojiCatalog = new CustomEmojiCatalogService({
		clock,
		fetchEmojis: async () => [
			{ name: 'CatHappy', aliases: [], isSensitive: false },
			{ name: 'DogRun', aliases: [], isSensitive: false },
		],
	});

	let capturedCtx;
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
			keywordEnabled: false,
			chartEnabled: false,
			reversiEnabled: false,
			serverMonitoring: false,
			checkEmojisEnabled: true,
			notingEnabled: false,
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
		emojiCatalog,
		sleepFn: async () => {},
		refreshUserOnMessage: false,
		extensions: {
			checkEmojisPolicy: miscExt.checkEmojisPolicy,
			emojiReactPolicy: miscExt.emojiReactPolicy,
			scheduleOverrides: miscExt.scheduleOverrides,
			registerExtraJobs: (ctx) => {
				capturedCtx = ctx;
			},
		},
	});

	runtime.registerModules([
		createCheckCustomEmojisModule({ sleepFn: async () => {} }),
		createEmojiReactModule({ reactDelayMs: 0 }),
	]);
	runtime.start({
		stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['check-custom-emojis'] },
		passiveOnly: ['emoji-react'],
	});

	try {
		// 1. 25件の絵文字 -> 20件+5件の2ノートに CW ページ表記＆返信チェーン分割
		const emojis25 = Array.from({ length: 25 }, (_, i) => ({ id: `e${i}`, name: `emoji_${i}` }));
		await miscExt.checkEmojisPolicy.postNewEmojis(emojis25, capturedCtx, { hasMore: true });
		const notePosts = apiCalls.filter((c) => c.ep === 'notes/create');
		assert.equal(notePosts.length, 2);
		assert.ok(notePosts[0].body.cw.includes('(1/2)'));
		assert.ok(notePosts[0].body.text.includes('続きは次の回に'));
		assert.ok(notePosts[0].body.text.includes('#AddCustomEmojis'));
		assert.ok(notePosts[1].body.cw.includes('(2/2)'));
		assert.ok(notePosts[1].body.replyId);

		// 2. 403 権限エラー -> 定期実行時はマスターへチャット通知
		await miscExt.checkEmojisPolicy.onPermissionError(
			new MisskeyApiError(403, 'admin/emoji/list', 'forbidden'),
			capturedCtx,
		);
		assert.ok(apiCalls.some((c) => c.ep === 'chat/messages/create-to-user' && c.body.text.includes('read:admin:emoji')));

		// 3. emoji-react: 実在絵文字1種(大文字小文字正規化)・2種キャンセル・未登録無視・ぴざ(:meow_pizza:)・blur無視
		const baseNote = { id: 'n1', userId: 'u1', cw: null, reply: null };
		assert.equal(
			await miscExt.emojiReactPolicy.resolveReaction({ ...baseNote, text: 'やった :cathappy:' }, null, capturedCtx),
			':CatHappy:',
		);
		assert.equal(
			await miscExt.emojiReactPolicy.resolveReaction({ ...baseNote, text: ':CatHappy: :DogRun:' }, null, capturedCtx),
			null,
		);
		assert.equal(
			await miscExt.emojiReactPolicy.resolveReaction({ ...baseNote, text: ':unknown_xyz:' }, null, capturedCtx),
			null,
		);
		assert.equal(
			await miscExt.emojiReactPolicy.resolveReaction({ ...baseNote, text: 'ぴざ食べたい' }, null, capturedCtx),
			':meow_pizza:',
		);
		assert.equal(
			await miscExt.emojiReactPolicy.resolveReaction({ ...baseNote, text: '$[blur ぴざ]' }, null, capturedCtx),
			null,
		);
		// 4. じゃんけん絵文字は未登録 :xxx: と共存しても immediate: true を返す
		assert.deepEqual(
			await miscExt.emojiReactPolicy.resolveReaction({ ...baseNote, text: ':unknown: ✊' }, null, capturedCtx),
			{ reaction: '🖐', immediate: true },
		);

		// 5. 1ページ目の msg.reply() が undefined の場合は例外で中断する
		await assert.rejects(
			() =>
				miscExt.checkEmojisPolicy.postNewEmojis(emojis25, capturedCtx, {
					hasMore: false,
					msg: { isChat: false, visibility: 'public', userId: 'u1', reply: async () => undefined },
				}),
			/Failed to send first custom emoji check reply/,
		);
	} finally {
		await runtime.stop();
		db.close();
	}
});

test('game-ext v1 互換回帰: parseStrength 後勝ち順(接待含む) & onGameWin リバーシ二重加算抑止', () => {
	const gameExt = createGameExtension();
	const makeMsg = (text) => ({
		includes: (words) => words.some((w) => text.includes(w)),
	});
	assert.equal(gameExt.reversiPolicy.parseStrength(makeMsg('接待リバーシ'), null), 0);
	assert.equal(gameExt.reversiPolicy.parseStrength(makeMsg('かんたんなリバーシ'), null), 2);
	assert.equal(gameExt.reversiPolicy.parseStrength(makeMsg('ふつうのリバーシ'), null), 3);
	assert.equal(gameExt.reversiPolicy.parseStrength(makeMsg('つよいリバーシ'), null), 4);
	assert.equal(gameExt.reversiPolicy.parseStrength(makeMsg('藍の本気でリバーシ'), null), 5);
	// 後勝ち順: 接待と難しいが両方含まれる場合は 4
	assert.equal(gameExt.reversiPolicy.parseStrength(makeMsg('接待だけど難しいリバーシ'), null), 4);
	// 該当語なしは undefined(既存の保存値を消さない)
	assert.equal(gameExt.reversiPolicy.parseStrength(makeMsg('リバーシしよう'), null), undefined);

	// onGameWin は reversi では親愛度を加算しない
	let incCalled = 0;
	gameExt.onGameWin({ game: 'reversi', userId: 'u1', friend: { incLoveOncePerDay: () => { incCalled++; } } }, null);
	assert.equal(incCalled, 0);
	gameExt.onGameWin({ game: 'kazutori', userId: 'u1', friend: { incLoveOncePerDay: () => { incCalled++; } } }, null);
	assert.equal(incCalled, 1);

	// 対局開始セリフの強さ表記(日本語ラベル)
	assert.ok(extSerifs.reversi.started('Alice', 0).includes('(強さ:接待)'));
	assert.ok(extSerifs.reversi.started('Alice', 2).includes('(強さ:やさしい)'));
	assert.ok(extSerifs.reversi.started('Alice', 3).includes('(強さ:ふつう)'));
	assert.ok(extSerifs.reversi.started('Alice', 4).includes('(強さ:つよい)'));
	assert.ok(extSerifs.reversi.started('Alice', 5).includes('(強さ:藍の本気)'));
});
