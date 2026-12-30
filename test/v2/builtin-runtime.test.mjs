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
import {
	AiRuntime,
	BuiltinMessage,
	byLove,
	choosePool,
	FriendHandle,
	includes,
	isLeadingMentionTo,
	isMaster,
	isSameJstDay,
	notifyMaster,
	or,
	replyWithMention,
	stripLeadingMention,
	withMention,
} from '../../built/builtin/runtime/index.js';
import { genItem } from '../../built/builtin/vocabulary.js';

function createFakeWsFactory() {
	const sockets = [];
	const factory = () => {
		const ws = new EventEmitter();
		ws.readyState = 1;
		ws.sent = [];
		ws.send = (data) => ws.sent.push(JSON.parse(data));
		ws.close = () => {
			ws.readyState = 3;
			ws.emit('close');
		};
		sockets.push(ws);
		queueMicrotask(() => ws.emit('open'));
		return ws;
	};
	return { factory, sockets };
}

function createMinimalConfig() {
	return {
		host: 'https://example.test',
		wsUrl: 'wss://example.test',
		apiUrl: 'https://example.test/api',
		i: 'secret-token',
		master: 'masteruser',
		serverName: 'テスト鯖',
		memoryDir: 'data',
		sudachi: 'sudachipy',
		notingEnabled: true,
		chartEnabled: true,
		keywordEnabled: false,
		reversiEnabled: false,
		serverMonitoring: false,
		checkEmojisEnabled: false,
		aichatRandomTalkEnabled: false,
		aichatRandomTalkProbability: 0.02,
		aichatRandomTalkIntervalMinutes: 720,
		aichatGroundingWithGoogleSearchAlwaysEnabled: false,
	};
}

test('helpers: includes / or / choosePool / isMaster / byLove / isSameJstDay / mention / notifyMaster', async () => {
	assert.equal(includes('ｱｲｳｴｵ', ['あいう']), true);
	assert.equal(or('藍ちゃんおはよー！', ['おはよ']), true);
	assert.equal(or('セーラー', ['セーラー']), true);

	assert.deepEqual(choosePool(['a'], ['b'], 0.6, () => 0.2), ['a']);
	assert.deepEqual(choosePool([], ['b'], 0.6, () => 0.2), ['b']);

	assert.equal(isMaster({ username: 'admin', host: null }, 'admin'), true);
	assert.equal(isMaster({ username: 'admin', host: 'remote.test' }, 'admin'), false);
	assert.equal(isMaster({ username: 'admin', host: null }, undefined), false);

	assert.equal(
		byLove({ love: 6, name: '太郎' }, { normal: 'N', love: (n) => `L:${n}`, hate: 'H' }),
		'L:太郎',
	);
	assert.equal(
		byLove({ love: -3, name: '太郎' }, { normal: 'N', love: 'L', hate: 'H' }),
		'H',
	);

	// 日付互換: slash 形式(Y/M1/D)と ISO 形式(YYYY-MM-DD)
	const clock = new FakeJstClock(Date.parse('2026-10-12T12:00:00+09:00'));
	assert.equal(isSameJstDay('2026-10-12', clock), true);
	assert.equal(isSameJstDay('2026/10/12', clock), true);
	assert.equal(isSameJstDay('2026/10/11', clock), false);
	// slash モードでは 10月12日(新形式) が 11月12日 と衝突しない
	const nov12 = new FakeJstClock(Date.parse('2026-11-12T12:00:00+09:00'));
	assert.equal(isSameJstDay('2026-10-12', nov12, { legacyFormat: 'slash' }), false);
	assert.equal(isSameJstDay('2026-10-12', nov12, { legacyFormat: 'hyphen0' }), true);

	const noteMsg = { isChat: false, user: { username: 'alice', host: 'remote.example' }, reply: async (t) => t };
	assert.equal(withMention(noteMsg, 'hello'), '@alice@remote.example hello');
	assert.equal(await replyWithMention(noteMsg, 'hello'), '@alice@remote.example hello');
	const chatMsg = { isChat: true, user: { username: 'alice', host: null }, reply: async (t) => t };
	assert.equal(withMention(chatMsg, 'hello'), 'hello');

	const sentChats = [];
	const ok = await notifyMaster(
		{
			client: {
				api: async (ep) => (ep === 'users/show' ? { id: 'u-master' } : {}),
			},
			sendChat: async (uid, params) => {
				sentChats.push({ uid, params });
			},
		},
		'masteruser',
		'テスト通知',
	);
	assert.equal(ok, true);
	assert.deepEqual(sentChats, [{ uid: 'u-master', params: { text: 'テスト通知' } }]);
});

