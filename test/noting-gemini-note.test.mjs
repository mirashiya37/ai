// 独り言(noting)の Gemini 生成ヘルパー(src/modules/noting/gemini-note.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
	DEFAULT_GEMINI_NOTE_RATE,
	MAX_NOTE_LENGTH,
	MAX_RECENT_NOTES,
	MAX_RECENT_TOPICS,
	NOTING_TOPICS,
	appendRecentHistory,
	pickNotingTopic,
	normalizeGeminiNoteRate,
	pickHintKeywords,
	formatJstContext,
	buildNotingPrompt,
	sanitizeGeminiNote,
	generateGeminiNote,
} from '../built/modules/noting/gemini-note.js';
import { DEFAULT_GEMINI_MODEL } from '../built/modules/aichat/gemini-model.js';
import { buildCustomEmojiCatalog } from '../built/utils/custom-emojis.js';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');

test('normalizeGeminiNoteRate は 0〜1 以外を既定値に戻す', () => {
	assert.equal(normalizeGeminiNoteRate(0), 0);
	assert.equal(normalizeGeminiNoteRate(0.5), 0.5);
	assert.equal(normalizeGeminiNoteRate(1), 1);
	assert.equal(normalizeGeminiNoteRate(-0.1), DEFAULT_GEMINI_NOTE_RATE);
	assert.equal(normalizeGeminiNoteRate(1.1), DEFAULT_GEMINI_NOTE_RATE);
	assert.equal(normalizeGeminiNoteRate(NaN), DEFAULT_GEMINI_NOTE_RATE);
	assert.equal(normalizeGeminiNoteRate('0.5'), DEFAULT_GEMINI_NOTE_RATE);
	assert.equal(normalizeGeminiNoteRate(undefined), DEFAULT_GEMINI_NOTE_RATE);
});

test('pickHintKeywords は重複なく最大 count 件を選び、語句が多いときは最近覚えた末尾を優先する', () => {
	assert.deepEqual(pickHintKeywords([], 3), []);
	assert.deepEqual(pickHintKeywords(['りんご', 'みかん'], 3, () => 0), ['りんご', 'みかん']);
	const picked = pickHintKeywords(['a', 'b', 'c', 'd', 'e'], 3, () => 0);
	assert.equal(picked.length, 3);
	assert.equal(new Set(picked).size, 3);

	// 25語(古い順): 末尾20語(k5〜k24)から2語、全体残りから1語が選ばれる
	const many = Array.from({ length: 25 }, (_, i) => `k${i}`);
	const recentSet = new Set(many.slice(-20));
	const pickedMany = pickHintKeywords(many, 3, () => 0);
	assert.equal(pickedMany.length, 3);
	assert.equal(new Set(pickedMany).size, 3);
	const recentCount = pickedMany.filter(k => recentSet.has(k)).length;
	assert.ok(recentCount >= 2, `末尾20語から2語以上選ばれるはず: ${pickedMany.join(',')}`);
});

test('appendRecentHistory は空文字を無視し最新 limit 件だけを保持する', () => {
	assert.deepEqual(appendRecentHistory(['a', 'b'], '  ', 3), ['a', 'b']);
	assert.deepEqual(appendRecentHistory(['a', 'b', 'c'], 'd', 3), ['b', 'c', 'd']);
	assert.deepEqual(appendRecentHistory(['a', 'b'], 'c', 0), []);
});

test('pickNotingTopic は直近トピックとヒント無し時の keyword トピックを避ける', () => {
	// ヒント無しのときは useHintKeyword なトピックを選ばない
	for (let i = 0; i < 10; i++) {
		const t = pickNotingTopic({ hasHints: false, random: () => i / 10 });
		assert.notEqual(t.useHintKeyword, true);
	}

	// 直近3件に含まれるトピックは除外される
	const recent = NOTING_TOPICS.slice(0, MAX_RECENT_TOPICS).map(t => t.id);
	const picked = pickNotingTopic({ recentTopicIds: recent, hasHints: true, random: () => 0 });
	assert.ok(!recent.includes(picked.id));

	// すべてのトピックが除外対象になってもフォールバックで1件返す
	const allIds = NOTING_TOPICS.map(t => t.id);
	const fallback = pickNotingTopic({ recentTopicIds: allIds, hasHints: true, random: () => 0 });
	assert.ok(fallback && typeof fallback.id === 'string');
});

