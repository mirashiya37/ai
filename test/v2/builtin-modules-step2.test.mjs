import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
	createMfmService,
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
import { AiRuntime, FriendHandle } from '../../built/builtin/runtime/index.js';
import { createTalkModule } from '../../built/builtin/modules/talk/index.js';
import { createBirthdayModule } from '../../built/builtin/modules/birthday/index.js';
import { createValentineModule } from '../../built/builtin/modules/valentine/index.js';
import { createTimerModule } from '../../built/builtin/modules/timer/index.js';
import { createReminderModule } from '../../built/builtin/modules/reminder/index.js';
import { createNotingModule } from '../../built/builtin/modules/noting/index.js';
import { createPollModule } from '../../built/builtin/modules/poll/index.js';

function createHarness(options = {}) {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(options.nowMs ?? Date.parse('2026-12-22T12:00:00+09:00'));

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
				if (options.onNotesCreate) {
					const custom = options.onNotesCreate(body);
					if (custom) return custom;
				}
				return new Response(
					JSON.stringify({ createdNote: { id: `bot-note-${noteSeq++}`, text: body.text ?? null } }),
					{ status: 200 },
				);
			}
			if (endpoint === 'notes/show' && options.onNotesShow) {
				const res = options.onNotesShow(body);
				if (res instanceof Response) return res;
				return new Response(JSON.stringify(res), { status: 200 });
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
			notingEnabled: options.notingEnabled ?? true,
			chartEnabled: true,
			keywordEnabled: false,
			reversiEnabled: false,
			serverMonitoring: false,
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
		extensions: options.extensions,
		sleepFn: async () => {},
		refreshUserOnMessage: false,
	});

	const sendMention = async (id, text, extra = {}) => {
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
						id,
						createdAt: '2026-12-22T03:00:00.000Z',
						userId: extra.userId ?? 'u1',
						user: extra.user ?? { id: 'u1', name: 'Alice', username: 'alice', host: null },
						text,
						cw: null,
						visibility: extra.visibility ?? 'public',
						replyId: extra.replyId ?? null,
						renoteId: extra.renoteId ?? null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
	};

	const sendChat = async (id, text, extra = {}) => {
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'newChatMessage',
					body: {
						id,
						createdAt: '2026-12-22T03:00:00.000Z',
						fromUserId: extra.userId ?? 'u1',
						fromUser: extra.user ?? { id: 'u1', name: 'Alice', username: 'alice', host: null },
						text,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
	};

	return { runtime, repos, clock, scheduler, apiCalls, sendMention, sendChat };
}

test('talk: 挨拶(1日1回親愛度UP)・erait MFM無害化・hugクールダウン・ponkotu減愛・talkReactions拡張', async () => {
	const h = createHarness({
		extensions: {
			talkReactions: [
				(msg) => {
					if (msg.includes(['カスタム反応'])) {
						void msg.reply('拡張から応答しました');
						return true;
					}
					return false;
				},
			],
		},
	});
	try {
		h.runtime.registerModule(createTalkModule({ rng: () => 0 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: ['talk'], POST_TALK_FEATURE: [] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		// 挨拶: 初回は親愛度+1、同日2回目は上がらない
		await h.sendMention('t1', '@ai こんにちは');
		assert.equal(h.repos.friends.getByUserId('u1').love, 1);
		await h.sendMention('t2', '@ai こんばんは');
		assert.equal(h.repos.friends.getByUserId('u1').love, 1);

		// erait: ユーザー入力中の MFM (@mention) が無害化される
		await h.sendMention('t3', '@ai @evil 頑張ったから褒めて');
		const eraitCall = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.replyId === 't3');
		assert.ok(eraitCall);
		assert.ok(!eraitCall.body.text.includes('@evil '));

		// erait (A5): 「〜だから褒めて」は erait.specify2（「〜でえらい」）を使う
		await h.sendMention('t3b', '@ai 元気だから褒めて');
		const erait2Call = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.replyId === 't3b');
		assert.ok(erait2Call);
		assert.ok(erait2Call.body.text.includes('元気でえらい'));
		assert.ok(!erait2Call.body.text.includes('元気てえらい'));

		// hug: 1分以内の2回目は返信しない
		await h.sendMention('t4', '@ai ぎゅ');
		await h.sendMention('t5', '@ai ぎゅ');
		assert.equal(h.apiCalls.filter((c) => c.endpoint === 'notes/create' && c.body.replyId === 't4').length, 1);
		assert.equal(h.apiCalls.filter((c) => c.endpoint === 'notes/create' && c.body.replyId === 't5').length, 0);

		// ponkotu: 減愛 + angry リアクション
		await h.sendMention('t6', '@ai ぽんこつ');
		assert.equal(h.repos.friends.getByUserId('u1').love, 0);
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 't6' && c.body.reaction === 'angry'));

		// 拡張 talkReactions
		await h.sendMention('t7', '@ai カスタム反応テスト');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text === '拡張から応答しました'));
	} finally {
		await h.runtime.stop();
	}
});

