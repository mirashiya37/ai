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
import {
	parseNicknameCommand,
	nicknameHelp,
	apiErrorCode,
	buildProbes,
	checkToken,
	miauthUrl,
	createMasterNicknameExtension,
} from '../../built/extensions/master-nickname/index.js';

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

function makeHttpErr(code) {
	const err = new Error(code);
	err.response = { statusCode: 403, body: JSON.stringify({ error: { code } }) };
	return err;
}

const SAMPLE_SPEC = {
	paths: {
		'/notes/create': {
			post: {
				description: '**Permission**: *write:notes*',
				requestBody: {
					content: {
						'application/json': {
							schema: { properties: { text: { type: 'string' } } },
						},
					},
				},
			},
		},
		'/i/favorites': {
			post: {
				description: '**Permission**: *read:favorites*',
			},
		},
		'/i/update': {
			post: {
				description: '**Permission**: *write:account*',
				requestBody: {
					content: {
						'application/json': {
							schema: { properties: { name: { type: 'string' } } },
						},
					},
				},
			},
		},
	},
};

test('master-nickname/commands: サブコマンド解析とヘルプ', () => {
	assert.equal(parseNicknameCommand('関係ない文章'), null);
	assert.deepEqual(parseNicknameCommand('/nickname'), { type: 'help' });
	assert.deepEqual(parseNicknameCommand('/NICKNAME STATUS'), { type: 'status' });
	assert.deepEqual(parseNicknameCommand('/nickname off'), { type: 'enabled', value: false });
	assert.deepEqual(parseNicknameCommand('/nickname notify chat'), { type: 'notify', value: 'chat' });
	assert.deepEqual(parseNicknameCommand('/nickname callname on'), { type: 'callname', value: true });
	assert.deepEqual(parseNicknameCommand('/nickname visibility specified'), { type: 'visibility', value: 'specified' });
	assert.deepEqual(parseNicknameCommand('/nickname daily 3'), { type: 'daily', value: 3 });
	assert.deepEqual(parseNicknameCommand('/nickname interval 0'), { type: 'interval', value: 0 });
	assert.deepEqual(parseNicknameCommand('/nickname rename mode immediate'), { type: 'renameMode', value: 'immediate' });
	assert.deepEqual(parseNicknameCommand('/nickname rename setup'), { type: 'rename', action: 'setup' });
	assert.equal(parseNicknameCommand('/nickname daily -1').type, 'error');
	assert.ok(nicknameHelp('マスター').includes('/nickname rename setup'));
});

test('master-nickname/token-check: 最小権限OK・余計な権限NG・ブラウザトークンNG・別ユーザーNG', async () => {
	assert.equal(apiErrorCode(makeHttpErr('PERMISSION_DENIED')), 'PERMISSION_DENIED');

	const { probes } = buildProbes(SAMPLE_SPEC);
	assert.deepEqual(
		probes.map((p) => p.permission),
		['read:favorites', 'write:notes'],
	);

	// 1. 最小権限のみ -> OK
	const okCall = async (ep) => {
		if (ep === 'i') return { id: 'u-master', username: 'master', name: '元の名前', host: null };
		if (ep === 'i/update') throw makeHttpErr('INVALID_PARAM');
		throw makeHttpErr('PERMISSION_DENIED');
	};
	const okRes = await checkToken(okCall, async () => SAMPLE_SPEC, 'master');
	assert.equal(okRes.ok, true);

	// 2. write:notes も持っている -> NG
	const extraCall = async (ep) => {
		if (ep === 'i') return { id: 'u-master', username: 'master', name: '元の名前', host: null };
		if (ep === 'i/update' || ep === 'notes/create') throw makeHttpErr('INVALID_PARAM');
		throw makeHttpErr('PERMISSION_DENIED');
	};
	const extraRes = await checkToken(extraCall, async () => SAMPLE_SPEC, 'master');
	assert.equal(extraRes.ok, false);
	assert.ok(extraRes.problems.some((p) => p.includes('write:notes')));

	// 3. 別人 -> NG
	const otherRes = await checkToken(
		async () => ({ id: 'u-other', username: 'other', host: null }),
		async () => SAMPLE_SPEC,
		'master',
	);
	assert.equal(otherRes.ok, false);

	// MiAuth URL
	const url = miauthUrl('https://example.invalid/', 'sess-1');
	assert.ok(url.startsWith('https://example.invalid/miauth/sess-1?'));
	assert.ok(url.includes('read%3Aaccount%2Cwrite%3Aaccount'));
});