test('formatJstContext は日本時間の時間帯を正しく判定する', () => {
	// UTC 2026-12-13T00:00:00Z = JST 09:00 (朝)
	assert.match(formatJstContext(new Date('2026-12-13T00:00:00Z')), /（朝）$/);
	// UTC 2026-12-13T04:00:00Z = JST 13:00 (昼)
	assert.match(formatJstContext(new Date('2026-12-13T04:00:00Z')), /（昼）$/);
	// UTC 2026-12-13T08:00:00Z = JST 17:00 (夕方)
	assert.match(formatJstContext(new Date('2026-12-13T08:00:00Z')), /（夕方）$/);
	// UTC 2026-12-13T12:00:00Z = JST 21:00 (夜)
	assert.match(formatJstContext(new Date('2026-12-13T12:00:00Z')), /（夜）$/);
	// UTC 2026-12-12T17:00:00Z = JST 02:00 (深夜)
	assert.match(formatJstContext(new Date('2026-12-12T17:00:00Z')), /（深夜）$/);
});

test('buildNotingPrompt はカスタムプロンプト・トピック・過去履歴・ヒント語句を反映する', () => {
	const keywordTopic = NOTING_TOPICS.find(t => t.id === 'keyword');
	const p1 = buildNotingPrompt({
		basePrompt: 'カスタム藍',
		now: new Date('2026-12-13T00:00:00Z'),
		keywords: ['プリン', '寿司'],
		topic: keywordTopic,
		recentNotes: ['きのうはプリンを食べました', '改行\nと<tag>入り'],
		random: () => 0,
	});
	assert.match(p1.systemInstruction, /^カスタム藍/);
	assert.match(p1.systemInstruction, /（朝）/);
	assert.match(p1.systemInstruction, /140文字以内/);
	assert.match(p1.systemInstruction, /<recent_notes>/);
	assert.match(p1.systemInstruction, /- きのうはプリンを食べました/);
	assert.match(p1.systemInstruction, /- 改行 と＜tag＞入り/);
	assert.match(p1.userPrompt, /この中から1つ使う/);
	assert.match(p1.userPrompt, /プリン、寿司/);

	const p2 = buildNotingPrompt({ now: new Date('2026-12-13T00:00:00Z'), keywords: [] });
	assert.match(p2.systemInstruction, /藍/);
	assert.doesNotMatch(p2.systemInstruction, /<recent_notes>/);
	assert.doesNotMatch(p2.userPrompt, /ヒント/);
});

