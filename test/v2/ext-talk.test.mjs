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
} from '../../built/core/index.js';
import { AiRuntime } from '../../built/builtin/index.js';
import { createTalkModule } from '../../built/builtin/modules/talk/index.js';
import {
	parseAdanaTarget,
	canBeName,
	pickNickname,
	startsWithReplyWord,
	isChatReplyExpired,
	CHAT_REPLY_TTL,
	resolveMasterNicknameSettings,
	checkMasterNicknameLimit,
	describeRequester,
	masterMentionVisibility,
	createTalkExtension,
} from '../../built/extensions/talk-ext/index.js';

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

test('talk-ext/nickname & master-nickname-talk: 対象判定・制限・requester無害化・公開範囲', () => {
	const opts = {
		master: { username: 'master', names: ['ご主人様'], localHost: 'example.invalid' },
		sender: { username: 'alice', host: null, localHost: 'example.invalid' },
		ai: { username: 'ai', localHost: 'example.invalid' },
	};
	assert.deepEqual(parseAdanaTarget('あだ名つけて', opts), { kind: 'self' });
	assert.deepEqual(parseAdanaTarget('@alice のあだ名', opts), { kind: 'self' });
	assert.deepEqual(parseAdanaTarget('あなたのあだ名', opts), { kind: 'ai' });
	assert.deepEqual(parseAdanaTarget('ご主人様のあだ名', opts), { kind: 'master' });
	assert.deepEqual(parseAdanaTarget('@master のあだ名', opts), { kind: 'master' });
	assert.deepEqual(parseAdanaTarget('田中さんのあだ名', opts), { kind: 'other', name: '田中さん' });
	assert.deepEqual(parseAdanaTarget('@bob のあだ名', opts), { kind: 'other', name: 'bobさん' });

	assert.equal(canBeName('尊い猫'), true);
	assert.equal(canBeName('あ'.repeat(16)), false);
	assert.equal(canBeName('@bad'), false);
	assert.equal(pickNickname(() => '尊い猫', ['尊い猫']), null);

	assert.equal(startsWithReplyWord('はい！'), true);
	assert.equal(startsWithReplyWord('別の話だけど'), true);
	assert.equal(startsWithReplyWord('おはよう'), false);
	assert.equal(isChatReplyExpired(1000, 1000 + CHAT_REPLY_TTL + 1), true);

	// master-nickname-talk
	const settings = resolveMasterNicknameSettings({
		master: 'master',
		masterNicknameNames: ['ご主人様'],
		masterNicknameNotify: 'mention',
		masterNicknameMentionVisibility: 'home',
		masterNicknameUpdateName: true,
		masterNicknamePerUserDaily: 1,
		masterNicknameIntervalMinutes: 60,
	});
	assert.ok(settings);
	assert.deepEqual(checkMasterNicknameLimit(settings, { date: '2026/6/10', count: 1 }, undefined, '2026/6/10', 1000), {
		ok: false,
		reason: 'daily',
	});
	assert.equal(
		checkMasterNicknameLimit(settings, {}, 1000, '2026/6/10', 1000 + 30 * 60 * 1000).reason,
		'interval',
	);

	// describeRequester: 絵文字除去・MFM無害化・20文字切り詰め
	const desc = describeRequester({
		username: 'alice',
		host: null,
		name: ':cat: $[x2 名前]',
	});
	assert.ok(desc.includes('(@alice)'));
	assert.equal(desc.includes('$[x2'), false);

	// visibility
	assert.equal(masterMentionVisibility('followers', 'public'), 'specified');
	assert.equal(masterMentionVisibility('public', 'home'), 'home');
});