test('master-nickname module: チャット限定コマンド・MiAuth・承認フロー・表示名変更とrevert', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T12:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const { factory, sockets } = createFakeWsFactory();

	const apiCalls = [];
	const masterApiCalls = [];
	let currentMasterName = '元の名前';
	let miauthApproved = false;

	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'users/show') return { id: 'u-master', username: 'master', name: currentMasterName, host: null };
			if (ep === 'notes/create') return { createdNote: { id: `p-${apiCalls.length}` } };
			if (ep === 'chat/messages/create-to-user') return { id: `c-${apiCalls.length}` };
			return {};
		},
		async upload() {
			return { id: 'f1' };
		},
	};
	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', sleepFn: async () => {} });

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
				masterApiCalls.push({ ep, params });
				if (ep === 'i') return { id: 'u-master', username: 'master', name: currentMasterName, host: null };
				if (ep === 'i/update') {
					if (params && typeof params.name === 'object' && params.name !== null) {
						throw makeHttpErr('INVALID_PARAM');
					}
					currentMasterName = params.name;
					return {};
				}
				throw makeHttpErr('PERMISSION_DENIED');
			},
			fetchApiSpec: async () => SAMPLE_SPEC,
			publicApi: async (ep) => {
				if (ep.includes('miauth/') && miauthApproved) {
					return { ok: true, token: 'master-tok', user: { id: 'u-master', username: 'master', host: null } };
				}
				return { ok: false };
			},
			miauthPollIntervalMs: 15,
			miauthTimeoutMs: 5000,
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
	});

	runtime.registerModules([masterExt.module]);
	runtime.start({
		stages: {
			SYSTEM_MASTER: ['master-nickname'],
			PRE_TALK_FEATURE: [],
			NATURAL_TALK: [],
			POST_TALK_FEATURE: [],
		},
		passiveOnly: [],
	});

	try {
		await new Promise((r) => setTimeout(r, 15));
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');

		const emitChat = (id, text) =>
			ws.emit(
				'message',
				JSON.stringify({
					type: 'channel',
					body: {
						id: mainConn.body.id,
						type: 'newChatMessage',
						body: {
							id,
							createdAt: '',
							fromUserId: 'u-master',
							fromUser: { id: 'u-master', name: '元の名前', username: 'master', host: null },
							text,
						},
					},
				}),
			);

		// 1. ノートでの /nickname は拒否
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: {
					id: mainConn.body.id,
					type: 'mention',
					body: {
						id: 'n1',
						createdAt: '',
						userId: 'u-master',
						user: { id: 'u-master', name: '元の名前', username: 'master', host: null },
						text: '@ai /nickname status',
						cw: null,
						visibility: 'public',
						replyId: null,
						renoteId: null,
					},
				},
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.text.includes('チャットで送ってください')));

		// 2. チャットで /nickname rename setup -> MiAuth 承認完了 -> /nickname rename on
		miauthApproved = true;
		emitChat('c1', '/nickname rename setup');
		await new Promise((r) => setTimeout(r, 60));
		assert.ok(
			apiCalls.some((c) => c.ep === 'chat/messages/create-to-user' && c.body.text.includes('許可を受け取りました')),
		);

		emitChat('c2', '/nickname rename on');
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(masterExt.controller.renameActive(), true);

		// 3. requestRename(approval) -> マスターが「はい」で承認 -> 表示名変更 + originalName 保存
		const fakeRequesterMsg = {
			id: 'req-1',
			isChat: false,
			userId: 'u-req',
			user: { id: 'u-req', username: 'req', host: null },
			reply: async (text) => {
				apiCalls.push({ ep: 'reply-req', body: { text } });
				return { id: 'rep-1' };
			},
		};
		const reqRes = await masterExt.controller.requestRename(fakeRequesterMsg, '尊いオムライス', '@req', 'ご主人様');
		assert.equal(reqRes, 'asked');
		assert.equal(masterExt.controller.awaitingApproval(), true);

		emitChat('c3', 'はい');
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(currentMasterName, '尊いオムライス');
		assert.equal(masterExt.controller.awaitingApproval(), false);

		// 4. /nickname rename revert で元の名前に戻る
		emitChat('c4', '/nickname rename revert');
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(currentMasterName, '元の名前');

		// 5. approval モード: 承認待ち中の2件目は busy、マスターの「いいえ」で却下
		const rAsk2 = await masterExt.controller.requestRename(fakeRequesterMsg, '別のあだ名', '@req', 'ご主人様');
		assert.equal(rAsk2, 'asked');
		const rBusy = await masterExt.controller.requestRename(fakeRequesterMsg, '同時あだ名', '@req2', 'ご主人様');
		assert.equal(rBusy, 'busy');
		emitChat('c5', 'いいえ');
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(currentMasterName, '元の名前');
		assert.equal(masterExt.controller.awaitingApproval(), false);

		// 6. 期限切れの承認返事
		await masterExt.controller.requestRename(fakeRequesterMsg, '期限切れあだ名', '@req', 'ご主人様');
		clock.advanceMs(61 * 60 * 1000);
		emitChat('c6', 'はい');
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(currentMasterName, '元の名前');
		assert.ok(apiCalls.some((c) => c.ep === 'chat/messages/create-to-user' && c.body.text.includes('取り消しました')));

		// 7. immediate モード: mention 失敗時はチャットへフォールバック & forget でトークン削除
		emitChat('c7', '/nickname rename mode immediate');
		await new Promise((r) => setTimeout(r, 20));
		const rImm = await masterExt.controller.requestRename(
			fakeRequesterMsg,
			'即変更あだ名',
			'@req',
			'ご主人様',
			async () => {
				throw new Error('mention failed');
			},
		);
		assert.equal(rImm, 'renamed');
		assert.equal(currentMasterName, '即変更あだ名');
		assert.ok(apiCalls.some((c) => c.ep === 'chat/messages/create-to-user' && c.body.text.includes('即変更あだ名')));

		emitChat('c8', '/nickname rename forget');
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(masterExt.controller.renameActive(), false);
	} finally {
		await runtime.stop();
		db.close();
	}
});