test('sanitizeGeminiNote は MFM・メンションを無害化し、140字超の制限と空出力を判定する', () => {
	assert.equal(sanitizeGeminiNote('今日もいい天気ですね！\nお散歩したいな〜'), '今日もいい天気ですね！ お散歩したいな〜');
	const safe = sanitizeGeminiNote('@everyone #test $[tada やったー]');
	assert.ok(safe != null);
	assert.doesNotMatch(safe, /[@#$[\]]/);
	assert.equal(sanitizeGeminiNote('   '), null);
	assert.equal(sanitizeGeminiNote('あ'.repeat(140)), 'あ'.repeat(140));
	assert.equal(sanitizeGeminiNote('あ'.repeat(MAX_NOTE_LENGTH)), 'あ'.repeat(MAX_NOTE_LENGTH));
	assert.equal(sanitizeGeminiNote('あ'.repeat(MAX_NOTE_LENGTH + 1)), null);
});

test('sanitizeGeminiNote はカスタム絵文字カタログがあるとき実在の非センシティブ絵文字だけ許可し文字数に含めない', () => {
	const catalog = buildCustomEmojiCatalog([
		{ name: 'purin', category: '食べ物', aliases: ['ぷりん'], isSensitive: false },
		{ name: 'very_long_custom_emoji_name_for_test', category: '食べ物', aliases: ['てすと'], isSensitive: false },
		{ name: 'nsfw_pic', category: 'その他', aliases: ['ひみつ'], isSensitive: true },
	]);
	const res = sanitizeGeminiNote(
		'プリン食べたいです :PURIN: :fake_emoji: :nsfw_pic: @everyone #tag $[tada わーい] https://example.com/:purin:',
		catalog,
	);
	assert.ok(res != null);
	assert.match(res, /:purin:/);
	assert.doesNotMatch(res, /:fake_emoji:/);
	assert.doesNotMatch(res, /:nsfw_pic:/);
	assert.doesNotMatch(res, /[@#$[\]]/);
	assert.doesNotMatch(res, /https?:\/\//);

	// 本文140文字 + 長いカスタム絵文字2個(生文字列は200文字超)でも本文が上限以内なので許可される
	const body140 = 'あ'.repeat(140);
	const withLongEmojis = `${body140} :very_long_custom_emoji_name_for_test: :very_long_custom_emoji_name_for_test:`;
	assert.ok(withLongEmojis.length > MAX_NOTE_LENGTH);
	assert.equal(sanitizeGeminiNote(withLongEmojis, catalog), withLongEmojis);

	// 本文が上限超過ならカスタム絵文字があっても弾かれる
	assert.equal(sanitizeGeminiNote(`${'あ'.repeat(MAX_NOTE_LENGTH + 1)} :purin:`, catalog), null);

	// 捏造絵文字のみ・実在絵文字のみで本文が空の出力は null を返す
	assert.equal(sanitizeGeminiNote(':fake_emoji:', catalog), null);
	assert.equal(sanitizeGeminiNote(':purin:', catalog), null);

	// 絵文字を極端に連打して生文字列上限を超える場合は弾かれる
	assert.equal(sanitizeGeminiNote(`あ ${':very_long_custom_emoji_name_for_test: '.repeat(20)}`, catalog), null);
});

test('generateGeminiNote はカスタム絵文字カタログ指定時に候補を渡し出力を検証する', async () => {
	// 30件以下のときは Sudachi を呼ばずに全件を候補に渡す
	const smallCatalog = buildCustomEmojiCatalog([
		{ name: 'purin', category: '食べ物', aliases: ['ぷりん'], isSensitive: false },
		{ name: 'ohayo', category: 'あいさつ', aliases: ['おはよう', 'あさ'], isSensitive: false },
		{ name: 'ignored_one', category: '文字', aliases: ['ぷりん'], isSensitive: false },
	]);
	let analyzeCalls = 0;
	let capturedSystem = '';
	const text = await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		keywords: ['プリン'],
		now: new Date('2026-12-13T00:00:00Z'), // JST 09:00 (朝)
		customEmojiCatalog: smallCatalog,
		customEmojiIgnoredCategories: ['文字'],
		analyzeTokens: async () => {
			analyzeCalls++;
			return [[['プリン', '名詞', '普通名詞', '*', '*', '*', '*', 'プリン', 'プリン']]];
		},
		postJson: async (_url, _key, payload) => {
			capturedSystem = payload.systemInstruction.parts[0].text;
			return {
				candidates: [{
					finishReason: 'STOP',
					content: { parts: [{ text: 'おはようございます :ohayo: プリン食べたい :purin: :fake:' }] },
				}],
			};
		},
	});
	assert.equal(analyzeCalls, 0);
	assert.match(capturedSystem, /:purin:\(ぷりん\)/);
	assert.match(capturedSystem, /:ohayo:\(おはよう,あさ\)/);
	assert.doesNotMatch(capturedSystem, /:ignored_one:/);
	assert.equal(text, 'おはようございます :ohayo: プリン食べたい :purin:');

	// 30件超のときは Sudachi でヒントの読みを抽出し関連絵文字を優先する
	const largeCatalog = buildCustomEmojiCatalog([
		{ name: 'purin', category: '食べ物', aliases: ['ぷりん'], isSensitive: false },
		...Array.from({ length: 40 }, (_, i) => ({
			name: `other_${i}`,
			category: 'その他',
			aliases: [`そのた${i}`],
			isSensitive: false,
		})),
	]);
	let largeAnalyzeCalls = 0;
	let largeCapturedSystem = '';
	await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		keywords: ['プリン'],
		now: new Date('2026-12-13T00:00:00Z'),
		customEmojiCatalog: largeCatalog,
		random: () => 0.5,
		analyzeTokens: async () => {
			largeAnalyzeCalls++;
			return [[['プリン', '名詞', '普通名詞', '*', '*', '*', '*', 'プリン', 'プリン']]];
		},
		postJson: async (_url, _key, payload) => {
			largeCapturedSystem = payload.systemInstruction.parts[0].text;
			return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'テスト :purin:' }] } }] };
		},
	});
	assert.equal(largeAnalyzeCalls, 1);
	assert.match(largeCapturedSystem, /:purin:\(ぷりん\)/);

	// 絵文字が30件超のとき、topic.emojiTerms に一致する絵文字も候補に優先される
	const topicCatalog = buildCustomEmojiCatalog([
		{ name: 'gohan_bowl', category: '食べ物', aliases: ['ごはん'], isSensitive: false },
		...Array.from({ length: 40 }, (_, i) => ({
			name: `other_${i}`,
			category: 'その他',
			aliases: [`そのた${i}`],
			isSensitive: false,
		})),
	]);
	const foodTopic = NOTING_TOPICS.find(t => t.id === 'food');
	let topicCapturedSystem = '';
	await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		keywords: [],
		topic: foodTopic,
		now: new Date('2026-12-13T12:00:00Z'), // 夜(periodTerms に ごはん は含まれない)
		customEmojiCatalog: topicCatalog,
		random: () => 0.5,
		postJson: async (_url, _key, payload) => {
			topicCapturedSystem = payload.systemInstruction.parts[0].text;
			return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'おなかすきました :gohan_bowl:' }] } }] };
		},
	});
	assert.match(topicCapturedSystem, /:gohan_bowl:\(ごはん\)/);
});

