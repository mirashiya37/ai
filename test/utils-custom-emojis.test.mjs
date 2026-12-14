// 共通: Gemini 向けカスタム絵文字キャッシュ・抽出・入力補足・出力検証(src/utils/custom-emojis.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	normalizeForEmojiMatch,
	buildCustomEmojiCatalog,
	lookupCustomEmoji,
	filterOutputEmojis,
	getCustomEmojiCatalog,
	extractQueryTerms,
	pickCustomEmojisForPrompt,
	formatCustomEmojiPromptSection,
	buildInputCustomEmojiHints,
	stripUnknownCustomEmojis,
} from '../built/utils/custom-emojis.js';

const hasSudachi = spawnSync('sh', ['-c', 'command -v sudachipy']).status === 0;

const SAMPLE_RAW = [
	{ name: 'ramen', category: '食べ物', aliases: ['らーめん', 'めん'], isSensitive: false },
	{ name: 'purin', category: '食べ物', aliases: ['ぷりん', 'すいーつ'], isSensitive: false },
	{ name: 'happy_cat', category: '感情', aliases: ['うれしい', 'ねこ', 'やったー'], isSensitive: false },
	{ name: 'ohayo', category: 'あいさつ', aliases: ['おはよう', 'あさ'], isSensitive: false },
	{ name: 'nsfw_item', category: 'その他', aliases: ['ひみつ'], isSensitive: true },
	{ name: 'NoAlias', category: null, aliases: [], isSensitive: false },
	{ name: '', category: '無効', aliases: ['むこう'] },
];

test('normalizeForEmojiMatch は NFKC・小文字・カタカナ→ひらがなに揃える', () => {
	assert.equal(normalizeForEmojiMatch('  ラーメンＲＡＭＥＮ  '), 'らーめんramen');
	assert.equal(normalizeForEmojiMatch('プリン'), 'ぷりん');
});

test('buildCustomEmojiCatalog と lookupCustomEmoji はカタログを正しく構築する', () => {
	const catalog = buildCustomEmojiCatalog(SAMPLE_RAW);
	assert.equal(catalog.all.length, 6);
	assert.equal(catalog.safe.length, 5);
	assert.equal(lookupCustomEmoji(catalog, 'ramen')?.name, 'ramen');
	assert.equal(lookupCustomEmoji(catalog, 'RAMEN')?.name, 'ramen');
	assert.equal(lookupCustomEmoji(catalog, 'noalias')?.name, 'NoAlias');
	assert.equal(lookupCustomEmoji(catalog, 'nsfw_item')?.isSensitive, true);
	assert.equal(lookupCustomEmoji(catalog, 'unknown'), undefined);
});

test('filterOutputEmojis はセンシティブを常に除外し、許可・除外カテゴリを適用する', () => {
	const catalog = buildCustomEmojiCatalog(SAMPLE_RAW);

	// フィルタなし: isSensitive のみ除外
	const allSafe = filterOutputEmojis(catalog);
	assert.deepEqual(allSafe.map(e => e.name), ['ramen', 'purin', 'happy_cat', 'ohayo', 'NoAlias']);

	// 許可カテゴリ指定
	const foodOnly = filterOutputEmojis(catalog, { categories: ['食べ物', '感情'] });
	assert.deepEqual(foodOnly.map(e => e.name), ['ramen', 'purin', 'happy_cat']);

	// 除外カテゴリ指定
	const noFood = filterOutputEmojis(catalog, { ignoredCategories: ['食べ物'] });
	assert.deepEqual(noFood.map(e => e.name), ['happy_cat', 'ohayo', 'NoAlias']);

	// 併用時は除外を優先
	const combined = filterOutputEmojis(catalog, {
		categories: ['食べ物', '感情'],
		ignoredCategories: ['食べ物'],
	});
	assert.deepEqual(combined.map(e => e.name), ['happy_cat']);
});