test('FriendHandle.getOrCreate / updateUser: userCache に変更がないときは不要 upsert を行わない', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { friends } = createRepositories(db);
		const clock = new FakeJstClock(1000);
		const deps = { friends, clock };
		const user = { id: 'u-cache', username: 'alice', name: 'Alice', host: null, isBot: false };

		const h1 = FriendHandle.getOrCreate(user, deps);
		assert.equal(h1.doc.updatedAt, 1000);

		// 時刻を進めても user 内容が同一なら upsert されず updatedAt が変わらない
		clock.advanceMs(60_000);
		const h2 = FriendHandle.getOrCreate({ ...user }, deps);
		assert.equal(h2.doc.updatedAt, 1000);

		h2.updateUser({ name: 'Alice' });
		assert.equal(h2.doc.updatedAt, 1000);

		// 値が変わったときは更新される
		const h3 = FriendHandle.getOrCreate({ ...user, name: 'Alice2' }, deps);
		assert.equal(h3.doc.updatedAt, 61_000);
		assert.equal(h3.user.name, 'Alice2');
	} finally {
		db.close();
	}
});

test('vocabulary: genItem() は決定的に同じ出力を返す(引き継ぎコード互換)', () => {
	const a = genItem('2026/11/22@user-1');
	const b = genItem('2026/11/22@user-1');
	assert.equal(a, b);
	assert.ok(a.length > 0);
});

test('FriendHandle: 親愛度の1日上限(旧 Y/M1/D 互換)・減算・incLoveOncePerDay・引き継ぎコード', () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { friends } = createRepositories(db);
		const clock = new FakeJstClock(Date.parse('2026-12-22T10:00:00+09:00'));
		const deps = { friends, clock };

		const user = { id: 'u1', name: 'Alice', username: 'alice', host: null };
		const f = FriendHandle.getOrCreate(user, deps);

		// 旧 Y/M1/D 形式で既に2回上がっていた状態を再現
		f.doc.extra.lastLoveIncrementedAt = '2026/12/22';
		f.doc.extra.todayLoveIncrements = 2;
		f.save();

		f.incLove(1); // 合計3 -> OK
		assert.equal(f.love, 1);
		f.incLove(1); // 当日上限3到達 -> 無視
		assert.equal(f.love, 1);

		// 翌日にリセット
		clock.setMs(Date.parse('2026-12-23T00:01:00+09:00'));
		assert.equal(f.incLoveOncePerDay('kazutori', 'lastWonAt'), true);
		assert.equal(f.incLoveOncePerDay('kazutori', 'lastWonAt'), false);
		assert.equal(f.love, 2);

		// 名前設定後、負になると名前を忘れる
		f.updateName('ありすさん');
		assert.equal(f.name, 'ありすさん');
		f.decLove(3);
		assert.equal(f.love, -1);
		assert.equal(f.name, null);

		// 引き継ぎコード生成 & 別ユーザーへの記憶引き継ぎ (reversiStrength 含む・使い捨て)
		f.updateName('ありすちゃん');
		f.updateReversiStrength(4);
		const code = f.generateTransferCode();
		const f2 = FriendHandle.getOrCreate({ id: 'u2', name: 'Alice2', username: 'alice2', host: null }, deps);
		assert.equal(f2.transferMemory('存在しないコード'), false);
		assert.equal(f2.transferMemory(code), true);
		assert.equal(f2.name, 'ありすちゃん');
		assert.equal(f2.reversiStrength, 4);
		// 使用済みコードは再利用できない
		const f3 = FriendHandle.getOrCreate({ id: 'u3', name: 'Alice3', username: 'alice3', host: null }, deps);
		assert.equal(f3.transferMemory(code), false);
		assert.equal(f3.name, null);

		// 24時間超過で期限切れになり、コードが削除される
		const expiredCode = f.generateTransferCode();
		clock.advanceMs(24 * 60 * 60 * 1000 + 1);
		assert.equal(f3.transferMemory(expiredCode), false);
		assert.equal(f3.name, null);
		assert.equal(friends.getByUserId('u1')?.extra.transferCode, undefined);

		// 発行時刻(transferCodeIssuedAt)のない旧コードは無効化され削除される
		const legacyRec = friends.getByUserId('u1');
		legacyRec.extra.transferCode = '旧コード';
		delete legacyRec.extra.transferCodeIssuedAt;
		friends.upsert(legacyRec);
		assert.equal(f3.transferMemory('旧コード'), false);
		assert.equal(f3.name, null);
		assert.equal(friends.getByUserId('u1')?.extra.transferCode, undefined);

		// 競合再現テスト: 同一ユーザーの別ハンドルBが遅れて updateUser しても、ハンドルAの incLove/updateName が消えない
		const handleA = FriendHandle.lookup('u1', deps);
		const handleB = FriendHandle.lookup('u1', deps);
		handleA.updateName('新しい名前');
		handleA.incLove(1);
		const expectedLove = handleA.love;
		handleB.updateUser({ name: 'Alice Updated' });
		assert.equal(handleB.name, '新しい名前');
		assert.equal(handleB.love, expectedLove);
		assert.equal(handleA.user.name, 'Alice Updated');
	} finally {
		db.close();
	}
});