test('generateGeminiNote は recentNotes と recentTopicIds をプロンプトに反映する', async () => {
	const recentTopics = NOTING_TOPICS.slice(0, MAX_RECENT_TOPICS).map(t => t.id);
	let capturedPayload = null;
	const text = await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		keywords: ['プリン'],
		recentNotes: ['前回の独り言です'],
		recentTopicIds: recentTopics,
		random: () => 0,
		postJson: async (_url, _key, payload) => {
			capturedPayload = payload;
			return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '新しい話題の独り言です' }] } }] };
		},
	});
	assert.equal(text, '新しい話題の独り言です');
	const systemText = capturedPayload.systemInstruction.parts[0].text;
	const userText = capturedPayload.contents[0].parts[0].text;
	assert.match(systemText, /<recent_notes>/);
	assert.match(systemText, /- 前回の独り言です/);
	const expectedTopic = NOTING_TOPICS[MAX_RECENT_TOPICS];
	assert.ok(userText.startsWith(expectedTopic.instruction));
});

test('generateGeminiNote は最新モデルで生成し、失敗時は API キーを漏らさず null を返す', async () => {
	let capturedUrl = '';
	let capturedKey = '';
	let capturedPayload = null;
	const okText = await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		keywords: ['プリン'],
		postJson: async (url, key, payload) => {
			capturedUrl = url;
			capturedKey = key;
			capturedPayload = payload;
			return {
				candidates: [{
					finishReason: 'STOP',
					content: {
						parts: [
							{ thought: true, text: '内部思考は出力しない' },
							{ text: 'プリン食べたいですね〜' },
						],
					},
				}],
			};
		},
	});
	assert.equal(okText, 'プリン食べたいですね〜');
	assert.equal(capturedKey, 'SECRET-KEY-123');
	assert.match(capturedUrl, new RegExp(`/models/${DEFAULT_GEMINI_MODEL}:generateContent$`));
	assert.equal(capturedPayload?.generationConfig?.maxOutputTokens, 1024);

	// model 上書き
	let customUrl = '';
	await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		model: 'gemini-custom-model',
		postJson: async url => {
			customUrl = url;
			return { candidates: [{ content: { parts: [{ text: 'テスト' }] } }] };
		},
	});
	assert.match(customUrl, /\/models\/gemini-custom-model:generateContent$/);

	// API エラー時: null を返し、ログに API キーが出ない
	const logs = [];
	const errText = await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		log: m => logs.push(m),
		postJson: async () => {
			const err = new Error('Request failed with SECRET-KEY-123');
			err.response = { statusCode: 429 };
			throw err;
		},
	});
	assert.equal(errText, null);
	assert.equal(logs.length, 1);
	assert.match(logs[0], /HTTP 429/);
	assert.doesNotMatch(logs[0], /SECRET-KEY-123/);

	// 空レスポンス(no_parts)・空本文(empty)・長文(too_long)時は理由と finishReason をログし null を返す
	const skipLogs = [];
	const noParts = await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		log: m => skipLogs.push(m),
		postJson: async () => ({ candidates: [{ finishReason: 'MAX_TOKENS' }] }),
	});
	assert.equal(noParts, null);
	assert.match(skipLogs[0], /no_parts, finishReason=MAX_TOKENS/);

	const emptyBody = await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		log: m => skipLogs.push(m),
		postJson: async () => ({
			candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ thought: true, text: '思考だけ' }] } }],
		}),
	});
	assert.equal(emptyBody, null);
	assert.match(skipLogs[1], /empty, finishReason=MAX_TOKENS/);

	const tooLong = await generateGeminiNote({
		apiKey: 'SECRET-KEY-123',
		log: m => skipLogs.push(m),
		postJson: async () => ({
			candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'あ'.repeat(MAX_NOTE_LENGTH + 1) }] } }],
		}),
	});
	assert.equal(tooLong, null);
	assert.match(skipLogs[2], /too_long, finishReason=STOP/);
	assert.ok(skipLogs.every(l => !l.includes('SECRET-KEY-123') && !l.includes('思考だけ')));
});

