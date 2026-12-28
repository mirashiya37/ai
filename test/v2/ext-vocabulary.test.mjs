import test from 'node:test';
import assert from 'node:assert/strict';
import seedrandom from 'seedrandom';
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
import { createKeywordModule } from '../../built/builtin/modules/keyword/index.js';
import { createFortuneModule } from '../../built/builtin/modules/fortune/index.js';
import {
	isBotNote,
	isLearnableCommonNoun,
	isLearnableProperNoun,
	isLearnableToken,
	isExcludedPersonNameToken,
	isPlaceNameToken,
	isExcludedAdjective,
	adjectiveBaseOf,
	compoundAdjectiveOf,
	adjectivesOf,
	kindOf,
	normalizeIgnoredKeywords,
	isTrendOovKatakanaNoun,
	trendKeywordsOf,
} from '../../built/extensions/vocabulary-ext/token-filter.js';
import {
	DEFAULT_PROPER_RATE,
	resolveProperRate,
	pickCandidate,
	pickAdjectiveCandidate,
} from '../../built/extensions/vocabulary-ext/pick-candidate.js';
import {
	KEYWORD_MAX_LENGTH,
	genItemWithKeyword,
	getLearnedKeywords,
	getLearnedAdjectives,
} from '../../built/extensions/vocabulary-ext/gen-item-with-keyword.js';
import {
	filterTrendKeywordsForLearning,
	learnTrendKeywords,
} from '../../built/extensions/vocabulary-ext/learn-trend-keywords.js';
import {
	LEARNED_REACTION,
	MIN_LEARN_MINUTES,
	MAX_LEARN_MINUTES,
	nextLearnDelay,
	createVocabularyExtension,
} from '../../built/extensions/vocabulary-ext/index.js';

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