test('master-nickname/token-check: apiErrorCode/buildProbes/checkToken のエッジケース(破損JSON・read-only・unknown・unprobeable)', async () => {
	assert.equal(apiErrorCode(null), null);
	assert.equal(apiErrorCode({ response: { body: '{broken-json' } }), null);
	assert.equal(apiErrorCode({ body: JSON.stringify({ error: { code: 'PERMISSION_DENIED' } }) }), 'PERMISSION_DENIED');

	const spec = {
		paths: {
			'/notes/create': {
				post: {
					description: '**Permission**: *write:notes*',
					requestBody: { content: { 'application/json': { schema: { properties: { text: { type: 'string' } } } } } },
				},
			},
			'/meta/info': {
				post: {
					description: '**Permission**: *read:admin:meta*',
				},
			},
			'/write-no-body': {
				post: {
					description: '**Permission**: *write:admin:emoji*',
				},
			},
		},
	};
	const { probes, unprobeable } = buildProbes(spec);
	assert.equal(probes.length, 2);
	assert.deepEqual(unprobeable, ['write:admin:emoji']);

	const resUnknown = await checkToken(
		async (ep) => {
			if (ep === 'i') return { id: 'u1', username: 'master', name: 'M', host: null };
			if (ep === 'i/apps') throw { body: { error: { code: 'PERMISSION_DENIED' } } };
			if (ep === 'i/update') throw { body: { error: { code: 'INVALID_PARAM' } } };
			throw { body: { error: { code: 'RATE_LIMIT_EXCEEDED' } } };
		},
		async () => spec,
		'master',
	);
	assert.equal(resUnknown.ok, false);
	assert.ok(resUnknown.problems.some((p) => p.includes('確かめられなかった権限')));
	assert.deepEqual(resUnknown.unprobeable, ['write:admin:emoji']);
});