test('birthday & valentine: 条件判定と旧日付キー互換(重複防止)', async () => {
	const h = createHarness({ nowMs: Date.parse('2026-02-14T10:00:00+09:00') });
	try {
		const fDeps = { friends: h.repos.friends, clock: h.clock };
		const bdayFriend = FriendHandle.getOrCreate(
			{ id: 'u-bday', name: 'B', username: 'bday', host: null, birthday: '1999-02-14' },
			fDeps,
		);
		bdayFriend.doc.love = 6;
		bdayFriend.save();

		// 旧 Y-M0-D ('2026-1-14') で既にチョコ受取済みのユーザー
		const alreadyChoco = FriendHandle.getOrCreate(
			{ id: 'u-old', name: 'O', username: 'old', host: null, birthday: null },
			fDeps,
		);
		alreadyChoco.doc.love = 10;
		alreadyChoco.doc.perModulesData = { valentine: { lastChocolated: '2026-1-14' } };
		alreadyChoco.save();

		// 親愛度不足(2)のユーザー
		const lowLove = FriendHandle.getOrCreate(
			{ id: 'u-low', name: 'L', username: 'low', host: null, birthday: '2000-02-14' },
			fDeps,
		);
		lowLove.doc.love = 2;
		lowLove.save();

		h.runtime.registerModules([
			createBirthdayModule({ crawlIntervalMs: 15 }),
			createValentineModule({ crawlIntervalMs: 15 }),
		]);
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: [] },
			passiveOnly: ['birthday', 'valentine'],
		});
		await new Promise((r) => setTimeout(r, 30));

		const chats = h.apiCalls.filter((c) => c.endpoint === 'chat/messages/create-to-user');
		// u-bday は誕生日 + バレンタインの2通、u-old と u-low は0通
		assert.equal(chats.filter((c) => c.body.toUserId === 'u-bday').length, 2);
		assert.equal(chats.filter((c) => c.body.toUserId === 'u-old').length, 0);
		assert.equal(chats.filter((c) => c.body.toUserId === 'u-low').length, 0);
		assert.equal(
			h.repos.friends.getByUserId('u-bday').perModulesData.birthday.lastBirthdayChecked,
			'2026-02-14',
		);

		// 翌年 2027-02-14 に進めると、誕生日とバレンタインが再び1通ずつ届く(年またぎ修正)
		h.clock.setMs(Date.parse('2027-02-14T10:00:00+09:00'));
		await new Promise((r) => setTimeout(r, 40));
		const chatsNextYear = h.apiCalls.filter((c) => c.endpoint === 'chat/messages/create-to-user');
		assert.equal(chatsNextYear.filter((c) => c.body.toUserId === 'u-bday').length, 4);
		assert.equal(
			h.repos.friends.getByUserId('u-bday').perModulesData.birthday.lastBirthdayChecked,
			'2027-02-14',
		);
	} finally {
		await h.runtime.stop();
	}
});