test('vocabulary-ext/token-filter: 固有名詞・普通名詞・人名除外・形容詞・2トークン結合・OOVカタカナ', () => {
	const ignored = new Set(['禁句', '猫']);

	// 固有名詞と人名(姓・名除外 vs フルネーム一般)および地名(Sudachi「地名」/IPADIC「地域」)
	const properGeneral = ['任天堂', '名詞', '固有名詞', '一般', '*', '*', '*', '任天堂', 'ニンテンドウ'];
	const properPlaceIpadic = ['秋葉原', '名詞', '固有名詞', '地域', '一般', '*', '*', '秋葉原', 'アキハバラ'];
	const properPlaceSudachi = ['東京', '名詞', '固有名詞', '地名', '一般', '*', '*', '東京', 'トウキョウ'];
	const personFamily = ['山田', '名詞', '固有名詞', '人名', '姓', '*', '*', '山田', 'ヤマダ'];
	const personChar = ['初音ミク', '名詞', '固有名詞', '人名', '一般', '*', '*', '初音ミク', 'ハツネミク'];
	assert.equal(isLearnableProperNoun(properGeneral), true);
	assert.equal(isLearnableProperNoun(properPlaceIpadic), true);
	assert.equal(isLearnableProperNoun(properPlaceSudachi), true);
	assert.equal(isPlaceNameToken(properPlaceIpadic), true);
	assert.equal(isPlaceNameToken(properPlaceSudachi), true);
	assert.equal(isPlaceNameToken(properGeneral), false);
	assert.equal(isExcludedPersonNameToken(personFamily), true);
	assert.equal(isLearnableProperNoun(personFamily), false);
	assert.equal(isLearnableProperNoun(personChar), true);
	assert.equal(kindOf(properGeneral), 'proper');
	assert.equal(kindOf(personChar), 'proper');
	// 地名は通常学習では普通名詞枠('common')にまとめる
	assert.equal(kindOf(properPlaceIpadic), 'common');
	assert.equal(kindOf(properPlaceSudachi), 'common');

	// 普通名詞(3文字以上・ひらがな/英数字のみ除外)
	const commonOk = ['オムライス', '名詞', '普通名詞', '一般', '*', '*', '*', 'オムライス', 'オムライス'];
	const commonShort = ['天気', '名詞', '普通名詞', '一般', '*', '*', '*', '天気', 'テンキ'];
	const commonHira = ['ほんと', '名詞', '普通名詞', '一般', '*', '*', '*', 'ほんと', 'ホント'];
	const commonAlnum = ['site', '名詞', '普通名詞', '一般', '*', '*', '*', 'site', 'サイト'];
	assert.equal(isLearnableCommonNoun(commonOk), true);
	assert.equal(isLearnableCommonNoun(commonShort), false);
	assert.equal(isLearnableCommonNoun(commonHira), false);
	assert.equal(isLearnableCommonNoun(commonAlnum), false);
	assert.equal(kindOf(commonOk), 'common');

	// isLearnableToken (/forget 除外)
	const ignoredTok = ['禁句', '名詞', '固有名詞', '一般', '*', '*', '*', '禁句', 'キンク'];
	assert.equal(isLearnableToken(properPlaceIpadic, ignored), true);
	assert.equal(isLearnableToken(ignoredTok, ignored), false);

	// 形容詞・形状詞・除外リスト
	assert.equal(isExcludedAdjective('キモい'), true);
	assert.equal(isExcludedAdjective('最悪な'), true);
	assert.equal(isExcludedAdjective('尊い'), false);

	const adjOk = ['尊かっ', '形容詞', '一般', '*', '*', '形容詞', '連用形', '尊い', 'トウトイ'];
	const adjHiraShort = ['いい', '形容詞', '一般', '*', '*', '形容詞', '終止形', 'いい', 'イイ'];
	const adjExcluded = ['キモい', '形容詞', '一般', '*', '*', '形容詞', '終止形', 'キモい', 'キモイ'];
	const naAdjOk = ['シュール', '形状詞', '一般', '*', '*', '*', '*', 'シュール', 'シュール'];
	assert.equal(adjectiveBaseOf(adjOk, ignored), '尊い');
	assert.equal(adjectiveBaseOf(adjHiraShort, ignored), null);
	assert.equal(adjectiveBaseOf(adjExcluded, ignored), null);
	assert.equal(adjectiveBaseOf(naAdjOk, ignored), 'シュールな');

	// 2トークン結合 + 否定接頭辞スキップ
	const nounStar = ['宇宙', '名詞', '普通名詞', '一般', '*', '*', '*', '宇宙', 'ウチュウ'];
	const suffixTeki = ['的', '接尾辞', '形状詞的', '*', '*', '*', '*', '的', 'テキ'];
	const nounCat = ['猫', '名詞', '普通名詞', '一般', '*', '*', '*', '猫', 'ネコ'];
	const suffixPpoi = ['っぽい', '接尾辞', '形容詞的', '*', '*', '*', '*', 'っぽい', 'ッポイ'];
	const negPrefix = ['非', '接頭辞', '*', '*', '*', '*', '*', '非', 'ヒ'];
	assert.equal(compoundAdjectiveOf(nounStar, suffixTeki, ignored), '宇宙的な');
	assert.equal(compoundAdjectiveOf(nounCat, suffixPpoi, ignored), null); // ignored に '猫' がある
	assert.deepEqual(adjectivesOf([negPrefix, nounStar, suffixTeki], new Set()), []);
	assert.deepEqual(adjectivesOf([nounStar, suffixTeki], new Set()), ['宇宙的な']);

	// OOV カタカナ名詞 & trendKeywordsOf(地名と普通名詞は除外、一般固有名詞・キャラ名・OOVカタカナは残す)
	const oovKata = ['ブルアカ', '名詞', '普通名詞', '一般', '*', '*', '*', '*'];
	const oovRepeat = ['ーーー', '名詞', '普通名詞', '一般', '*', '*', '*', '*'];
	assert.equal(isTrendOovKatakanaNoun(oovKata), true);
	assert.equal(isTrendOovKatakanaNoun(oovRepeat), false);
	assert.deepEqual(
		trendKeywordsOf(
			[properGeneral, personChar, properPlaceIpadic, properPlaceSudachi, oovKata, commonOk],
			normalizeIgnoredKeywords(['  任天堂 ']),
		),
		['初音ミク', 'ブルアカ'],
	);

	// isBotNote
	assert.equal(isBotNote({ user: { isBot: true } }), true);
	assert.equal(isBotNote({ user: { isBot: false } }), false);
	assert.equal(isBotNote({}), false);
});

