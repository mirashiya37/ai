import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import seedrandom from 'seedrandom';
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
import { AiRuntime } from '../../built/builtin/runtime/index.js';
import { genItem } from '../../built/builtin/vocabulary.js';
import { BLESSING, createFortuneModule } from '../../built/builtin/modules/fortune/index.js';
import { createGuessingGameModule } from '../../built/builtin/modules/guessing-game/index.js';
import { createKazutoriModule } from '../../built/builtin/modules/kazutori/index.js';
import { createReversiModule } from '../../built/builtin/modules/reversi/index.js';
import { Game } from '../../built/builtin/modules/reversi/engine.js';

const STANDARD_8X8_MAP = [
	'--------',
	'--------',
	'--------',
	'---bw---',
	'---wb---',
	'--------',
	'--------',
	'--------',
];

function createHarness(options = {}) {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(options.nowMs ?? Date.parse('2026-12-22T00:30:00+09:00'));

	const apiCalls = [];
	let noteSeq = 1;
	const client = new MisskeyClient({
		apiUrl: 'https://example.test/api',
		token: 't',
		fetchFn: async (url, init) => {
			const endpoint = String(url).replace('https://example.test/api/', '');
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
		clock,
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
			notingEnabled: true,
			chartEnabled: true,
			keywordEnabled: false,
			reversiEnabled: options.reversiEnabled ?? true,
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

	const emitChannel = (channelName, type, body) => {
		const ws = sockets[0];
		const conn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === channelName);
		assert.ok(conn, `channel ${channelName} should be connected`);
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: conn.body.id, type, body } }));
	};

	const sendMention = async (id, text, extra = {}) => {
		emitChannel('main', 'mention', {
			id,
			createdAt: '2026-12-21T15:30:00.000Z',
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

	return { runtime, repos, clock, scheduler, apiCalls, sockets, emitChannel, sendMention };
}

test('fortune: v2-base は upstream と同一 seed・乱数消費順(blessing -> genItem)で完全一致する', async () => {
	// 2026-12-22 00:30 JST (UTC では 12/21) でも JST 12/22 (month0=11, day=22) が使われる
	const now = Date.parse('2026-12-22T00:30:00+09:00');
	const h = createHarness({ nowMs: now });
	try {
		h.runtime.registerModule(createFortuneModule());
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['fortune'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		await h.sendMention('f1', '@ai おみくじ', { userId: 'user-fortune-1' });
		const expectedRng = seedrandom('2026/11/22@user-fortune-1');
		const expectedOmikuji = BLESSING[Math.floor(expectedRng() * BLESSING.length)];
		const expectedItem = genItem(expectedRng);
		const expectedText = `**${expectedOmikuji}🎉**\nラッキーアイテム: ${expectedItem}`;

		const reply = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.replyId === 'f1');
		assert.ok(reply);
		assert.equal(reply.body.text, expectedText);
		assert.equal(reply.body.cw, '私が今日のあなたの運勢を占いました...');
	} finally {
		await h.runtime.stop();
	}
});

test('fortune: itemProvider 拡張ポイントに当日 JST 0時カットオフが渡される', async () => {
	const now = Date.parse('2026-12-22T15:00:00+09:00');
	let capturedOpts = null;
	const h = createHarness({
		nowMs: now,
		extensions: {
			itemProvider: (_rng, opts) => {
				capturedOpts = opts;
				return '学習語句アイテム';
			},
		},
	});
	try {
		h.runtime.registerModule(createFortuneModule());
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['fortune'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		await h.sendMention('f2', '@ai 今日の運勢');
		assert.equal(capturedOpts.source, 'fortune');
		assert.equal(capturedOpts.cutoffMs, Date.parse('2026-12-22T00:00:00+09:00'));
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text.includes('学習語句アイテム')));
	} finally {
		await h.runtime.stop();
	}
});

test('guessing-game: 開始 -> 非数字 -> 大きい/小さい/Again -> 正解で onGameWin 発火', async () => {
	const wins = [];
	const h = createHarness({
		extensions: {
			onGameWin: (ev) => wins.push(ev),
		},
	});
	try {
		// rng=0.42 -> secret = 42
		h.runtime.registerModule(createGuessingGameModule({ rng: () => 0.42 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['guessing-game'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		await h.sendMention('g0', '@ai 数当て');
		const getLastCtxNoteId = () => h.repos.contexts.listAll()[0]?.noteId;

		// 非数字
		await h.sendMention('g1', '@ai わからん', { replyId: getLastCtxNoteId() });
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'g1' && c.body.text.includes('数字')));

		// 第三者の「やめる」や正解リプライは無視され、セッションは継続する
		await h.sendMention('g-other-cancel', '@ai やめる', {
			userId: 'u2',
			user: { id: 'u2', name: 'Bob', username: 'bob', host: null },
			replyId: getLastCtxNoteId(),
		});
		await h.sendMention('g-other-win', '@ai 42', {
			userId: 'u2',
			user: { id: 'u2', name: 'Bob', username: 'bob', host: null },
			replyId: getLastCtxNoteId(),
		});
		assert.equal(wins.length, 0);
		assert.equal(h.repos.gameSessions.listByType('guessing', 'active').length, 1);

		// 50 (大きい) -> もう一度 50 (Again)
		await h.sendMention('g2', '@ai 50', { replyId: getLastCtxNoteId() });
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'g2' && c.body.text === '50より小さいですね'));
		await h.sendMention('g3', '@ai 50', { replyId: getLastCtxNoteId() });
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'g3' && c.body.text === 'もう一度言いますが50より小さいですよ！'));

		// 42 (正解)
		await h.sendMention('g4', '@ai 42', { replyId: getLastCtxNoteId() });
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'g4' && c.body.text.includes('正解です🎉 (3回目で当てました)')));
		assert.equal(wins.length, 1);
		assert.equal(wins[0].game, 'guessing-game');
		assert.equal(wins[0].userId, 'u1');

		// チャット数当てコンテキストには 30 分 TTL と分離された key が付く
		const emitChat = async (id, text) => {
			h.emitChannel('main', 'newChatMessage', {
				id,
				createdAt: '',
				fromUserId: 'u1',
				fromUser: { id: 'u1', name: 'Alice', username: 'alice', host: null },
				text,
			});
			await new Promise((r) => setTimeout(r, 25));
		};
		await emitChat('ch-g0', '数当て');
		const chatCtx = h.repos.contexts.findByChatUser('u1');
		assert.ok(chatCtx);
		assert.ok(chatCtx.key?.startsWith('chat:u1:'));
		assert.equal(chatCtx.expiresAt, chatCtx.createdAt + 30 * 60 * 1000);

		// 推測のたびに TTL が 30 分延長される
		h.clock.advanceMs(10 * 60 * 1000);
		await emitChat('ch-g1', '10');
		const extendedCtx = h.repos.contexts.findByChatUser('u1');
		assert.ok(extendedCtx);
		assert.equal(extendedCtx.expiresAt, h.clock.nowMs() + 30 * 60 * 1000);

		// 30 分経過後はコンテキストが失効し、数字発言がゲームに吸われない
		const chatCountBeforeExpiry = h.apiCalls.filter((c) => c.endpoint === 'chat/messages/create-to-user').length;
		h.clock.advanceMs(30 * 60 * 1000 + 1);
		await emitChat('ch-g2', '42');
		assert.equal(h.repos.contexts.findByChatUser('u1'), undefined);
		assert.equal(
			h.apiCalls.filter((c) => c.endpoint === 'chat/messages/create-to-user').length,
			chatCountBeforeExpiry,
		);

		// sessionId 指定で見つからないとき、別の active セッションへフォールバックしない
		const straySessionId = 'stray-active-session';
		h.repos.gameSessions.upsert({
			id: straySessionId,
			gameType: 'guessing',
			status: 'active',
			data: { userId: 'u1', secret: 42, tries: [], isEnded: false, startedAt: h.clock.nowMs(), endedAt: null },
			createdAt: h.clock.nowMs(),
			updatedAt: h.clock.nowMs(),
		});
		h.repos.contexts.upsert({
			id: 'ctx-missing-session',
			isChat: true,
			noteId: null,
			userId: 'u1',
			module: 'guessing-game',
			key: 'chat:u1:missing',
			data: { sessionId: 'missing-session' },
			expiresAt: h.clock.nowMs() + 30 * 60 * 1000,
			createdAt: h.clock.nowMs(),
		});
		await emitChat('ch-g3', '42');
		assert.equal(h.repos.gameSessions.listByType('guessing', 'active').some((s) => s.id === straySessionId), true);
		assert.equal(h.repos.contexts.findByChatUser('u1'), undefined);
	} finally {
		await h.runtime.stop();
	}
});