test('BuiltinMessage: extractedText と followers→specified 返信公開範囲マッピング', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { friends } = createRepositories(db);
		const clock = new FakeJstClock(Date.parse('2026-12-22T10:00:00+09:00'));
		const user = { id: 'u1', name: 'Alice', username: 'alice', host: null };
		const friend = FriendHandle.getOrCreate(user, { friends, clock });
		const posted = [];

		const msg = new BuiltinMessage(
			{
				id: 'note-1',
				createdAt: '2026-12-22T01:00:00.000Z',
				userId: 'u1',
				user,
				text: '@ai@example.test ありすって呼んで',
				cw: null,
				visibility: 'followers',
				replyId: null,
				renoteId: null,
			},
			false,
			friend,
			{
				host: 'https://example.test',
				accountUsername: 'ai',
				post: async (p) => {
					posted.push(p);
					return { id: 'reply-1' };
				},
				sendChat: async () => ({}),
				sleepFn: async () => {},
			},
		);

		assert.equal(msg.extractedText, 'ありすって呼んで');
		await msg.reply('了解！');
		assert.equal(posted.length, 1);
		assert.equal(posted[0].visibility, 'specified');
		assert.deepEqual(posted[0].visibleUserIds, ['u1']);

		// reply 時の API エラーは unhandledRejection にせずログ出力して undefined を返す
		const errors = [];
		const failingMsg = new BuiltinMessage(
			{
				id: 'note-err',
				createdAt: '2026-12-22T01:00:00.000Z',
				userId: 'u1',
				user,
				text: '@ai hi',
				cw: null,
				visibility: 'public',
				replyId: null,
				renoteId: null,
			},
			false,
			friend,
			{
				host: 'https://example.test',
				accountUsername: 'ai',
				post: async () => {
					throw new Error('HTTP 500');
				},
				sendChat: async () => ({}),
				sleepFn: async () => {},
				logger: (m) => errors.push(m),
			},
		);
		const res = await failingMsg.reply('fail test');
		assert.equal(res, undefined);
		assert.ok(errors.some((e) => e.includes('Failed to post reply')));
	} finally {
		db.close();
	}
});

