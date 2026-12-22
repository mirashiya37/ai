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
	DISAPPOINTED_REACTION,
	KNOW_GEMINI_RATE,
	KNOW_LEARN_RATE,
	extractKnowWord,
	hasLearnedWord,
	validateLearnableWord,
	containsPersonNameToken,
	containsNounToken,
	createKnowModule,
} from '../../built/extensions/know/index.js';
import { LEARNED_REACTION } from '../../built/extensions/vocabulary-ext/index.js';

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

test('know/parse: 質問抽出・除外語・NFKC/形容詞語幹照合・学習可能語検証', () => {
	assert.equal(extractKnowWord('ラーメンって知ってる？'), 'ラーメン');
	assert.equal(extractKnowWord('「YouTube」を知っていますか?'), 'YouTube');
	assert.equal(extractKnowWord('これって知ってる？'), null);
	assert.equal(extractKnowWord('私のこと知ってる？'), null);
	assert.equal(extractKnowWord('複数行\nラーメンって知ってる？'), null);
	assert.equal(extractKnowWord('$[x2 ラーメン]って知ってる？'), null);

	assert.equal(hasLearnedWord('ｙｏｕｔｕｂｅ', ['YouTube'], []), true);
	assert.equal(hasLearnedWord('シュール', [], ['シュールな']), true);
	assert.equal(hasLearnedWord('未知語', ['YouTube'], ['シュールな']), false);

	assert.equal(validateLearnableWord('ＡＩ鯖', new Set()), 'AI鯖');
	assert.equal(validateLearnableWord('あ', new Set()), null);
	assert.equal(validateLearnableWord('あああ', new Set()), null);
	assert.equal(validateLearnableWord('禁止語', new Set(['禁止語'])), null);

	assert.equal(
		containsPersonNameToken([['山田', '名詞', '固有名詞', '人名', '姓', '*', '*', '山田', 'ヤマダ']]),
		true,
	);
	assert.equal(
		containsPersonNameToken([['初音ミク', '名詞', '固有名詞', '人名', '一般', '*', '*', '初音ミク', 'ハツネミク']]),
		false,
	);
	assert.equal(
		containsNounToken([['ラーメン', '名詞', '普通名詞', '一般', '*', '*', '*', 'ラーメン', 'ラーメン']]),
		true,
	);
});

test('know module: 既知(15% Gemini豆知識)・未知(15%新規学習＋マスター通知)・同日繰り返し4段階(親愛度減＋リアクション)', async () => {
	assert.equal(KNOW_GEMINI_RATE, 0.15);
	assert.equal(KNOW_LEARN_RATE, 0.15);

	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T12:00:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const { factory, sockets } = createFakeWsFactory();
	repos.keywords.insertKeyword({ keyword: 'ラーメン', kind: 'common', learnedAt: 1000 });

	const apiCalls = [];
	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'users/show' && body.username === 'master') {
				return { id: 'u-master', username: 'master', host: null };
			}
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

	const llm = {
		async generateContent() {
			return { text: 'ラーメンは美味しい麺料理ですよ！', finishReason: 'STOP', raw: {} };
		},
	};

	const morph = {
		async tokenize(texts) {
			return texts.map((t) => {
				if (t === '山田') return [['山田', '名詞', '固有名詞', '人名', '姓', '*', '*', '山田', 'ヤマダ']];
				return [[t, '名詞', '固有名詞', '一般', '*', '*', '*', t, 'ヨミ']];
			});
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
			geminiProApiKey: 'test-key',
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
		llm,
		emojiCatalog: new CustomEmojiCatalogService({ fetchEmojis: async () => [], clock }),
		sleepFn: async () => {},
		refreshUserOnMessage: false,
	});

	// rng = 0.01 -> 5% 抽選に必ず当選
	runtime.registerModules([
		createKnowModule(
			{
				geminiModel: 'gemini-3.5-flash-lite',
				geminiCustomEmojiEnabled: false,
				geminiCustomEmojiCategories: [],
				geminiCustomEmojiIgnoredCategories: [],
			},
			{ rng: () => 0.14 },
		),
	]);
	runtime.start({
		stages: {
			SYSTEM_MASTER: [],
			PRE_TALK_FEATURE: ['know'],
			NATURAL_TALK: [],
			POST_TALK_FEATURE: [],
		},
		passiveOnly: [],
	});

	try {
		await new Promise((r) => setTimeout(r, 10));
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');
		const emitMention = (id, text, userId = 'u1') =>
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
							user: { id: userId, name: 'A', username: 'a', host: null },
							text,
							cw: null,
							visibility: 'public',
							replyId: null,
							renoteId: null,
						},
					},
				}),
			);

		// 1回目(既知・15%当選 -> Gemini 豆知識返信 + 💡リアクション)
		emitMention('k1', '@ai ラーメンって知ってる？');
		await new Promise((r) => setTimeout(r, 35));
		const r1 = apiCalls.find((c) => c.ep === 'notes/create' && c.body.replyId === 'k1');
		assert.equal(r1.body.text, 'ラーメンは美味しい麺料理ですよ！');
		assert.ok(apiCalls.some((c) => c.ep === 'notes/reactions/create' && c.body.noteId === 'k1' && c.body.reaction === '💡'));

		// 2回目(再確認)
		emitMention('k2', '@ai ラーメンって知ってる？');
		await new Promise((r) => setTimeout(r, 25));
		assert.ok(apiCalls.some((c) => c.ep === 'notes/create' && c.body.replyId === 'k2'));

		// 3回目(不機嫌 + confused)
		emitMention('k3', '@ai ラーメンって知ってる？');
		await new Promise((r) => setTimeout(r, 25));
		assert.ok(apiCalls.some((c) => c.ep === 'notes/reactions/create' && c.body.noteId === 'k3' && c.body.reaction === 'confused'));

		// 4回目(無視・親愛度減・:meow_disappointed:)
		const loveBefore = repos.friends.getByUserId('u1')?.love ?? 0;
		emitMention('k4', '@ai ラーメンって知ってる？');
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(apiCalls.some((c) => c.ep === 'notes/create' && c.body.replyId === 'k4'), false);
		assert.ok(
			apiCalls.some(
				(c) => c.ep === 'notes/reactions/create' && c.body.noteId === 'k4' && c.body.reaction === DISAPPOINTED_REACTION,
			),
		);
		assert.ok((repos.friends.getByUserId('u1')?.love ?? 0) < loveBefore);

		// 未知語句(15%当選 -> 新規学習 kind='taught' + マスター通知 + LEARNED_REACTION)
		emitMention('k5', '@ai ミスキーって知ってる？', 'u2');
		await new Promise((r) => setTimeout(r, 35));
		const learnedRec = repos.keywords.findKeywordsByNormalized('ミスキー')[0];
		assert.equal(learnedRec?.kind, 'taught');
		assert.ok(
			apiCalls.some(
				(c) => c.ep === 'notes/reactions/create' && c.body.noteId === 'k5' && c.body.reaction === LEARNED_REACTION,
			),
		);
		assert.ok(
			apiCalls.some(
				(c) => c.ep === 'chat/messages/create-to-user' && c.body.text.includes('会話から新しい言葉を覚えました'),
			),
		);

		// 人名(姓)は学習スキップ
		emitMention('k6', '@ai 山田って知ってる？', 'u3');
		await new Promise((r) => setTimeout(r, 35));
		assert.equal(repos.keywords.findKeywordsByNormalized('山田').length, 0);
	} finally {
		await runtime.stop();
		db.close();
	}
});