test('kazutori: 開始 -> 投票(重複数字除外・二重投票拒否) -> 勝者決定 & onGameWin 発火', async () => {
	const wins = [];
	const h = createHarness({
		extensions: {
			onGameWin: (ev) => wins.push(ev),
		},
	});
	try {
		h.runtime.registerModule(createKazutoriModule({ crawlIntervalMs: 15 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['kazutori'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		await h.sendMention('k0', '@ai 数取り');
		const gamePostId = h.repos.contexts.listAll()[0].noteId;

		// u1=90, u2=90(被り), u3=75(単独最大)
		await h.sendMention('k1', '@ai 90', { replyId: gamePostId, userId: 'u1', user: { id: 'u1', name: 'A', username: 'u1', host: null } });
		// u1 二重投票 -> confused
		await h.sendMention('k1b', '@ai 80', { replyId: gamePostId, userId: 'u1', user: { id: 'u1', name: 'A', username: 'u1', host: null } });
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/reactions/create' && c.body.noteId === 'k1b' && c.body.reaction === 'confused'));

		await h.sendMention('k2', '@ai 90', { replyId: gamePostId, userId: 'u2', user: { id: 'u2', name: 'B', username: 'u2', host: null } });
		await h.sendMention('k3', '@ai 75', { replyId: gamePostId, userId: 'u3', user: { id: 'u3', name: 'C', username: 'u3', host: null } });

		// 10分経過で終了
		h.clock.advanceMs(10 * 60 * 1000 + 500);
		await new Promise((r) => setTimeout(r, 40));

		const finishCall = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.cw === 'ゲームの結果発表です！');
		assert.ok(finishCall);
		assert.ok(finishCall.body.text.includes('❌ 90:'));
		assert.ok(finishCall.body.text.includes('🎉 **75**: $[jelly @u3]'));
		assert.equal(wins.length, 1);
		assert.equal(wins[0].game, 'kazutori');
		assert.equal(wins[0].userId, 'u3');
	} finally {
		await h.runtime.stop();
	}
});

test('reversi worker_threads: 実 ESM Worker が8x8盤面で合法手を思考して返す', async () => {
	const workerUrl = new URL('../../built/builtin/modules/reversi/worker.js', import.meta.url);
	const worker = new Worker(workerUrl);
	const engine = new Game(STANDARD_8X8_MAP, { isLlotheo: false, canPutEverywhere: false, loopedBoard: false });

	try {
		const firstMove = await new Promise((resolve, reject) => {
			worker.once('message', resolve);
			worker.once('error', reject);
			worker.postMessage({
				type: 'init',
				map: STANDARD_8X8_MAP,
				opts: { isLlotheo: false, canPutEverywhere: false, loopedBoard: false },
				botColor: true, // 黒(先手)
				strength: 2,
			});
		});

		assert.equal(firstMove.type, 'move');
		assert.equal(engine.canPut(true, firstMove.pos), true);
		engine.putStone(firstMove.pos);

		// 相手(白)の合法手を1つ打って Worker の応手をもらう
		const whiteLegal = engine.getPuttablePlaces(false)[0];
		engine.putStone(whiteLegal);

		const secondMove = await new Promise((resolve, reject) => {
			worker.once('message', resolve);
			worker.once('error', reject);
			worker.postMessage({ type: 'applyMove', pos: whiteLegal });
		});

		assert.equal(secondMove.type, 'move');
		assert.equal(engine.canPut(true, secondMove.pos), true);
	} finally {
		await worker.terminate();
	}
});

test('reversi module: メンション受付・実 Worker 対局・putStone・終了時親愛度UPとクリーン終了', async () => {
	const wins = [];
	const h = createHarness({
		reversiEnabled: true,
		extensions: {
			onGameWin: (ev) => wins.push(ev),
		},
	});
	try {
		h.runtime.registerModule(createReversiModule({ putDelayMs: 10, readyDelayMs: 10, thinkTimeoutMs: 5_000 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['reversi'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		// 接待メンション -> strength=0 & reversi/match
		await h.sendMention('rv0', '@ai 接待リバーシしよう');
		assert.equal(h.repos.friends.getByUserId('u1').reversiStrength, 0);
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'reversi/match' && c.body.userId === 'u1'));

		const gameObj = {
			id: 'game-1',
			user1Id: 'bot',
			user2Id: 'u1',
			user1: { id: 'bot', name: '藍', username: 'ai', host: null },
			user2: { id: 'u1', name: 'Alice', username: 'alice', host: null },
			black: 1, // bot が黒(先手)
			map: STANDARD_8X8_MAP,
			isLlotheo: false,
			canPutEverywhere: false,
			loopedBoard: false,
		};

		// matched -> reversiGame チャンネル接続
		h.emitChannel('reversi', 'matched', { game: gameObj });
		await new Promise((r) => setTimeout(r, 25));

		const ws = h.sockets[0];
		const gameConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'reversiGame');
		assert.ok(gameConn);

		// started -> 実 Worker が思考して putStone を送信
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: gameConn.body.id, type: 'started', body: { game: gameObj } } }));
		await new Promise((r) => setTimeout(r, 250));

		const putCmd = ws.sent.find((m) => m.type === 'ch' && m.body.id === gameConn.body.id && m.body.type === 'putStone');
		assert.ok(putCmd, 'Worker should send putStone command');

		// ended (u1 勝利) -> 結果投稿・親愛度+1・onGameWin・チャンネル切断
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: gameConn.body.id, type: 'ended', body: { game: gameObj, winnerId: 'u1' } } }));
		await new Promise((r) => setTimeout(r, 40));

		assert.equal(h.repos.friends.getByUserId('u1').love, 1);
		assert.equal(wins.length, 1);
		assert.equal(wins[0].game, 'reversi');
		assert.ok(ws.sent.some((m) => m.type === 'disconnect' && m.body.id === gameConn.body.id));
	} finally {
		await h.runtime.stop();
	}
});