test('AiRuntime: マニフェスト1対1検証・優先度順登録・冪等 stop() と永続タイマー保持', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-12-22T10:00:00+09:00'));
	const { factory, sockets } = createFakeWsFactory();
	const stream = new MisskeyStream({ wsUrl: 'wss://example.test', token: 't', webSocketFactory: factory });
	const client = new MisskeyClient({
		apiUrl: 'https://example.test/api',
		token: 't',
		fetchFn: async () => new Response(JSON.stringify({}), { status: 200 }),
	});
	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} });
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers });
	let morphDisposed = 0;

	const runtime = new AiRuntime({
		account: { id: 'bot', name: '藍', username: 'ai', host: null },
		version: '2.0.0-test',
		config: createMinimalConfig(),
		client,
		stream,
		db,
		repos,
		router,
		scheduler,
		clock,
		mfm: createMfmService(),
		morph: {
			analyze: async () => [],
			analyzeBatch: async () => [],
			dispose: async () => {
				morphDisposed++;
			},
		},
		render: { createCanvas: () => { throw new Error('unused'); } },
		llm: new LlmService({ apiKey: undefined }),
		emojiCatalog: new CustomEmojiCatalogService({ client, clock }),
		sleepFn: async () => {},
		refreshUserOnMessage: false,
	});

	const callOrder = [];
	// わざと逆順で登録してもマニフェスト順で呼ばれることを検証
	runtime.registerModules([
		{
			name: 'second',
			install: () => ({
				mentionHook: async () => {
					callOrder.push('second');
					return true;
				},
			}),
		},
		{
			name: 'first',
			install: () => ({
				mentionHook: async () => {
					callOrder.push('first');
					return false;
				},
			}),
		},
		{
			name: 'passive',
			install: (ctx) => {
				ctx.scheduleTimer('passive', 60_000, { keep: true });
				return {};
			},
		},
	]);

	// マニフェスト不一致は起動エラー
	assert.throws(() => {
		runtime.start({
			stages: {
				SYSTEM_MASTER: ['first'],
				PRE_TALK_FEATURE: [],
				NATURAL_TALK: [],
				POST_TALK_FEATURE: [],
			},
			passiveOnly: [],
		});
	}, /mismatch/);

	// 正しいマニフェストで起動
	runtime.start({
		stages: {
			SYSTEM_MASTER: ['first'],
			PRE_TALK_FEATURE: [],
			NATURAL_TALK: [],
			POST_TALK_FEATURE: ['second'],
		},
		passiveOnly: ['passive'],
	});

	// メンションイベントを流して優先度順を検証
	await new Promise((r) => setTimeout(r, 10));
	const mainConnect = sockets[0].sent.find((m) => m.type === 'connect' && m.body.channel === 'main');
	sockets[0].emit(
		'message',
		JSON.stringify({
			type: 'channel',
			body: {
				id: mainConnect.body.id,
				type: 'mention',
				body: {
					id: 'n1',
					createdAt: '2026-12-22T01:00:00.000Z',
					userId: 'u1',
					user: { id: 'u1', name: 'U', username: 'u', host: null },
					text: '@ai hi',
					cw: null,
					visibility: 'public',
					replyId: null,
					renoteId: null,
				},
			},
		}),
	);
	await new Promise((r) => setTimeout(r, 20));
	assert.deepEqual(callOrder, ['first', 'second']);

	// 永続タイマーは stop() 前に DB に残っており、stop() は冪等に1回だけ dispose する
	assert.equal(repos.timers.listAll().length, 1);
	await Promise.all([runtime.stop(), runtime.stop()]);
	assert.equal(morphDisposed, 1);
});