test('timer & reminder: タイマー通知(unixtime修正) + リマインダー登録/一覧/催促/完了', async () => {
	const now = Date.parse('2026-12-22T12:00:00+09:00');
	const showResponses = new Map();
	const h = createHarness({
		nowMs: now,
		onNotesShow: (body) => showResponses.get(body.noteId) ?? {},
	});
	try {
		h.runtime.registerModules([createTimerModule(), createReminderModule()]);
		h.runtime.start({
			stages: {
				SYSTEM_MASTER: [],
				PRE_TALK_FEATURE: ['reminder'],
				NATURAL_TALK: [],
				POST_TALK_FEATURE: ['timer'],
			},
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		// timer: 5分 -> $[unixtime ...] 付きで返信 & 5分後に通知
		await h.sendMention('tm1', '@ai 5分タイマー');
		const expectedUnix = Math.floor((now + 5 * 60 * 1000) / 1000);
		assert.ok(
			h.apiCalls.some(
				(c) => c.endpoint === 'notes/create' && c.body.replyId === 'tm1' && c.body.text.includes(`$[unixtime ${expectedUnix}]`),
			),
		);
		h.clock.advanceMs(5 * 60 * 1000 + 100);
		await h.scheduler.tickTimers();
		assert.ok(
			h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'tm1' && c.body.text.includes('5分経ちましたよ')),
		);

		// reminder: フォロワー限定は拒否
		await h.sendMention('rm0', '@ai remind 秘密のタスク', { visibility: 'followers' });
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 'rm0' && c.body.reaction === '🆖'));

		// reminder: 空白入り本文が切れずにそのまま登録される(upstream 不具合修正)
		await h.sendMention('rm1', '@ai remind 牛乳 を買う');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 'rm1' && c.body.reaction === '🆗'));
		assert.equal(h.repos.reminders.getById('rm1').thing, '牛乳 を買う');

		await h.sendMention('rm-list', '@ai reminds');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'rm-list' && c.body.text.includes('牛乳 を買う')));

		h.clock.advanceMs(12 * 60 * 60 * 1000 + 100);
		await h.scheduler.tickTimers();
		const notifyNote = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.renoteId === 'rm1');
		assert.ok(notifyNote);

		// 他人が返信しても消えない
		await h.sendMention('rm-other', '@ai やった', {
			userId: 'u2',
			user: { id: 'u2', name: 'Bob', username: 'bob', host: null },
			replyId: 'rm1',
		});
		assert.ok(h.repos.reminders.getById('rm1'));

		// 本人が「やった」で削除
		await h.sendMention('rm-done', '@ai やった', { replyId: 'rm1' });
		assert.equal(h.repos.reminders.getById('rm1'), undefined);

		// reminder: DM(specified) 登録分は renoteId なしで replyId + specified + visibleUserIds で通知される
		await h.sendMention('rm-dm', '@ai remind 秘密の約束', { visibility: 'specified' });
		h.clock.advanceMs(12 * 60 * 60 * 1000 + 100);
		await h.scheduler.tickTimers();
		const dmNotify = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.replyId === 'rm-dm');
		assert.ok(dmNotify);
		assert.equal(dmNotify.body.renoteId, undefined);
		assert.equal(dmNotify.body.visibility, 'specified');
		assert.deepEqual(dmNotify.body.visibleUserIds, ['u1']);

		// timer: DM(specified) / フォロワー限定(followers) 登録分は specified + visibleUserIds で通知される
		await h.sendMention('tm-dm', '@ai 1分タイマー', { visibility: 'specified' });
		await h.sendMention('tm-fol', '@ai 1分タイマー', { visibility: 'followers' });
		h.clock.advanceMs(60 * 1000 + 100);
		await h.scheduler.tickTimers();
		const tmDmNotify = h.apiCalls.filter((c) => c.endpoint === 'notes/create' && c.body.replyId === 'tm-dm');
		const tmFolNotify = h.apiCalls.filter((c) => c.endpoint === 'notes/create' && c.body.replyId === 'tm-fol');
		assert.ok(tmDmNotify.some((c) => c.body.visibility === 'specified' && c.body.visibleUserIds?.[0] === 'u1'));
		assert.ok(tmFolNotify.some((c) => c.body.visibility === 'specified' && c.body.visibleUserIds?.[0] === 'u1'));

		// reminder: home 登録分は visibility: 'home' を維持する
		await h.sendMention('rm-home', '@ai remind ホーム用タスク', { visibility: 'home' });
		h.clock.advanceMs(12 * 60 * 60 * 1000 + 100);
		await h.scheduler.tickTimers();
		const homeNotify = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.renoteId === 'rm-home');
		assert.ok(homeNotify);
		assert.equal(homeNotify.body.visibility, 'home');

		// reminder: visibility 未保存レガシーの notes/show 500 -> 投稿せず削除せず再スケジュール
		showResponses.set('rm-leg-500', new Response('error', { status: 500 }));
		h.repos.reminders.upsert({
			id: 'rm-leg-500',
			userId: 'u1',
			noteId: 'rm-leg-500',
			isChat: false,
			thing: 'レガシー500',
			quoteId: null,
			notifyAt: h.clock.nowMs(),
			times: 0,
			createdAt: h.clock.nowMs(),
			extra: {},
		});
		h.repos.timers.upsert({
			id: 'tm-rm-leg-500',
			module: 'reminder',
			fireAt: h.clock.nowMs() - 10,
			payload: { id: 'rm-leg-500' },
			createdAt: h.clock.nowMs(),
		});
		await h.scheduler.tickTimers();
		assert.equal(h.repos.reminders.getById('rm-leg-500')?.times, 1);
		assert.equal(
			h.apiCalls.some((c) => c.endpoint === 'notes/create' && (c.body.renoteId === 'rm-leg-500' || c.body.replyId === 'rm-leg-500')),
			false,
		);

		// reminder: visibility 未保存レガシーの notes/show 404 -> 自動削除
		showResponses.set('rm-leg-404', new Response('not found', { status: 404 }));
		h.repos.reminders.upsert({
			id: 'rm-leg-404',
			userId: 'u1',
			noteId: 'rm-leg-404',
			isChat: false,
			thing: 'レガシー404',
			quoteId: null,
			notifyAt: h.clock.nowMs(),
			times: 0,
			createdAt: h.clock.nowMs(),
			extra: {},
		});
		h.repos.timers.upsert({
			id: 'tm-rm-leg-404',
			module: 'reminder',
			fireAt: h.clock.nowMs() - 10,
			payload: { id: 'rm-leg-404' },
			createdAt: h.clock.nowMs(),
		});
		await h.scheduler.tickTimers();
		assert.equal(h.repos.reminders.getById('rm-leg-404'), undefined);

		// timer: visibility 未保存レガシーの notes/show 500 -> specified + visibleUserIds へ倒す
		showResponses.set('tm-leg-500', new Response('error', { status: 500 }));
		h.repos.timers.upsert({
			id: 'tm-leg-500-timer',
			module: 'timer',
			fireAt: h.clock.nowMs() - 10,
			payload: { isChat: false, msgId: 'tm-leg-500', userId: 'u1', time: '1分' },
			createdAt: h.clock.nowMs(),
		});
		await h.scheduler.tickTimers();
		const tmLeg500 = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.replyId === 'tm-leg-500');
		assert.ok(tmLeg500);
		assert.equal(tmLeg500.body.visibility, 'specified');
		assert.deepEqual(tmLeg500.body.visibleUserIds, ['u1']);
	} finally {
		await h.runtime.stop();
	}
});