test('reversi engine.ts: undo完全復元・loopedBoard・isLlotheo勝者・黒初手不可の初期手番', () => {
	// 1. undo で盤面と手番が完全に戻る
	const g = new Game(STANDARD_8X8_MAP, { isLlotheo: false, canPutEverywhere: false, loopedBoard: false });
	const beforeBoard = [...g.board];
	const beforeTurn = g.turn;
	const move = g.getPuttablePlaces(true)[0];
	g.putStone(move);
	assert.notDeepEqual(g.board, beforeBoard);
	g.undo();
	assert.deepEqual(g.board, beforeBoard);
	assert.equal(g.turn, beforeTurn);

	// 2. 黒が初手を打てない盤面は初期手番が白(false)になる
	const whiteFirstMap = ['wb--', '----', '----', '----'];
	const gWhiteFirst = new Game(whiteFirstMap, { isLlotheo: false, canPutEverywhere: false, loopedBoard: false });
	assert.equal(gWhiteFirst.turn, false);

	// 3. loopedBoard: 盤面端を跨いで挟める (pos=3 の右 -> 0(w) -> 1(b))
	const loopMap = ['wb--'];
	const gLoop = new Game(loopMap, { isLlotheo: false, canPutEverywhere: false, loopedBoard: true });
	assert.equal(gLoop.canPut(true, 3), true);

	// 4. isLlotheo: 石が少ない方が勝者
	const endMap = ['bbw'];
	const gNormal = new Game(endMap, { isLlotheo: false, canPutEverywhere: false, loopedBoard: false });
	const gLlotheo = new Game(endMap, { isLlotheo: true, canPutEverywhere: false, loopedBoard: false });
	assert.equal(gNormal.isEnded, true);
	assert.equal(gNormal.winner, true); // 黒2 vs 白1 -> 通常は黒勝ち
	assert.equal(gLlotheo.winner, false); // ロセオは白勝ち
});