test('vocabulary-ext/pick-candidate & learn-interval: 比率制御・長い語優先・15〜45分ジッター', () => {
	assert.equal(resolveProperRate(0.8), 0.8);
	assert.equal(resolveProperRate(-1), DEFAULT_PROPER_RATE);
	assert.equal(resolveProperRate(NaN), DEFAULT_PROPER_RATE);

	const properShort = ['任天堂', '名詞', '固有名詞', '一般', '*', '*', '*', '任天堂', 'ニンテンドウ'];
	const properLong = ['スーパーマリオ', '名詞', '固有名詞', '一般', '*', '*', '*', 'スーパーマリオ', 'スーパーマリオ'];
	const place = ['秋葉原', '名詞', '固有名詞', '地名', '一般', '*', '*', '秋葉原', 'アキハバラ'];
	const common = ['オムライス', '名詞', '普通名詞', '一般', '*', '*', '*', 'オムライス', 'オムライス'];

	// properRate=1.0 -> 固有名詞プール(地名除く)、random()=0.99 -> 先頭(最長)が選ばれる
	const seq1 = [0.1, 0.99];
	let i1 = 0;
	const picked1 = pickCandidate([properShort, properLong, place, common], 1.0, () => seq1[i1++]);
	assert.equal(picked1[0], 'スーパーマリオ');

	// properRate=0.0 -> 普通名詞・地名プール(地名も common 枠に含まれる)
	const seq2 = [0.5, 0.99];
	let i2 = 0;
	const picked2 = pickCandidate([properShort, place], 0.0, () => seq2[i2++]);
	assert.equal(picked2[0], '秋葉原');

	// pickAdjectiveCandidate: 重複除去＋長い語優先
	assert.equal(pickAdjectiveCandidate(['熱い', '熱い', 'エモすぎる'], () => 0.99), 'エモすぎる');

	// nextLearnDelay
	assert.equal(nextLearnDelay(() => 0), MIN_LEARN_MINUTES * 60 * 1000);
	assert.equal(nextLearnDelay(() => 1), MAX_LEARN_MINUTES * 60 * 1000);
});

test('vocabulary-ext/gen-item-with-keyword: v1 互換ゴールデンベクタ一致・決定性 & ソート順検証', () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	try {
		// id 順と learnedAt 順が異なり、同一 learnedAt の複数語句を含むデータ
		repos.keywords.insertKeyword({ keyword: 'バナナ', kind: 'common', learnedAt: 2000 });
		repos.keywords.insertKeyword({ keyword: 'リンゴ', kind: 'common', learnedAt: 1000 });
		repos.keywords.insertKeyword({ keyword: 'アボカド', kind: 'common', learnedAt: 1000 });
		repos.keywords.insertKeyword({ keyword: '未来の語句', kind: 'proper', learnedAt: 5000 });

		repos.keywords.insertAdjective({ keyword: '尊い', learnedAt: 2000 });
		repos.keywords.insertAdjective({ keyword: 'シュールな', learnedAt: 1000 });
		repos.keywords.insertAdjective({ keyword: 'エモい', learnedAt: 1000 });

		const kws = getLearnedKeywords(repos.keywords, 3000);
		assert.deepEqual(kws, ['アボカド', 'リンゴ', 'バナナ']);

		const adjs = getLearnedAdjectives(repos.keywords, 3000);
		assert.deepEqual(adjs, ['エモい', 'シュールな', '尊い']);

		// v1 built/utils/gen-item-with-keyword.js と完全一致するゴールデンベクタ検証
		const expected = [
			['チョコ入りアボカド', 'チョコ入りアボカド', '愛妻アボカド'],
			['3日前のフロッピーディスク', '3日前のフロッピーディスク', 'デーモンコア'],
			['尊いリンゴ', '新品のリンゴ', '藍謹製リンゴ'],
			['デカタコの足', 'デカタコの足', '陽電子ナス'],
			['Apple製バナナ', 'Apple製バナナ', 'バナナ'],
		];
		for (let s = 0; s < expected.length; s++) {
			const seed = `fortune-regression-${s}`;
			assert.deepEqual(
				[
					genItemWithKeyword(kws, seedrandom(seed), adjs),
					genItemWithKeyword(kws, seedrandom(seed), []),
					genItemWithKeyword(kws, seedrandom(seed), adjs, { maxLength: 8 }),
				],
				expected[s],
			);
		}
		// 同一シードの決定性を確認
		for (let s = 0; s < 50; s++) {
			const seed = `fortune-regression-${s}`;
			assert.equal(
				genItemWithKeyword(kws, seedrandom(seed), adjs),
				genItemWithKeyword(kws, seedrandom(seed), adjs),
			);
		}
		assert.equal(KEYWORD_MAX_LENGTH, 10);
	} finally {
		db.close();
	}
});