test('AiRuntime: チャット(chatUser 接続・再利用・read・fromUser 補完・タイムアウト dispose) / reply / renote', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-12-22T10:00:00+09:00'));
	const { factory, sockets } = createFakeWsFactory();
	const stream = new MisskeyStream({ wsUrl: 'wss://example.test', token: 't', webSocketFactory: factory });
	const apiCalls = [];
	const client = new MisskeyClient({
		apiUrl: 'https://example.test/api',
		token: 't',
		fetchFn: async (url, init) => {
			const endpoint = String(url).replace('https://example.test/api/', '');
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			apiCalls.push({ endpoint, body });
			return new Response(JSON.stringify({}), { status: 200 });
		},
	});
	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} });
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers });

	const received = [];
	const runtime = new AiRuntime({
		account: { id: 'bot', name: '藍', username: 'ai', host: null },
		version: '2.0.0-test',
		config: createMinimalConfig(),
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
		chatTimeoutMs: 50,
		refreshUserOnMessage: false,
	});

	try {
		runtime.registerModule({
			name: 'echo',
			install: () => ({
				mentionHook: async (msg) => {
					received.push({ id: msg.id, isChat: msg.isChat, username: msg.user.username, text: msg.text });
					return true;
				},
			}),
		});

		runtime.start({
			stages: {
				SYSTEM_MASTER: ['echo'],
				PRE_TALK_FEATURE: [],
				NATURAL_TALK: [],
				POST_TALK_FEATURE: [],
			},
			passiveOnly: [],
		});

		await new Promise((r) => setTimeout(r, 15));
		const ws = sockets[0];
		const mainConnect = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');

		// 1. newChatMessage -> chatUser チャンネル購読
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConnect.body.id,
					type: 'newChatMessage',
					body: {
						id: 'chat-1',
						createdAt: '2026-12-22T01:00:00.000Z',
						fromUserId: 'u-chat',
						fromUser: { id: 'u-chat', name: 'Chatter', username: 'chatter', host: null },
						text: 'こんにちは',
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 15));

		const chatConnects1 = ws.sent.filter((m) => m.type === 'connect' && m.body.channel === 'chatUser');
		assert.equal(chatConnects1.length, 1);

		// 2. 同じユーザーから再度 newChatMessage が来ても重複接続しない
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConnect.body.id,
					type: 'newChatMessage',
					body: {
						id: 'chat-1b',
						createdAt: '2026-12-22T01:00:01.000Z',
						fromUserId: 'u-chat',
						fromUser: { id: 'u-chat', name: 'Chatter', username: 'chatter', host: null },
						text: 'もう一通',
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(ws.sent.filter((m) => m.type === 'connect' && m.body.channel === 'chatUser').length, 1);

		// 3. chatUser チャンネルからの message (fromUser 省略) -> read 送信 + fromUser 補完
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: chatConnects1[0].body.id,
					type: 'message',
					body: {
						id: 'chat-2',
						createdAt: '2026-12-22T01:00:02.000Z',
						fromUserId: 'u-chat',
						text: 'つづき',
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 15));

		assert.ok(
			ws.sent.some(
				(m) => m.type === 'ch' && m.body.id === chatConnects1[0].body.id && m.body.type === 'read' && m.body.body.id === 'chat-2',
			),
		);
		assert.ok(received.some((r) => r.id === 'chat-2' && r.isChat === true && r.username === 'chatter'));

		// 4. reply イベント
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConnect.body.id,
					type: 'reply',
					body: {
						id: 'reply-note-1',
						createdAt: '2026-12-22T01:00:03.000Z',
						userId: 'u2',
						user: { id: 'u2', name: 'Bob', username: 'bob', host: null },
						text: 'リプライ本文',
						cw: null,
						visibility: 'public',
						replyId: 'bot-note-0',
						renoteId: null,
					},
				},
			}),
		);

		// 5. renote イベント(本文あり) -> love リアクション
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConnect.body.id,
					type: 'renote',
					body: {
						id: 'rn-note-1',
						createdAt: '2026-12-22T01:00:04.000Z',
						userId: 'u2',
						user: { id: 'u2', name: 'Bob', username: 'bob', host: null },
						text: '引用RN',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: 'bot-note-0',
					},
				},
			}),
		);

		// 6. chatTimeoutMs(50ms) 経過で chatUser が disconnect される
		await new Promise((r) => setTimeout(r, 70));
		assert.ok(received.some((r) => r.id === 'reply-note-1' && r.isChat === false));
		assert.ok(
			apiCalls.some(
				(c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 'rn-note-1' && c.body.reaction === 'love',
			),
		);
		assert.ok(ws.sent.some((m) => m.type === 'disconnect' && m.body.id === chatConnects1[0].body.id));
	} finally {
		await runtime.stop();
	}
});