test('reversi 回帰: 藍がパスする局面でタイムアウト切断されない & ストリーム再接続時にクリーン終了 & surrendered/引き分け', async () => {
	const h = createHarness({ reversiEnabled: true });
	try {
		// thinkTimeoutMs を短め(120ms)にして、パス局面でも切断されないことを検証
		h.runtime.registerModule(createReversiModule({ putDelayMs: 5, readyDelayMs: 5, thinkTimeoutMs: 120 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['reversi'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		// 黒(相手)が pos=2 に打つと白(藍)がパスになり黒の手番が続く盤面
		const passMap = ['bw--', 'bb--', '-w--', '----'];
		const gamePass = {
			id: 'game-pass',
			user1Id: 'u1',
			user2Id: 'bot',
			user1: { id: 'u1', name: 'Alice[test]', username: 'alice', host: null },
			user2: { id: 'bot', name: '藍', username: 'ai', host: null },
			black: 1, // u1(黒)が先手、bot(白)が後手
			map: passMap,
			isLlotheo: false,
			canPutEverywhere: false,
			loopedBoard: false,
		};

		h.emitChannel('reversi', 'matched', { game: gamePass });
		await new Promise((r) => setTimeout(r, 15));
		const ws = h.sockets[0];
		const conn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'reversiGame');
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: conn.body.id, type: 'started', body: { game: gamePass } } }));
		await new Promise((r) => setTimeout(r, 40));

		// 相手(黒)が pos=2 に打つ -> 藍(白)はパス(idle 返却)
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: conn.body.id, type: 'log', body: { id: 'op-1', operation: 'put', pos: 2 } } }));
		// thinkTimeoutMs(120ms) より長く待っても disconnect されない！
		await new Promise((r) => setTimeout(r, 180));
		assert.equal(
			ws.sent.some((m) => m.type === 'disconnect' && m.body.id === conn.body.id),
			false,
			'Bot must not abandon game on pass turn',
		);

		// surrendered で終了 -> 投了セリフ & 角括弧入り表示名が username にフォールバックされる
		ws.emit(
			'message',
			JSON.stringify({
				type: 'channel',
				body: { id: conn.body.id, type: 'ended', body: { game: { ...gamePass, surrendered: 'u1' }, winnerId: 'bot' } },
			}),
		);
		await new Promise((r) => setTimeout(r, 30));
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text?.includes('投了しちゃいました')));
		const surrenderedCall = h.apiCalls.find((c) => c.endpoint === 'notes/create' && c.body.text?.includes('投了しちゃいました'));
		assert.ok(!surrenderedCall.body.text.includes('Alice[test]'), 'Raw brackets should be neutralized via MfmService');
		assert.ok(surrenderedCall.body.text.includes('Alice［test］'));

		// ストリーム再接続時に進行中セッションが切断・片付けされる
		const gameReconn = { ...gamePass, id: 'game-reconn' };
		h.emitChannel('reversi', 'matched', { game: gameReconn });
		await new Promise((r) => setTimeout(r, 15));
		const conn2 = ws.sent.filter((m) => m.type === 'connect' && m.body.channel === 'reversiGame')[1];
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: conn2.body.id, type: 'started', body: { game: gameReconn } } }));
		await new Promise((r) => setTimeout(r, 20));
		// 同じセッションに started を2回送っても、旧 Worker の terminate で投了(surrender)しないこと
		const gameReconnBotFirst = { ...gameReconn, black: 2, map: STANDARD_8X8_MAP };
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: conn2.body.id, type: 'started', body: { game: gameReconnBotFirst } } }));
		await new Promise((r) => setTimeout(r, 150));
		assert.equal(
			ws.sent.some((m) => m.type === 'ch' && m.body.id === conn2.body.id && m.body.type === 'surrender'),
			false,
			'Second started must not trigger surrender from terminated previous worker',
		);
		assert.ok(
			ws.sent.some((m) => m.type === 'ch' && m.body.id === conn2.body.id && m.body.type === 'putStone'),
			'Second worker should putStone normally',
		);

		// 再接続を擬似発火(open)
		ws.emit('open');
		await new Promise((r) => setTimeout(r, 25));
		assert.ok(ws.sent.some((m) => m.type === 'disconnect' && m.body.id === conn2.body.id));
	} finally {
		await h.runtime.stop();
	}
});