test('noting & poll: 確率4%既定・itemProvider差し替え・マスター限定 /poll と結果発表', async () => {
	const h = createHarness({
		extensions: {
			itemProvider: () => 'カスタム語句アイテム',
		},
		onNotesShow: () => ({
			id: 'bot-note-1',
			poll: {
				choices: [
					{ text: '選択肢A', votes: 3 },
					{ text: '選択肢B', votes: 1 },
				],
			},
		}),
	});
	try {
		h.runtime.registerModules([
			createNotingModule({ intervalMs: 20, rng: () => 0.03 }),
			createPollModule({ intervalMs: 60_000, durationMs: 10_000, rng: () => 0 }),
		]);
		h.runtime.start({
			stages: {
				SYSTEM_MASTER: [],
				PRE_TALK_FEATURE: [],
				NATURAL_TALK: [],
				POST_TALK_FEATURE: ['poll'],
			},
			passiveOnly: ['noting'],
		});
		await new Promise((r) => setTimeout(r, 40));

		// noting が 0.03 < 0.04 で投稿している
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && !c.body.poll));

		// 非マスターの /poll は無視
		await h.sendMention('p0', '@ai /poll', {
			userId: 'u1',
			user: { id: 'u1', name: 'Alice', username: 'alice', host: null },
		});
		assert.equal(h.apiCalls.filter((c) => c.endpoint === 'notes/create' && c.body.poll).length, 0);

		// マスターの /poll は itemProvider を使って投稿 & 終了後に結果発表
		await h.sendMention('p1', '@ai /poll', {
			userId: 'u-master',
			user: { id: 'u-master', name: 'Master', username: 'masteruser', host: null },
		});
		const pollCall = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.poll);
		assert.ok(pollCall);
		assert.equal(pollCall.body.poll.choices[0], 'カスタム語句アイテム');

		h.clock.advanceMs(15_000);
		await h.scheduler.tickTimers();
		assert.ok(
			h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text?.includes('結果は3票の「選択肢A」でした！')),
		);
	} finally {
		await h.runtime.stop();
	}
});