test('getCustomEmojiCatalog は30分キャッシュし、失敗時は1分後に再試行し前回キャッシュを維持する', async () => {
	let calls = 0;
	let failNext = false;
	const client = {
		api: async endpoint => {
			assert.equal(endpoint, 'emojis');
			calls++;
			if (failNext) throw new Error('network error');
			return { emojis: SAMPLE_RAW };
		},
		log: () => {},
	};

	const t0 = 1_000_000;
	const c1 = await getCustomEmojiCatalog(client, { now: t0 });
	assert.equal(calls, 1);
	assert.equal(c1?.safe.length, 5);

	// TTL 内は再取得しない
	const c2 = await getCustomEmojiCatalog(client, { now: t0 + 1000 * 60 * 10 });
	assert.equal(calls, 1);
	assert.equal(c2, c1);

	// 30分後に再取得、失敗しても前回キャッシュを返す
	failNext = true;
	const c3 = await getCustomEmojiCatalog(client, { now: t0 + 1000 * 60 * 31 });
	assert.equal(calls, 2);
	assert.equal(c3, c1);

	// 失敗直後(1分未満)は再取得せず前回キャッシュを返す
	const c4 = await getCustomEmojiCatalog(client, { now: t0 + 1000 * 60 * 31 + 30_000 });
	assert.equal(calls, 2);
	assert.equal(c4, c1);

	// 初回から失敗する別クライアント: 1分以内は再試行しない
	let failCalls = 0;
	const brokenClient = {
		api: async () => {
			failCalls++;
			throw new Error('boom');
		},
		log: () => {},
	};
	assert.equal(await getCustomEmojiCatalog(brokenClient, { now: t0 }), null);
	assert.equal(failCalls, 1);
	assert.equal(await getCustomEmojiCatalog(brokenClient, { now: t0 + 30_000 }), null);
	assert.equal(failCalls, 1);
	assert.equal(await getCustomEmojiCatalog(brokenClient, { now: t0 + 61_000 }), null);
	assert.equal(failCalls, 2);
});