test('guessing-game & kazutori 追加境界ケース: 中断(やめ)・お流れ・alreadyStarted・matakondo', async () => {
	const h = createHarness();
	try {
		h.runtime.registerModules([
			createGuessingGameModule({ rng: () => 0.5 }),
			createKazutoriModule({ crawlIntervalMs: 15 }),
		]);
		h.runtime.start({
			stages: {
				SYSTEM_MASTER: [],
				PRE_TALK_FEATURE: [],
				NATURAL_TALK: [],
				POST_TALK_FEATURE: ['guessing-game', 'kazutori'],
			},
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		// guessing-game: 「やめ」で中断しセッションが ended になる
		await h.sendMention('gc0', '@ai 数当て');
		const ctxNoteId = h.repos.contexts.listAll().find((c) => c.module === 'guessing-game').noteId;
		await h.sendMention('gc1', '@ai やめる', { replyId: ctxNoteId });
		assert.equal(h.repos.gameSessions.listByType('guessing', 'active').length, 0);
		assert.equal(h.repos.gameSessions.listByType('guessing', 'ended').length, 1);

		// kazutori: 開始 -> 進行中に再要求で alreadyStarted -> 0票でお流れ -> 1時間以内に再要求で matakondo
		await h.sendMention('kz0', '@ai 数取り');
		await h.sendMention('kz-dup', '@ai 数取り');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'kz-dup' && c.body.text.includes('今ちょうど')));

		h.clock.advanceMs(10 * 60 * 1000 + 500);
		await new Promise((r) => setTimeout(r, 40));
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.text.includes('集まらなかった')));

		await h.sendMention('kz-soon', '@ai 数取り');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'kz-soon' && c.body.text.includes('また今度')));
	} finally {
		await h.runtime.stop();
	}
});

