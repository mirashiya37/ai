// 独り言(noting)の Gemini 生成ヘルパー(src/modules/noting/gemini-note.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
	DEFAULT_GEMINI_NOTE_RATE,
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

test('pickHintKeywords は重複なく最大 count 件を選ぶ', () => {
	assert.deepEqual(pickHintKeywords([], 3), []);
	assert.deepEqual(pickHintKeywords(['りんご', 'みかん'], 3, () => 0), ['りんご', 'みかん']);
	const picked = pickHintKeywords(['a', 'b', 'c', 'd', 'e'], 3, () => 0);
	assert.equal(picked.length, 3);
	assert.equal(new Set(picked).size, 3);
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

test('buildNotingPrompt はカスタムプロンプトとヒント語句を反映する', () => {
	const p1 = buildNotingPrompt({
		basePrompt: 'カスタム藍',
		now: new Date('2026-12-13T00:00:00Z'),
		keywords: ['プリン', '寿司'],
		random: () => 0,
	});
	assert.match(p1.systemInstruction, /^カスタム藍/);
	assert.match(p1.systemInstruction, /（朝）/);
	assert.match(p1.userPrompt, /プリン、寿司/);

	const p2 = buildNotingPrompt({ now: new Date('2026-12-13T00:00:00Z'), keywords: [] });
	assert.match(p2.systemInstruction, /藍/);
	assert.doesNotMatch(p2.userPrompt, /ヒント/);
});

test('sanitizeGeminiNote は MFM・メンションを無害化し、空や長文を弾く', () => {
	assert.equal(sanitizeGeminiNote('今日もいい天気ですね！\nお散歩したいな〜'), '今日もいい天気ですね！ お散歩したいな〜');
	const safe = sanitizeGeminiNote('@everyone #test $[tada やったー]');
	assert.ok(safe != null);
	assert.doesNotMatch(safe, /[@#$[\]]/);
	assert.equal(sanitizeGeminiNote('   '), null);
	assert.equal(sanitizeGeminiNote('あ'.repeat(201)), null);
});

test('sanitizeGeminiNote はカスタム絵文字カタログがあるとき実在の非センシティブ絵文字だけ許可する', () => {
	const catalog = buildCustomEmojiCatalog([
		{ name: 'purin', category: '食べ物', aliases: ['ぷりん'], isSensitive: false },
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

	// 捏造絵文字のみの出力は空になり null を返す
	assert.equal(sanitizeGeminiNote(':fake_emoji:', catalog), null);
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
			candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'あ'.repeat(201) }] } }],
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
		Object.defineProperty(mod, 'fetchGeminiNote', {
			configurable: true,
			value: async () => {
				geminiCalls++;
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

		// 有効かつ成功時は Gemini の本文を投稿
		config.geminiProApiKey = 'DUMMY-KEY';
		await mod.postGeminiNote();
		assert.equal(geminiCalls, 1);
		assert.equal(posts.length, 3);
		assert.equal(posts[2], 'Geminiの独り言ですよ〜');

		// 生成が null のときはテンプレートへフォールバックして1回だけ投稿
		nextGeminiResult = null;
		await mod.postGeminiNote();
		assert.equal(geminiCalls, 2);
		assert.equal(posts.length, 4);
		assert.notEqual(posts[3], 'Geminiの独り言ですよ〜');
		assert.ok(typeof posts[3] === 'string' && posts[3].length > 0);
	} finally {
		config.notingGeminiEnabled = origEnabled;
		config.notingGeminiRate = origRate;
		config.geminiProApiKey = origKey;
	}
});