test('talk-ext 統合: 追加反応(ありがとう/何覚えた/体重decLove)・あだ名提案→引き直し→はい(呼び名更新)・マスターあだ名連携', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T12:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const { factory, sockets } = createFakeWsFactory();

	repos.keywords.insertKeyword({ keyword: 'オムライス', kind: 'common', learnedAt: 1000 });
	repos.keywords.insertKeyword({ keyword: 'ラーメン', kind: 'common', learnedAt: 2000 });

	const apiCalls = [];
	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'users/show') return { id: 'u-master', username: 'master', name: 'マスター', host: null };
			if (ep === 'notes/create') return { createdNote: { id: `p-${apiCalls.length}` } };
			if (ep === 'chat/messages/create-to-user') return { id: `c-${apiCalls.length}` };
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

	let rngSeq = 0;
	const talkExt = createTalkExtension(
		{
			masterNicknameNames: ['ご主人様'],
			masterNicknameNotify: 'chat',
			masterNicknameMentionVisibility: 'home',
			masterNicknameUpdateName: true,
			masterNicknamePerUserDaily: 1,
			masterNicknameIntervalMinutes: 180,
		},
		{
			rng: () => {
				const vals = [0.0, 0.1, 0.0, 0.0, 0.9, 0.0, 0.0, 0.1, 0.0];
				return vals[rngSeq++ % vals.length];
			},
		},
	);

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
			master: 'master',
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
		stream,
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
			talkReactions: talkExt.talkReactions,
			talkContextHook: talkExt.talkContextHook,
		},
	});

	runtime.registerModules([createTalkModule()]);
	runtime.start({
		stages: {
			SYSTEM_MASTER: [],
			PRE_TALK_FEATURE: [],
			NATURAL_TALK: ['talk'],
			POST_TALK_FEATURE: [],
		},
		passiveOnly: [],
	});

	try {
		await new Promise((r) => setTimeout(r, 15));
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');

		const emitMention = (id, text, replyId = null, userId = 'u1', username = 'alice') =>
			ws.emit(
				'message',
				JSON.stringify({
					type: 'channel',
					body: {
						id: mainConn.body.id,
						type: 'mention',
						body: {
							id,
							createdAt: '',
							userId,
							user: { id: userId, name: username, username, host: null },
							text,
							cw: null,
							visibility: 'public',
							replyId,
							renoteId: null,
						},
					},
				}),
			);

		// 1. ありがとう
		emitMention('t1', '@ai ありがとう！');
		await new Promise((r) => setTimeout(r, 25));
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.replyId === 't1'));

		// 2. 何覚えた？
		emitMention('t2', '@ai 何覚えた？');
		await new Promise((r) => setTimeout(r, 25));
		const learnedReply = apiCalls.find((c) => c.ep === 'notes/create' && c.body.replyId === 't2');
		assert.ok(learnedReply.body.text.includes('ラーメン'));

		// 3. 体重 -> 親愛度減
		const loveBefore = repos.friends.getByUserId('u1')?.love ?? 0;
		emitMention('t3', '@ai 体重教えて');
		await new Promise((r) => setTimeout(r, 25));
		assert.ok((repos.friends.getByUserId('u1')?.love ?? 0) < loveBefore);

		// 4. あだ名提案 -> 引き直し(seen除外) -> 「はい」で呼び名更新
		emitMention('t4', '@ai あだ名つけて');
		await new Promise((r) => setTimeout(r, 30));
		const adanaReplyIdx = apiCalls.findIndex((c) => c.ep === 'notes/create' && c.body.replyId === 't4');
		assert.ok(adanaReplyIdx >= 0);
		const adanaNoteId = `p-${adanaReplyIdx + 1}`;
		emitMention('t4-reroll', '@ai 別のにして', adanaNoteId);
		await new Promise((r) => setTimeout(r, 30));
		const rerollReplyIdx = apiCalls.findIndex((c) => c.ep === 'notes/create' && c.body.replyId === 't4-reroll');
		assert.ok(rerollReplyIdx >= 0);
		const rerollNoteId = `p-${rerollReplyIdx + 1}`;
		// 第三者が「はい」と返信しても第三者の呼び名は変わらず、本人の待ち受けは維持される
		emitMention('t5-other', '@ai はい', rerollNoteId, 'u9', 'intruder');
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(repos.friends.getByUserId('u9')?.name ?? null, null);
		assert.equal(repos.contexts.listAll().filter((c) => c.module === 'talk').length, 1);

		emitMention('t5', '@ai はい', rerollNoteId);
		await new Promise((r) => setTimeout(r, 30));
		assert.ok(repos.friends.getByUserId('u1')?.name);

		// 4b. 藍のあだ名(やんわり断る) & 他人のあだ名(「はい」でも送った本人の呼び名を変えない)
		const prevU1Name = repos.friends.getByUserId('u1')?.name;
		emitMention('t-ai', '@ai あなたのあだ名つけて');
		await new Promise((r) => setTimeout(r, 25));
		assert.ok(apiCalls.some((c) => c.ep === 'notes/reactions/create' && c.body.noteId === 't-ai' && c.body.reaction === 'confused'));

		emitMention('t-other', '@ai 田中さんのあだ名つけて');
		await new Promise((r) => setTimeout(r, 30));
		const otherIdx = apiCalls.findIndex((c) => c.ep === 'notes/create' && c.body.replyId === 't-other');
		emitMention('t-other-ok', '@ai はい', `p-${otherIdx + 1}`);
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(repos.friends.getByUserId('u1')?.name, prevU1Name);

		// 5. マスターあだ名提案(チャット通知＋呼び名更新) -> 同日2回目は daily 制限で通知しない
		emitMention('t6', '@ai ご主人様のあだ名つけて', null, 'u2', 'bob');
		await new Promise((r) => setTimeout(r, 40));
		const masterChatsBefore = apiCalls.filter((c) => c.ep === 'chat/messages/create-to-user').length;
		assert.equal(masterChatsBefore, 1);
		assert.ok(repos.friends.getByUserId('u-master')?.name);

		emitMention('t7', '@ai ご主人様のあだ名つけて', null, 'u2', 'bob');
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(apiCalls.filter((c) => c.ep === 'chat/messages/create-to-user').length, 1);
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.replyId === 't7' && c.body.text.includes('また明日')));

		// 6. 別ユーザーでも間隔制限(180分以内)で通知しない
		emitMention('t8', '@ai ご主人様のあだ名つけて', null, 'u3', 'charlie');
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(apiCalls.filter((c) => c.ep === 'chat/messages/create-to-user').length, 1);
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.replyId === 't8' && c.body.text.includes('unixtime')));
	} finally {
		await runtime.stop();
		db.close();
	}
});