test('A1 & A2: reversi pageEvent/mentionHook の reversi/match 接続・二重開始防止・リモート URL', async () => {
	const gameObj = (id) => ({
		id,
		user1Id: 'bot',
		user2Id: 'u-remote',
		user1: { id: 'bot', name: '藍', username: 'ai', host: null },
		user2: { id: 'u-remote', name: 'Remote', username: 'rem', host: 'remote.example' },
		black: 0,
		map: STANDARD_8X8_MAP,
		isLlotheo: false,
		canPutEverywhere: false,
		loopedBoard: false,
	});
	const h = createHarness({
		onApi: (endpoint, body) => {
			if (endpoint === 'reversi/match') {
				return new Response(JSON.stringify(gameObj(body.userId === 'u-page' ? 'g-page' : 'g-mention')), { status: 200 });
			}
			return undefined;
		},
	});
	try {
		h.runtime.registerModule(createReversiModule({ readyDelayMs: 50, putDelayMs: 5, thinkTimeoutMs: 5000 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['reversi'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 20));
		const ws = h.sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');
		const revConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'reversi');

		// 1. pageEvent inviteReversi が旧 games/reversi/match ではなく reversi/match を呼びセッションを開始する
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: mainConn.body.id, type: 'pageEvent', body: { event: 'inviteReversi', user: { id: 'u-page' } } } }));
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(h.apiCalls.some((c) => c.endpoint === 'games/reversi/match'), false);
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'reversi/match' && c.body.userId === 'u-page'));
		const pageGameConns = ws.sent.filter((m) => m.type === 'connect' && m.body.channel === 'reversiGame' && m.body.params?.gameId === 'g-page');
		assert.equal(pageGameConns.length, 1);

		// 1b. mentionHook も reversi/match の戻り値からセッションを開始する
		await h.sendMention('rv-m1', '@ai リバーシ');
		await new Promise((r) => setTimeout(r, 30));

		assert.equal(h.apiCalls.some((c) => c.endpoint === 'games/reversi/match'), false);
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'reversi/match' && c.body.userId === 'u1'));
		const gameConnsBefore = ws.sent.filter((m) => m.type === 'connect' && m.body.channel === 'reversiGame' && m.body.params?.gameId === 'g-mention');
		assert.equal(gameConnsBefore.length, 1);

		// 2. 同じ game.id で matched が後から届いても二重接続しない
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: revConn.body.id, type: 'matched', body: { game: gameObj('g-mention') } } }));
		await new Promise((r) => setTimeout(r, 20));
		const gameConnsAfterDup = ws.sent.filter((m) => m.type === 'connect' && m.body.channel === 'reversiGame' && m.body.params?.gameId === 'g-mention');
		assert.equal(gameConnsAfterDup.length, 1);

		// 3. started -> リモート相手の URL に @username@remote.example が含まれる
		const gConnId = gameConnsBefore[0].body.id;
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: gConnId, type: 'started', body: { game: gameObj('g-mention') } } }));
		await new Promise((r) => setTimeout(r, 40));
		const startPost = h.apiCalls.find((c) => c.endpoint === 'notes/create' && !c.body.replyId && c.body.text?.includes('Remote'));
		assert.ok(startPost, 'start post should exist');
		assert.ok(startPost.body.text.includes('https://example.test/@rem@remote.example'), `unexpected text: ${startPost.body.text}`);

		// 4. ended 後の cleanup() で activeGameIds から解放され、再接続できる
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: gConnId, type: 'ended', body: { game: gameObj('g-mention'), winnerId: null } } }));
		await new Promise((r) => setTimeout(r, 40));
		ws.emit('message', JSON.stringify({ type: 'channel', body: { id: revConn.body.id, type: 'matched', body: { game: gameObj('g-mention') } } }));
		await new Promise((r) => setTimeout(r, 25));
		const gameConnsAfterEnd = ws.sent.filter((m) => m.type === 'connect' && m.body.channel === 'reversiGame' && m.body.params?.gameId === 'g-mention');
		assert.equal(gameConnsAfterEnd.length, 2);
	} finally {
		await h.runtime.stop();
	}
});