test('Step 2-2 追加境界ケース: チャット経路(timer/reminder)・キャンセル・400削除・poll同票/0票/重複回避・noting無効・非バレンタイン日', async () => {
	let pollShowMode = 'tie';
	let failRenote400 = false;
	const h = createHarness({
		nowMs: Date.parse('2026-02-15T10:00:00+09:00'), // 2月14日ではない
		notingEnabled: false,
		extensions: {
			itemProvider: (() => {
				let n = 0;
				const pool = ['重複候補', '重複候補', '候補2', '候補3', '候補4'];
				return () => pool[n++ % pool.length];
			})(),
		},
		onNotesCreate: (body) => {
			if (failRenote400 && body.renoteId === 'rm-400') {
				return new Response(JSON.stringify({ error: { code: 'NO_SUCH_NOTE' } }), { status: 400 });
			}
			if (body.renoteId === 'rm-500') {
				return new Response(JSON.stringify({ error: { code: 'INTERNAL' } }), { status: 500 });
			}
			return null;
		},
		onNotesShow: () =>
			pollShowMode === 'tie'
				? {
						id: 'p-tie',
						poll: {
							choices: [
								{ text: '候補A', votes: 2 },
								{ text: '候補B', votes: 2 },
							],
						},
					}
				: {
						id: 'p-zero',
						poll: {
							choices: [
								{ text: '候補A', votes: 0 },
								{ text: '候補B', votes: 0 },
							],
						},
					},
	});
	try {
		const fDeps = { friends: h.repos.friends, clock: h.clock };
		const chocoTarget = FriendHandle.getOrCreate({ id: 'u-v', name: 'V', username: 'v', host: null }, fDeps);
		chocoTarget.doc.love = 10;
		chocoTarget.save();

		h.runtime.registerModules([
			createValentineModule({ crawlIntervalMs: 60_000 }),
			createNotingModule({ intervalMs: 15, rng: () => 0 }),
			createTimerModule(),
			createReminderModule(),
			createPollModule({ intervalMs: 60_000, durationMs: 10_000, rng: () => 0 }),
		]);
		h.runtime.start({
			stages: {
				SYSTEM_MASTER: [],
				PRE_TALK_FEATURE: ['reminder'],
				NATURAL_TALK: [],
				POST_TALK_FEATURE: ['timer', 'poll'],
			},
			passiveOnly: ['valentine', 'noting'],
		});
		await new Promise((r) => setTimeout(r, 35));

		// 2月15日なので valentine 送信なし、notingEnabled=false なので noting 投稿なし
		assert.equal(h.apiCalls.filter((c) => c.endpoint === 'chat/messages/create-to-user').length, 0);
		assert.equal(h.apiCalls.filter((c) => c.endpoint === 'notes/create').length, 0);

		// timer チャット経路
		await h.sendChat('c-tm1', '3秒');
		h.clock.advanceMs(3_500);
		await h.scheduler.tickTimers();
		assert.ok(
			h.apiCalls.some(
				(c) => c.endpoint === 'chat/messages/create-to-user' && c.body.text?.includes('3秒経ちましたよ'),
			),
		);

		// reminder チャット経路 -> 複数登録後に無関係発言で全待ち受け解除(古い件の誤完了を防ぐ)
		await h.sendChat('c-rm-a', 'remind タスクA');
		h.clock.advanceMs(100);
		await h.sendChat('c-rm-b', 'remind タスクB');
		await h.sendChat('c-rm-other', 'こんにちは');
		assert.equal(h.repos.contexts.findByChatUser('u1'), undefined);
		await h.sendChat('c-rm-yatta', 'やった');
		assert.ok(h.repos.reminders.getById('c-rm-a'));
		assert.ok(h.repos.reminders.getById('c-rm-b'));

		// 複数件登録時は最新(DESC)の件が操作対象になる
		await h.sendChat('c-rm-old', 'remind 古いタスク');
		h.clock.advanceMs(100);
		await h.sendChat('c-rm-new', 'remind 新しいタスク');
		await h.sendChat('c-rm-yes', 'はい、終わりました');
		assert.ok(h.repos.reminders.getById('c-rm-old'));
		assert.equal(h.repos.reminders.getById('c-rm-new'), undefined);

		// リモート形式のメンション(@ai@host はい)でもノートのリマインダーを完了できる
		await h.sendMention('rm-remote-yes', '@ai remind リモートテスト');
		await h.sendMention('rm-remote-reply', '@ai@example.test はい', { replyId: 'rm-remote-yes' });
		assert.equal(h.repos.reminders.getById('rm-remote-yes'), undefined);

		await h.sendChat('c-rm1', 'remind チャット用タスク');
		assert.ok(h.repos.reminders.getById('c-rm1'));
		await h.sendChat('c-rm2', 'キャンセル');
		assert.equal(h.repos.reminders.getById('c-rm1'), undefined);

		// reminder 投稿が 400 (削除済みノート) で自動削除される
		await h.sendMention('rm-400', '@ai remind 消される投稿');
		failRenote400 = true;
		h.clock.advanceMs(12 * 60 * 60 * 1000 + 100);
		await h.scheduler.tickTimers();
		assert.equal(h.repos.reminders.getById('rm-400'), undefined);

		// reminder 投稿が 500 (一時エラー) のときはレコード削除されず次回タイマーが再スケジュールされる
		await h.sendMention('rm-500', '@ai remind 一時エラーテスト');
		const beforeTimers = h.repos.timers.listAll().filter((t) => t.module === 'reminder').length;
		h.clock.advanceMs(12 * 60 * 60 * 1000 + 100);
		await h.scheduler.tickTimers();
		assert.ok(h.repos.reminders.getById('rm-500'));
		const afterTimers = h.repos.timers.listAll().filter((t) => t.module === 'reminder').length;
		assert.equal(afterTimers, beforeTimers);

		// poll: 重複選択肢が排除されて4択すべてユニーク & 同票・0票分岐
		await h.sendMention('p-master', '@ai /poll', {
			userId: 'u-master',
			user: { id: 'u-master', name: 'Master', username: 'masteruser', host: null },
		});
		const pollCall = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.poll);
		assert.ok(pollCall);
		assert.equal(new Set(pollCall.body.poll.choices).size, pollCall.body.poll.choices.length);

		// 同票結果
		h.clock.advanceMs(15_000);
		await h.scheduler.tickTimers();
		assert.ok(
			h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text?.includes('「候補A」と「候補B」')),
		);

		// 0票結果
		pollShowMode = 'zero';
		h.scheduler.schedulePersistentTimer('poll', 1_000, { title: 'テスト', noteId: 'p-zero' });
		h.clock.advanceMs(2_000);
		await h.scheduler.tickTimers();
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text === '投票はありませんでした'));
	} finally {
		await h.runtime.stop();
	}
});