test('vocabulary-ext/learn-trend-keywords: 重複・/forget除外・新規登録・既存はlearnedAt維持でrefreshedAt更新', () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	try {
		repos.keywords.addIgnored('NGワード', 100);
		repos.keywords.insertKeyword({ keyword: 'YouTube', kind: 'proper', learnedAt: 500 });

		const filtered = filterTrendKeywordsForLearning(repos.keywords, [
			'youtube',
			'YOUTUBE',
			'ｎｇワード',
			'ミスキー',
			'  ',
		]);
		assert.deepEqual(filtered, ['youtube', 'ミスキー']);

		const res = learnTrendKeywords(repos.keywords, ['youtube', 'ミスキー', 'NGワード'], { now: 9000 });
		assert.deepEqual(res.learned, ['ミスキー']);
		assert.deepEqual(res.refreshed, ['YouTube']);

		const yt = repos.keywords.findKeywordsByNormalized('youtube')[0];
		assert.equal(yt.learnedAt, 500);
		assert.equal(yt.refreshedAt, 9000);

		const mk = repos.keywords.findKeywordsByNormalized('ミスキー')[0];
		assert.equal(mk.kind, 'trend');
		assert.equal(mk.learnedAt, 9000);
	} finally {
		db.close();
	}
});

test('vocabulary-ext 統合: runLearn(フォロー中リアクション)・/keywords・/forget(形容詞派生削除)・日次忘却＆レポート・itemProvider MFM無害化', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	const repos = createRepositories(db);
	const clock = new FakeJstClock(Date.parse('2026-06-10T00:05:00+09:00'));
	const scheduler = new Scheduler({ clock, kv: repos.kv, timers: repos.timers, dailyPollMs: 60_000 });
	const router = new EventRouter({ contexts: repos.contexts, selfUserId: 'bot', clock, sleepFn: async () => {} });
	const { factory, sockets } = createFakeWsFactory();

	const apiCalls = [];
	const client = {
		async api(ep, body = {}) {
			apiCalls.push({ ep, body });
			if (ep === 'notes/global-timeline') {
				return [
					{
						id: 'n-bot',
						userId: 'u-bot',
						user: { id: 'u-bot', isBot: true },
						text: 'ボット語',
						visibility: 'public',
						cw: null,
					},
					{
						id: 'n-follow',
						userId: 'u-follow',
						user: { id: 'u-follow', isBot: false },
						text: '秋葉原って尊いね',
						visibility: 'public',
						cw: null,
					},
				];
			}
			if (ep === 'users/show') {
				if (body.username === 'master') return { id: 'u-master', username: 'master', host: null };
				return { id: body.userId, username: 'f', isFollowing: body.userId === 'u-follow' };
			}
			if (ep === 'notes/create') return { createdNote: { id: `p-${apiCalls.length}` } };
			if (ep === 'chat/messages/create-to-user') return { id: `c-${apiCalls.length}` };
			return {};
		},
		async upload() {
			return { id: 'f1' };
		},
	};

	const morph = {
		async tokenize(texts) {
			return texts.map(() => [
				['秋葉原', '名詞', '固有名詞', '地域', '一般', '*', '*', '秋葉原', 'アキハバラ'],
				['尊い', '形容詞', '一般', '*', '*', '形容詞', '終止形', '尊い', 'トウトイ'],
			]);
		},
		async dispose() {},
	};

	const vocabExt = createVocabularyExtension({ keywordProperRate: 0.6 }, { rng: () => 0.01 });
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
		morph,
		render: createRenderService(),
		llm: { async generate() { return null; } },
		emojiCatalog: { async getEmojis() { return []; }, invalidate() {} },
		sleepFn: async () => {},
		refreshUserOnMessage: false,
		extensions: {
			keywordPolicy: vocabExt.keywordPolicy,
			itemProvider: (rng, opts) => vocabExt.itemProvider(capturedCtx)(rng, opts),
			registerExtraJobs: (ctx) => {
				capturedCtx = ctx;
				vocabExt.registerDailyJobs(ctx);
			},
		},
	});

	runtime.registerModules([createKeywordModule({ rng: () => 0.01 }), createFortuneModule()]);
	runtime.start({
		stages: {
			SYSTEM_MASTER: ['keyword'],
			PRE_TALK_FEATURE: [],
			NATURAL_TALK: [],
			POST_TALK_FEATURE: ['fortune'],
		},
		passiveOnly: [],
	});

	try {
		// 1. runLearn: Bot除外・形容詞裏学習・固有名詞学習投稿・フォロー中リアクション
		await vocabExt.keywordPolicy.runLearn(capturedCtx, () => 0.01);
		assert.equal(repos.keywords.findKeywordsByNormalized('秋葉原').length, 1);
		assert.equal(repos.keywords.listAllAdjectives().some((a) => a.keyword === '尊い'), true);
		assert.equal(
			apiCalls.some(
				(c) =>
					c.ep === 'notes/reactions/create' &&
					c.body.noteId === 'n-follow' &&
					c.body.reaction === LEARNED_REACTION,
			),
			true,
		);

		// 2. /keywords & /forget(形容詞派生削除) & /unforget
		repos.keywords.insertAdjective({ keyword: '猫っぽい', learnedAt: clock.nowMs() });
		repos.keywords.insertAdjective({ keyword: '猫的な', learnedAt: clock.nowMs() });
		const ws = sockets[0];
		const mainConn = ws.sent.find((m) => m.type === 'connect' && m.body.channel === 'main');
		const emitMention = (id, text, username = 'master') =>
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
							userId: username === 'master' ? 'u-master' : 'u-other',
							user: { id: username === 'master' ? 'u-master' : 'u-other', name: 'M', username, host: null },
							text,
							cw: null,
							visibility: 'public',
							replyId: null,
							renoteId: null,
						},
					},
				}),
			);

		emitMention('m1', '@ai /keywords');
		await new Promise((r) => setTimeout(r, 25));
		const kwReply = apiCalls.find((c) => c.ep === 'notes/create' && c.body.replyId === 'm1');
		assert.ok(kwReply.body.text.includes('覚えている語句: 1個'));

		emitMention('m2', '@ai /forget 「猫」');
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(repos.keywords.listAllAdjectives().some((a) => a.keyword.startsWith('猫')), false);
		assert.equal(repos.keywords.isIgnored('猫'), true);

		emitMention('m3', '@ai /unforget 猫');
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(repos.keywords.isIgnored('猫'), false);

		// 3. itemProvider: fortune は MFM 無害化、poll は生文字列、rng 消費回数が同じ
		repos.keywords.insertKeyword({ keyword: '$[x2 危険]', kind: 'proper', learnedAt: 100 });
		const provider = vocabExt.itemProvider(capturedCtx);
		let fortuneCalls = 0;
		const fixedRng = () => {
			fortuneCalls += 1;
			return 0.0; // useKeyword=true, pick=0 -> index 0 ('$[x2 危険]'), no prefix
		};
		// 既存 '秋葉原' より古い learnedAt=100 の '$[x2 危険]' が index 0
		const fortuneOut = provider(fixedRng, { cutoffMs: clock.startOfJstDayMs(), source: 'fortune' });
		assert.equal(fortuneOut, capturedCtx.mfm.neutralize('$[x2 危険]'));
		let pollCalls = 0;
		const pollOut = provider(
			() => {
				pollCalls += 1;
				return 0.0;
			},
			{ cutoffMs: clock.startOfJstDayMs(), source: 'poll' },
		);
		assert.equal(pollOut, '$[x2 危険]');
		assert.equal(fortuneCalls, pollCalls);

		// 4. 日次忘却＆マスターレポート
		const oldMs = clock.nowMs() - 35 * 24 * 60 * 60 * 1000;
		repos.keywords.insertKeyword({ keyword: '古い語', kind: 'proper', learnedAt: oldMs });
		repos.keywords.insertKeyword({
			keyword: '再学習済み',
			kind: 'proper',
			learnedAt: oldMs,
			refreshedAt: clock.nowMs() - 1000,
		});
		repos.keywords.insertAdjective({ keyword: 'きもい', learnedAt: clock.nowMs() });

		const forgetRes = await vocabExt.runDailyForgetAndReport(capturedCtx, () => 0.01);
		assert.equal(forgetRes.forgottenKeywords >= 1, true);
		assert.equal(repos.keywords.findKeywordsByNormalized('古い語').length, 0);
		assert.equal(repos.keywords.findKeywordsByNormalized('再学習済み').length, 1);
		assert.equal(repos.keywords.listAllAdjectives().some((a) => a.keyword === 'きもい'), false);
		assert.equal(
			apiCalls.some(
				(c) =>
					c.ep === 'chat/messages/create-to-user' &&
					typeof c.body.text === 'string' &&
					c.body.text.includes('語句の学習のレポートです'),
			),
			true,
		);
	} finally {
		await runtime.stop();
		db.close();
	}
});