test('AiRuntime.logHealth: 1行のヘルスログにRSS・WS・morph・キャッシュ・DB件数を出力する', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-12-22T10:00:00+09:00'));
	const { factory } = createFakeWsFactory();
	const stream = new MisskeyStream({ wsUrl: 'wss://example.test', token: 't', webSocketFactory: factory });
	const client = new MisskeyClient({
		apiUrl: 'https://example.test/api',
		token: 't',
		fetchFn: async () => new Response(JSON.stringify({}), { status: 200 }),
	});
	const logs = [];
	const runtime = new AiRuntime({
		account: { id: 'bot', name: '藍', username: 'ai', host: null },
		version: '2.0.0-test',
		config: createMinimalConfig(),
		client,
		stream,
		db,
		repos,
		router: new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} }),
		scheduler: new Scheduler({ clock, kv: repos.kv, timers: repos.timers }),
		clock,
		mfm: createMfmService(),
		morph: {
			async tokenize() { return []; },
			getStats() {
				return {
					mode: 'resident',
					residentAlive: true,
					interactiveQueueLength: 1,
					backgroundQueueLength: 2,
					restartCount: 3,
					unexpectedExitCount: 4,
				};
			},
		},
		render: { fontFamily: 'sans-serif', createCanvas: () => { throw new Error('unused'); } },
		llm: { generateContent: async () => ({ text: '', raw: {} }) },
		emojiCatalog: { getCatalog: async () => ({ list: [], byLower: new Map(), fetchedAt: 0 }), refresh: async () => ({ list: [], byLower: new Map(), fetchedAt: 0 }) },
		logger: (m) => logs.push(m),
		healthLogIntervalMs: 0,
	});
	try {
		repos.friends.upsert({
			userId: 'u-health',
			name: 'H',
			love: 1,
			reversiStrength: null,
			married: false,
			perModulesData: {},
			userCache: {},
			extra: {},
			updatedAt: clock.nowMs(),
		});
		assert.equal(repos.friends.getCacheSize(), 1);

		runtime.logHealth();
		const healthLine = logs.find((l) => l.startsWith('[health] '));
		assert.ok(healthLine);
		assert.ok(healthLine.includes('rss='));
		assert.ok(healthLine.includes('ws=idle(reconn=0,buf=0,drop=0)'));
		assert.ok(healthLine.includes('morph=resident/up(q=1+2,restarts=3,exits=4)'));
		assert.ok(healthLine.includes('friendsCache=1'));
		assert.ok(healthLine.includes('contexts=0 timers=0'));
	} finally {
		await runtime.stop();
	}
});