test('extractQueryTerms は Sudachi の読みをひらがな抽出し、失敗時はフォールバックする', async () => {
	const terms = await extractQueryTerms('今日は美味しいラーメンを食べた :ramen: https://example.com', {
		analyzeTokens: async texts => {
			assert.equal(texts.length, 1);
			assert.doesNotMatch(texts[0], /https?:\/\//);
			assert.doesNotMatch(texts[0], /:ramen:/);
			return [[
				['今日', '名詞', '普通名詞', '*', '*', '*', '*', '今日', 'キョウ'],
				['は', '助詞', '係助詞', '*', '*', '*', '*', 'は', 'ハ'],
				['美味しい', '形容詞', '一般', '*', '*', '*', '*', '美味しい', 'オイシイ'],
				['ラーメン', '名詞', '普通名詞', '*', '*', '*', '*', 'ラーメン', 'ラーメン'],
				['を', '助詞', '格助詞', '*', '*', '*', '*', 'を', 'ヲ'],
				['食べ', '動詞', '一般', '*', '*', '*', '*', '食べる', 'タベ'],
				['た', '助動詞', '*', '*', '*', '*', '*', 'た', 'タ'],
			]];
		},
	});
	assert.ok(terms.includes('きょう'));
	assert.ok(terms.includes('おいしい'));
	assert.ok(terms.includes('らーめん'));
	assert.ok(terms.includes('たべ'));
	assert.ok(terms.includes('食べる'));
	assert.ok(!terms.includes('は'));

	// Sudachi がエラーになってもかな・英数字語句をフォールバック抽出する
	const fallback = await extractQueryTerms('プリンとらーめん食べたい！', {
		analyzeTokens: async () => { throw new Error('sudachipy not found'); },
	});
	assert.ok(fallback.includes('ぷりん'));
	assert.ok(fallback.some(t => t.includes('らーめん')));
});

test('extractQueryTerms は本物の Sudachi で漢字の読みをひらがな抽出できる', { skip: !hasSudachi && 'sudachipy が入っていない' }, async () => {
	const terms = await extractQueryTerms('美味しい猫と朝ごはん');
	assert.ok(terms.includes('おいしい'));
	assert.ok(terms.includes('ねこ'));
});

test('pickCustomEmojisForPrompt は関連絵文字を優先抽出し残りをランダム補完する', () => {
	const manyRaw = [
		...SAMPLE_RAW.filter(e => e.name && !e.isSensitive),
		...Array.from({ length: 60 }, (_, i) => ({
			name: `other_${i}`,
			category: 'その他',
			aliases: [`そのた${i}`],
			isSensitive: false,
		})),
	];
	const catalog = buildCustomEmojiCatalog(manyRaw);
	const picked = pickCustomEmojisForPrompt(catalog.safe, ['らーめん', 'ねこ'], {
		maxTotal: 10,
		maxMatched: 5,
		random: () => 0.5,
	});
	assert.equal(picked.length, 10);
	assert.equal(new Set(picked.map(e => e.name)).size, 10);
	// マッチした ramen と happy_cat が先頭に含まれる
	const top2 = picked.slice(0, 2).map(e => e.name).sort();
	assert.deepEqual(top2, ['happy_cat', 'ramen']);
});

test('formatCustomEmojiPromptSection は候補一覧と使用ルールを整形する', () => {
	const catalog = buildCustomEmojiCatalog(SAMPLE_RAW);
	assert.equal(formatCustomEmojiPromptSection([]), '');
	const section = formatCustomEmojiPromptSection(catalog.safe.slice(0, 2), { maxPerReply: 2 });
	assert.match(section, /:ramen:\(らーめん,めん\)/);
	assert.match(section, /:purin:\(ぷりん,すいーつ\)/);
	assert.match(section, /最大2個/);
});

test('buildInputCustomEmojiHints は投稿内のカスタム絵文字のエイリアスを補足する', () => {
	const catalog = buildCustomEmojiCatalog(SAMPLE_RAW);
	const hints = buildInputCustomEmojiHints(
		[
			'今日は :ramen: と :HAPPY_CAT: を食べた！ `code :purin:` https://example.com/:ohayo: :unknown: :NoAlias:',
			'引用: :ramen: 最高',
		],
		catalog,
	);
	assert.match(hints, /:ramen: = らーめん、めん/);
	assert.match(hints, /:happy_cat: = うれしい、ねこ、やったー/);
	assert.doesNotMatch(hints, /:purin:/);
	assert.doesNotMatch(hints, /:ohayo:/);
	assert.doesNotMatch(hints, /:unknown:/);
	assert.doesNotMatch(hints, /:NoAlias:/);

	// 該当なしは空文字
	assert.equal(buildInputCustomEmojiHints(['ふつうの会話 12:34:56'], catalog), '');
});

test('stripUnknownCustomEmojis は存在しない・センシティブな絵文字だけ除去し、正当なものは残す', () => {
	const catalog = buildCustomEmojiCatalog(SAMPLE_RAW);

	// すべて正当ならそのまま返す
	const valid = 'こんにちは :ramen: 美味しそう！ 12:34:56';
	assert.equal(stripUnknownCustomEmojis(valid, catalog), valid);

	// 存在しない絵文字とセンシティブ絵文字を除去し、大文字小文字を正規化、コードとURLは維持
	const mixed = 'やったー :HAPPY_CAT: と :fake_emoji: と :nsfw_item: `code :fake_emoji:` https://example.com/:fake:';
	const cleaned = stripUnknownCustomEmojis(mixed, catalog);
	assert.match(cleaned, /:happy_cat:/);
	assert.doesNotMatch(cleaned, /(?<!code ):fake_emoji:/);
	assert.doesNotMatch(cleaned, /:nsfw_item:/);
	assert.match(cleaned, /`code :fake_emoji:`/);
	assert.match(cleaned, /https:\/\/example\.com\/:fake:/);
});