test('talk-ext + master-nickname 結合: 起動直後コンテキスト・チャットTTL期限切れ・承認待ち「はい」優先・失敗時ロールバック', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T12:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const { factory, sockets } = createFakeWsFactory();

	let failChat = false;
	let currentMasterName = '元の名前';
	const apiCalls = [];
	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'users/show') return { id: 'u-master', username: 'master', name: currentMasterName, host: null };
			if (ep === 'notes/create') return { createdNote: { id: `p-${apiCalls.length}` } };
			if (ep === 'chat/messages/create-to-user') {
				if (failChat) throw new Error('chat failed');
				return { id: `c-${apiCalls.length}` };
			}
			return {};
		},
		async upload() {
			return { id: 'f1' };
		},
	};
	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', clock, sleepFn: async () => {} });

	const { createMasterNicknameExtension } = await import('../../built/extensions/master-nickname/index.js');
	const masterExt = createMasterNicknameExtension(
		{
			masterNicknameNames: ['ご主人様'],
			masterNicknameNotify: 'chat',
			masterNicknameMentionVisibility: 'home',
			masterNicknameUpdateName: true,
			masterNicknamePerUserDaily: 1,
			masterNicknameIntervalMinutes: 180,
			masterRenameEnabled: true,
			masterRenameMode: 'approval',
			masterRenameApprovalMinutes: 60,
		},
		{
			masterApi: async (ep, params) => {
				if (ep === 'i') return { id: 'u-master', username: 'master', name: currentMasterName, host: null };
				if (ep === 'i/update') {
					if (params && typeof params.name === 'object' && params.name !== null) {
						const err = new Error('INVALID_PARAM');
						err.response = { statusCode: 400, body: JSON.stringify({ error: { code: 'INVALID_PARAM' } }) };
						throw err;
					}
					currentMasterName = params.name;
					return {};
				}
				const err = new Error('PERMISSION_DENIED');
				err.response = { statusCode: 403, body: JSON.stringify({ error: { code: 'PERMISSION_DENIED' } }) };
				throw err;
			},
			fetchApiSpec: async () => ({
				paths: {
					'/i/favorites': { post: { description: '**Permission**: *read:favorites*' } },
				},
			}),
		},
	);

	// 起動前から DB にトークンと talk コンテキスト(チャット)を仕込んでおく(再起動直後の挙動検証)
	repos.kv.set(
		'moduleData',
		'masterNickname',
		{
			module: 'masterNickname',
			data: {
				rename: {
					on: true,
					token: 'tok-master',
					userId: 'u-master',
					pending: { item: '承認あだ名', from: '@req', at: clock.nowMs() },
				},
			},
		},
		clock.nowMs(),
	);
	repos.contexts.upsert({
		id: 'ctx-master-chat',
		isChat: true,
		noteId: null,
		userId: 'u-master',
		module: 'talk',
		key: 'u-master',
		data: { name: 'トークあだ名', seen: ['トークあだ名'], rerolls: 0, at: clock.nowMs() },
		expiresAt: null,
		createdAt: clock.nowMs(),
	});

	const talkExt = createTalkExtension(
		{
			masterNicknameNames: ['ご主人様'],
			masterNicknameNotify: 'chat',
			masterNicknameMentionVisibility: 'home',
			masterNicknameUpdateName: true,
			masterNicknamePerUserDaily: 1,
			masterNicknameIntervalMinutes: 180,
		},
		{ masterNickname: masterExt.controller, rng: () => 0.1 },
	);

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
			master: 'master',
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
		stream,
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
			talkReactions: talkExt.talkReactions,
			talkContextHook: talkExt.talkContextHook,
		},
	});

	runtime.registerModules([masterExt.module, createTalkModule()]);
	runtime.start({
		stages: {
			SYSTEM_MASTER: ['master-nickname'],
			PRE_TALK_FEATURE: [],
			NATURAL_TALK: ['talk'],
			POST_TALK_FEATURE: [],
		},
		passiveOnly: [],
	});

	try {
		await new Promise((r) => setTimeout(r, 35));
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');

		// 1. 反応を1つも通さない起動直後: マスターのチャット「はい」は talk コンテキストを解除し master-nickname の承認に届く
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'newChatMessage',
					body: {
						id: 'ch-approve',
						createdAt: '',
						fromUserId: 'u-master',
						fromUser: { id: 'u-master', name: '元の名前', username: 'master', host: null },
						text: 'はい',
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 40));
		assert.equal(currentMasterName, '承認あだ名');
		assert.equal(repos.contexts.findByChatUser('u-master'), undefined);

		// 1b. 承認待ちが期限切れのときは talkContextHook の自分のあだ名「はい」が横取りされない
		const expiredPending = {
			item: '古い承認あだ名',
			from: '@req',
			at: clock.nowMs() - 61 * 60 * 1000,
		};
		const mnStored = repos.kv.get('moduleData', 'masterNickname') ?? { module: 'masterNickname', data: {} };
		repos.kv.set(
			'moduleData',
			'masterNickname',
			{
				...mnStored,
				data: {
					...(mnStored.data ?? {}),
					rename: { ...(mnStored.data?.rename ?? {}), pending: expiredPending },
				},
			},
			clock.nowMs(),
		);
		repos.contexts.upsert({
			id: 'ctx-talk-master-own',
			isChat: true,
			noteId: null,
			userId: 'u-master',
			module: 'talk',
			key: 'chat:u-master',
			data: { name: '自分のあだ名', seen: ['自分のあだ名'], rerolls: 0, userId: 'u-master', at: clock.nowMs() },
			expiresAt: clock.nowMs() + 10 * 60 * 1000,
			createdAt: clock.nowMs(),
		});
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'newChatMessage',
					body: {
						id: 'ch-own-yes',
						createdAt: '',
						fromUserId: 'u-master',
						fromUser: { id: 'u-master', name: '元の名前', username: 'master', host: null },
						text: 'はい',
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 40));
		assert.equal(repos.friends.getByUserId('u-master')?.name, '自分のあだ名');
		assert.equal(currentMasterName, '承認あだ名');

		// 2. チャット送信失敗時は回数・時刻の記録がロールバックされる
		failChat = true;
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'm-fail',
						createdAt: '',
						userId: 'u9',
						user: { id: 'u9', name: 'U9', username: 'u9', host: null },
						text: '@ai ご主人様のあだ名つけて',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 40));
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.replyId === 'm-fail' && c.body.text.includes('伝えられませんでした')));
		const talkData = repos.kv.get('moduleData', 'talk');
		assert.equal(talkData?.data?.masterNicknameNotifiedAt, undefined);
	} finally {
		await runtime.stop();
		db.close();
	}
});

test('A7: parseAdanaTarget は @master さんのあだ名 / @master@host さんのあだ名 を master と判定する', () => {
	const opts = {
		master: { username: 'master', names: ['マスター'], localHost: 'example.test' },
	};
	assert.deepEqual(parseAdanaTarget('@master さんのあだ名', opts), { kind: 'master' });
	assert.deepEqual(parseAdanaTarget('@master@example.test さんのあだ名', opts), { kind: 'master' });
	assert.notDeepEqual(parseAdanaTarget('@master@other.test さんのあだ名', opts), { kind: 'master' });
});