test('A2: reversi worker は終局の引き分け(winner=null)を負け(-score)ではなく0として評価する', async () => {
	// 4x4 盤面: bot(黒)の合法手は pos=11 (引き分け: 新評価=0) と pos=2 (負け: 旧評価=-10800) の2手。
	// 旧コード(引き分けを -10000 - whiteCount*100 扱い)では pos=2 が選ばれる。
	const map = [
		'bw-w',
		'wwbw',
		'wbw-',
		'b-bb',
	];
	const opts = { isLlotheo: false, canPutEverywhere: false, loopedBoard: false };
	const g = new Game(map, opts);
	assert.equal(g.turn, true);
	assert.deepEqual([...g.getPuttablePlaces(true)].sort((a, b) => a - b), [2, 11]);

	const res = await new Promise((resolve, reject) => {
		const w = new Worker(new URL('../../built/builtin/modules/reversi/worker.js', import.meta.url));
		w.once('message', (msg) => {
			void w.terminate();
			resolve(msg);
		});
		w.once('error', (err) => {
			void w.terminate();
			reject(err);
		});
		w.postMessage({ type: 'init', map, opts, botColor: true, strength: 5 });
	});

	assert.equal(res.type, 'move');
	assert.equal(res.pos, 11);
});

test('A6: guessing-game は 0〜100 を生成し、30分以内の重複開始をガード＆期限切れ後は再開始できる', async () => {
	const h = createHarness();
	try {
		h.runtime.registerModule(createGuessingGameModule({ rng: () => 0.9999 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['guessing-game'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		// 1. rng=0.9999 -> secret=100
		await h.sendMention('gg-a6-1', '@ai 数当て');
		const active1 = h.repos.gameSessions.listByType('guessing', 'active');
		assert.equal(active1.length, 1);
		assert.equal(active1[0].data.secret, 100);

		// 2. 30分以内に再要求 -> alreadyStarted & active は1件のまま
		await h.sendMention('gg-a6-dup', '@ai 数当て');
		assert.ok(h.apiCalls.some((c) => c.endpoint === 'notes/create' && c.body.replyId === 'gg-a6-dup' && c.body.text.includes('既に始まってます')));
		assert.equal(h.repos.gameSessions.listByType('guessing', 'active').length, 1);

		// 3. 30分経過後に再要求 -> 旧セッションは ended になり新規セッションが開始される
		h.clock.advanceMs(30 * 60 * 1000);
		await h.sendMention('gg-a6-new', '@ai 数当て');
		const active2 = h.repos.gameSessions.listByType('guessing', 'active');
		const ended2 = h.repos.gameSessions.listByType('guessing', 'ended');
		assert.equal(active2.length, 1);
		assert.notEqual(active2[0].id, active1[0].id);
		assert.equal(ended2.length, 1);
		assert.equal(ended2[0].id, active1[0].id);
	} finally {
		await h.runtime.stop();
	}
});

test('A6: guessing-game は開始返信失敗時にセッションを ended に戻し、再開始できる', async () => {
	const h = createHarness({
		onApi: (endpoint) => {
			if (endpoint === 'notes/create') {
				return new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500 });
			}
			return undefined;
		},
	});
	try {
		h.runtime.registerModule(createGuessingGameModule({ rng: () => 0.25 }));
		h.runtime.start({
			stages: { SYSTEM_MASTER: [], PRE_TALK_FEATURE: [], NATURAL_TALK: [], POST_TALK_FEATURE: ['guessing-game'] },
			passiveOnly: [],
		});
		await new Promise((r) => setTimeout(r, 15));

		await h.sendMention('gg-fail-1', '@ai 数当て');
		assert.equal(h.repos.gameSessions.listByType('guessing', 'active').length, 0);
		assert.equal(h.repos.gameSessions.listByType('guessing', 'ended').length, 1);
	} finally {
		await h.runtime.stop();
	}
});