test('Noting モジュールは設定に応じて Gemini 独り言とテンプレートを切り替える', { skip: !hasConfig && 'config.json がない' }, async () => {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const config = (await import('../built/config.js')).default;
	const Noting = (await import('../built/modules/noting/index.js')).default;

	const origEnabled = config.notingGeminiEnabled;
	const origRate = config.notingGeminiRate;
	const origKey = config.geminiProApiKey;

	try {
		const db = new loki('noting-gemini-test.json');
		const cols = {};
		const getCollection = (name, opts) => cols[name] ?? (cols[name] = db.addCollection(name, opts));
		const posts = [];
		const ai = {
			moduleData: getCollection('moduleData'),
			getCollection,
			log: () => {},
			post: async o => { posts.push(o.text); },
		};

		const mod = new Noting();
		mod.init(ai);

		let geminiCalls = 0;
		let nextGeminiResult = 'Geminiの独り言ですよ〜';
		const fetchedArgs = [];
		Object.defineProperty(mod, 'fetchGeminiNote', {
			configurable: true,
			value: async (topic, keywords) => {
				geminiCalls++;
				fetchedArgs.push({
					topic,
					keywords,
					recentNotes: mod.getData().recentGeminiNotes ?? [],
				});
				return nextGeminiResult;
			},
		});

		// 無効時は Gemini を呼ばずテンプレート投稿
		config.notingGeminiEnabled = false;
		config.notingGeminiRate = 1;
		config.geminiProApiKey = 'DUMMY-KEY';
		mod.post();
		assert.equal(geminiCalls, 0);
		assert.equal(posts.length, 1);

		// API キー未設定時も Gemini を呼ばずテンプレート投稿
		config.notingGeminiEnabled = true;
		config.geminiProApiKey = undefined;
		mod.post();
		assert.equal(geminiCalls, 0);
		assert.equal(posts.length, 2);

		// 有効かつ成功時は Gemini の本文を投稿し、履歴とトピックを記録する
		config.geminiProApiKey = 'DUMMY-KEY';
		await mod.postGeminiNote();
		assert.equal(geminiCalls, 1);
		assert.equal(posts.length, 3);
		assert.equal(posts[2], 'Geminiの独り言ですよ〜');
		assert.deepEqual(mod.getData().recentGeminiNotes, ['Geminiの独り言ですよ〜']);
		assert.equal(mod.getData().recentNotingTopics.length, 1);

		// 生成が null のときはテンプレートへフォールバックして1回だけ投稿し、Gemini 履歴は増やさない
		nextGeminiResult = null;
		await mod.postGeminiNote();
		assert.equal(geminiCalls, 2);
		assert.equal(posts.length, 4);
		assert.notEqual(posts[3], 'Geminiの独り言ですよ〜');
		assert.ok(typeof posts[3] === 'string' && posts[3].length > 0);
		assert.deepEqual(mod.getData().recentGeminiNotes, ['Geminiの独り言ですよ〜']);

		// 履歴は MAX_RECENT_NOTES / MAX_RECENT_TOPICS 件で上限管理される
		for (let i = 0; i < MAX_RECENT_NOTES + 3; i++) {
			nextGeminiResult = `独り言_${i}`;
			await mod.postGeminiNote();
		}
		assert.equal(mod.getData().recentGeminiNotes.length, MAX_RECENT_NOTES);
		assert.equal(mod.getData().recentGeminiNotes.at(-1), `独り言_${MAX_RECENT_NOTES + 2}`);
		assert.equal(mod.getData().recentNotingTopics.length, MAX_RECENT_TOPICS);

		// postGeminiNote が直近トピックを避けた topic と keywords を fetchGeminiNote へ渡し、前回履歴が参照できること
		const lastCall = fetchedArgs.at(-1);
		assert.ok(lastCall.topic && typeof lastCall.topic.id === 'string');
		assert.ok(Array.isArray(lastCall.keywords));
		assert.equal(lastCall.recentNotes.at(-1), `独り言_${MAX_RECENT_NOTES + 1}`);

		// ai.post が失敗したときは履歴に記録されない
		const beforeFailCount = mod.getData().recentGeminiNotes.length;
		const beforeFailLast = mod.getData().recentGeminiNotes.at(-1);
		const origPost = ai.post;
		ai.post = async () => { throw new Error('network error'); };
		nextGeminiResult = '失敗した独り言';
		await mod.postGeminiNote();
		ai.post = origPost;
		assert.equal(mod.getData().recentGeminiNotes.length, beforeFailCount);
		assert.equal(mod.getData().recentGeminiNotes.at(-1), beforeFailLast);
	} finally {
		config.notingGeminiEnabled = origEnabled;
		config.notingGeminiRate = origRate;
		config.geminiProApiKey = origKey;
	}
});