test('or() 正規表現・extractedText 統一・isLeadingMentionTo / stripLeadingMention・二重応答防止', async () => {
	// A3: or() の 0-9 / @host 対応
	assert.equal(or('@ai2 /poll', ['/poll']), true);
	assert.equal(or('@ai2@example.test /poll', ['/poll']), true);

	// A4: isLeadingMentionTo / stripLeadingMention
	assert.equal(isLeadingMentionTo('@AI hello', 'ai', 'https://example.test'), true);
	assert.equal(isLeadingMentionTo('@ai@example.test hello', 'ai', 'https://example.test'), true);
	assert.equal(isLeadingMentionTo('@ai', 'ai', 'https://example.test'), true);
	assert.equal(isLeadingMentionTo('@aiこんにちは', 'ai', 'https://example.test'), true);
	assert.equal(isLeadingMentionTo('@ai、リバーシ', 'ai', 'https://example.test'), true);
	assert.equal(isLeadingMentionTo('@ai!', 'ai', 'https://example.test'), true);
	assert.equal(isLeadingMentionTo('@ai@example.testこんにちは', 'ai', 'https://example.test'), true);
	assert.equal(isLeadingMentionTo('@ai_chan hello', 'ai', 'https://example.test'), false);
	assert.equal(isLeadingMentionTo('@ai@other.test hello', 'ai', 'https://example.test'), false);
	assert.equal(stripLeadingMention('@AI hello', 'ai', 'https://example.test'), 'hello');
	assert.equal(stripLeadingMention('@ai@example.test hello', 'ai', 'https://example.test'), 'hello');
	assert.equal(stripLeadingMention('@aiこんにちは', 'ai', 'https://example.test'), 'こんにちは');
	assert.equal(stripLeadingMention('@ai、リバーシ', 'ai', 'https://example.test'), 'リバーシ');
	assert.equal(stripLeadingMention('@ai、たろうって呼んで', 'ai', 'https://example.test'), 'たろうって呼んで');
	assert.equal(stripLeadingMention('@ai, hello', 'ai', 'https://example.test'), 'hello');
	assert.equal(stripLeadingMention('、そのまま', 'ai', 'https://example.test'), '、そのまま');
	assert.equal(stripLeadingMention('@ai!', 'ai', 'https://example.test'), '!');
	assert.equal(stripLeadingMention('@ai@example.testこんにちは', 'ai', 'https://example.test'), 'こんにちは');
	assert.equal(stripLeadingMention('@ai', 'ai', 'https://example.test'), '');

	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-12-22T10:00:00+09:00'));
	const { factory, sockets } = createFakeWsFactory();
	const user = { id: 'u1', name: 'Alice', username: 'alice', host: null };
	const friend = FriendHandle.getOrCreate(user, { friends: repos.friends, clock });

	// A3: BuiltinMessage.includes / or はメンション除去後の extractedText を参照する
	const pollBotMsg = new BuiltinMessage(
		{
			id: 'n-pollbot',
			createdAt: '',
			userId: 'u1',
			user,
			text: '@pollbot hello',
			cw: null,
			visibility: 'public',
			replyId: null,
			renoteId: null,
		},
		false,
		friend,
		{ host: 'https://example.test', accountUsername: 'pollbot', post: async () => ({}), sendChat: async () => ({}), sleepFn: async () => {} },
	);
	assert.equal(pollBotMsg.includes(['poll']), false);
	assert.equal(pollBotMsg.or(['hello']), true);

	const ai2Msg = new BuiltinMessage(
		{
			id: 'n-ai2',
			createdAt: '',
			userId: 'u1',
			user,
			text: '@ai2 /poll',
			cw: null,
			visibility: 'public',
			replyId: null,
			renoteId: null,
		},
		false,
		friend,
		{ host: 'https://example.test', accountUsername: 'ai2', post: async () => ({}), sendChat: async () => ({}), sleepFn: async () => {} },
	);
	assert.equal(ai2Msg.or(['/poll']), true);

	// A4: AiRuntime で mention と reply が両方届いても @AI テスト は1回しか処理せず、@ai_chan テストは無視する
	const handled = [];
	const client = new MisskeyClient({
		apiUrl: 'https://example.test/api',
		token: 't',
		fetchFn: async () => new Response(JSON.stringify({}), { status: 200 }),
	});
	const stream = new MisskeyStream({ wsUrl: 'wss://example.test', token: 't', webSocketFactory: factory });
	const runtime = new AiRuntime({
		account: { id: 'bot', name: '藍', username: 'ai', host: null },
		version: '2.0.0-base',
		config: createMinimalConfig(),
		client,
		stream,
		db,
		repos,
		router: new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} }),
		scheduler: new Scheduler({ clock, kv: repos.kv, timers: repos.timers }),
		clock,
		mfm: createMfmService(),
		morph: { analyze: async () => [], analyzeBatch: async () => [] },
		render: { fontFamily: 'sans-serif', createCanvas: () => { throw new Error('unused'); } },
		llm: new LlmService({ apiKey: undefined }),
		emojiCatalog: new CustomEmojiCatalogService({ client, clock }),
		sleepFn: async () => {},
		refreshUserOnMessage: false,
	});
	runtime.registerModule({
		name: 'spy',
		install: () => ({
			mentionHook: async (msg) => {
				handled.push({ id: msg.id, text: msg.extractedText });
				return true;
			},
		}),
	});
	runtime.start({
		stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: ['spy'], POST_TALK_FEATURE: [] },
		passiveOnly: [],
	});

	try {
		await new Promise((r) => setTimeout(r, 20));
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');
		const emit = (type, id, text) =>
			ws.emit(
				'message',
				JSON.stringify({
					type: 'channel',
					body: {
						id: mainConn.body.id,
						type,
						body: { id, createdAt: '', userId: 'u1', user, text, cw: null, visibility: 'public', replyId: 'prev', renoteId: null },
					},
				}),
			);

		emit('mention', 'm-upper', '@AI テスト');
		emit('reply', 'm-upper', '@AI テスト');
		emit('mention', 'm-prefix', '@ai_chan テスト');
		await new Promise((r) => setTimeout(r, 30));

		assert.deepEqual(handled, [{ id: 'm-upper', text: 'テスト' }]);
	} finally {
		await runtime.stop();
	}
});
