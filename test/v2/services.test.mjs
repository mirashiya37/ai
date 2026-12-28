import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
	buildCustomEmojiCatalog,
	createRenderService,
	CustomEmojiCatalogService,
	extractGeminiText,
	FakeJstClock,
	filterOutputEmojis,
	LlmApiError,
	LlmService,
	lookupCustomEmoji,
	MORPH_MAX_TEXT_LENGTH,
	normalizeMorphInput,
	parseSudachiLines,
	SudachiMorphService,
} from '../../built/core/index.js';

function hasRealSudachi() {
	try {
		execFileSync('sudachipy', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

test('parseSudachiLines & normalizeMorphInput: 現行 sudachi.ts と同じ IPADIC 互換トークン列と5000文字正規化', () => {
	const longText = 'あ'.repeat(6000) + '\n改行\tタブ';
	const norm = normalizeMorphInput(longText);
	assert.equal(norm.length, MORPH_MAX_TEXT_LENGTH);
	assert.equal(normalizeMorphInput('東京\nドーム\tライブ'), '東京 ドーム ライブ');

	const sampleLines = [
		'東京ドーム\t名詞,固有名詞,一般,*,*,*\t東京ドーム\t東京ドーム\tトウキョウドーム\t0\t[]',
		'ｗｗ\t名詞,普通名詞,一般,*,*,*\tｗｗ\tｗｗ\tww\t0\t[]',
		'ミクミク語\t名詞,普通名詞,一般,*,*,*\tミクミク語\tミクミク語\tミクミクゴ\t-1\t[]\t(OOV)',
		'EOS',
		'美味しい\t形容詞,一般,*,*,形容詞,終止形-一般\t美味しい\t美味しい\tオイシイ\t0\t[]',
		'EOS',
	];

	const parsed = parseSudachiLines(sampleLines);
	assert.equal(parsed.length, 2);
	// 正常カタカナ読みは9番目要素に付く
	assert.deepEqual(parsed[0][0], ['東京ドーム', '名詞', '固有名詞', '一般', '*', '*', '*', '東京ドーム', 'トウキョウドーム']);
	// 読みがカタカナでない語は読みを落とす
	assert.equal(parsed[0][1].length, 8);
	// OOV は読みを落とす
	assert.equal(parsed[0][2].length, 8);
	// 2文目
	assert.equal(parsed[1][0][0], '美味しい');
	assert.equal(parsed[1][0][8], 'オイシイ');
});

test('createRenderService: @napi-rs/canvas(Skia) で PNG バッファを生成できる', () => {
	const render = createRenderService({ fontPath: '/nonexistent/font.ttf' });
	assert.equal(render.fontFamily, 'sans-serif');

	const canvas = render.createCanvas(64, 32);
	const ctx = canvas.getContext('2d');
	ctx.fillStyle = '#434343';
	ctx.fillRect(0, 0, 64, 32);
	const png = canvas.toBuffer('image/png');
	// PNG マジックナンバー確認
	assert.deepEqual(png.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
});

test('LlmService: x-goog-api-key ヘッダー送信・thought 除外・エラー時のキー秘匿', async () => {
	const secretKey = 'SECRET_GEMINI_KEY_XYZ';
	let seenHeaders = null;
	let seenUrl = '';

	const service = new LlmService({
		fetchFn: async (url, init) => {
			seenUrl = String(url);
			seenHeaders = init?.headers;
			if (seenUrl.includes('error-model')) {
				return new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: secretKey } }), {
					status: 403,
				});
			}
			return new Response(
				JSON.stringify({
					candidates: [
						{
							content: {
								parts: [
									{ text: '内部思考', thought: true },
									{ text: 'こんにちは！' },
									{ text: '藍です。' },
								],
							},
						},
					],
				}),
				{ status: 200 },
			);
		},
	});

	const res = await service.generateContent({
		apiKey: secretKey,
		model: 'gemini-3.5-flash-lite',
		contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
	});

	assert.equal(res.text, 'こんにちは！藍です。');
	assert.ok(!seenUrl.includes(secretKey));
	assert.equal(seenHeaders['x-goog-api-key'], secretKey);

	await assert.rejects(
		() =>
			service.generateContent({
				apiKey: secretKey,
				model: 'error-model',
				contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
			}),
		(err) => {
			assert.ok(err instanceof LlmApiError);
			assert.equal(err.status, 403);
			assert.ok(!err.message.includes(secretKey));
			return true;
		},
	);

	assert.equal(extractGeminiText(null), '');
});

test('CustomEmojiCatalogService: 30分キャッシュ・失敗時1分リトライ・センシティブ/カテゴリフィルタ', async () => {
	const clock = new FakeJstClock(1_000_000);
	let fetchCalls = 0;
	let shouldFail = false;

	const svc = new CustomEmojiCatalogService({
		clock,
		fetchEmojis: async () => {
			fetchCalls++;
			if (shouldFail) throw new Error('offline');
			return [
				{ name: 'meow_sushi', category: '猫', aliases: ['寿司', 'スシ'], isSensitive: false },
				{ name: 'secret_nsfw', category: 'NSFW', aliases: ['秘密'], isSensitive: true },
				{ name: 'admin_only', category: '管理', aliases: [], isSensitive: false },
			];
		},
	});

	// 同時呼び出しは inflight で1回に集約
	const [c1, c2] = await Promise.all([svc.getCatalog(), svc.getCatalog()]);
	assert.equal(fetchCalls, 1);
	assert.equal(c1.all.length, 3);
	assert.equal(c2.safe.length, 2);
	assert.deepEqual(c1.byExact.get('meow_sushi').normalizedAliases, ['寿司', 'すし']);

	const filtered = filterOutputEmojis(c1, { categories: [' 猫 ', ' 管理 ', ''], ignoredCategories: [' 管理 '] });
	assert.deepEqual(
		filtered.map((e) => e.name),
		['meow_sushi'],
	);
	assert.equal(lookupCustomEmoji(c1, 'MEOW_SUSHI')?.name, 'meow_sushi');

	// 29分後はキャッシュヒット
	clock.advanceMs(29 * 60 * 1000);
	await svc.getCatalog();
	assert.equal(fetchCalls, 1);

	// 31分後に再取得失敗 -> 前回キャッシュ維持 & 1分未満は再試行しない
	shouldFail = true;
	clock.advanceMs(2 * 60 * 1000);
	const cached = await svc.getCatalog();
	assert.equal(fetchCalls, 2);
	assert.equal(cached.all.length, 3);

	clock.advanceMs(30 * 1000);
	await svc.getCatalog();
	assert.equal(fetchCalls, 2);

	// 1分経過後に再試行成功
	shouldFail = false;
	clock.advanceMs(35 * 1000);
	await svc.getCatalog();
	assert.equal(fetchCalls, 3);

	// buildCustomEmojiCatalog 直接確認
	const built = buildCustomEmojiCatalog([{ name: 'A' }, { name: 'a' }]);
	assert.equal(built.byLower.get('a').name, 'A');
});

const requireRealSudachi = process.env.AI_REQUIRE_SUDACHI === 'true';
const realSudachiAvailable = hasRealSudachi();

test(
	'SudachiMorphService(resident): 実 sudachipy で連続バッチ・16KB超大容量・空文字入力の EOS 一致を検証する',
	{ skip: !requireRealSudachi && !realSudachiAvailable ? 'sudachipy が PATH にないためスキップ' : false },
	async () => {
		assert.ok(realSudachiAvailable, 'AI_REQUIRE_SUDACHI=true ですが sudachipy が PATH にありません');
		const svc = new SudachiMorphService({ mode: 'resident', timeoutMs: 30_000 });
		try {
			// 1バッチ目: 空文字・空白のみを含む入力でも EOS 数が入力件数と一致する
			const r1 = await svc.tokenize(['東京ドームで初音ミクのライブ', '', '   ', '美味しいラーメン']);
			assert.equal(r1.length, 4);
			assert.equal(r1[0][0][0], '東京ドーム');
			assert.equal(r1[0][0][8], 'トウキョウドーム');
			assert.equal(r1[1].length, 0);

			// 2バッチ目: 出力が 16KB を超える大きなバッチでも詰まらず返り、UTF-8 文字化け(U+FFFD)が混入しない
			const largeInputs = Array.from({ length: 60 }, (_, i) => `東京ドームで初音ミクのライブ${i}回目と美味しいラーメン`);
			const r2 = await svc.tokenize(largeInputs, { chunkSize: 20 });
			assert.equal(r2.length, 60);
			for (const tokens of r2) {
				for (const token of tokens) {
					for (const field of token) {
						assert.ok(!field.includes('\uFFFD'), `UTF-8 replacement char detected in ${field}`);
					}
				}
			}

			// 3バッチ目: background チャンク処理中でも interactive 優先リクエストが先に完了する
			const completionOrder = [];
			const bgPromise = svc
				.tokenize(largeInputs, { priority: 'background', chunkSize: 10 })
				.then((res) => {
					completionOrder.push('background');
					return res;
				});
			const fgPromise = svc
				.tokenize(['初音ミク'], { priority: 'interactive' })
				.then((res) => {
					completionOrder.push('interactive');
					return res;
				});
			const [bgRes, fgRes] = await Promise.all([bgPromise, fgPromise]);
			assert.equal(bgRes.length, 60);
			assert.equal(fgRes[0][0][0], '初音ミク');
			assert.deepEqual(completionOrder, ['interactive', 'background']);

			// dispose() 時は待機キューも破棄され、以降の tokenize() も即 reject される
			const queuedBeforeDispose = svc.tokenize(largeInputs, { priority: 'background', chunkSize: 10 });
			svc.dispose();
			await assert.rejects(queuedBeforeDispose, /disposed/i);
			await assert.rejects(svc.tokenize(['テスト']), /disposed/i);
		} finally {
			svc.dispose();
		}
	},
);

test('SudachiMorphService.getStats: 初期状態と破棄後の統計値を返す', () => {
	const svc = new SudachiMorphService({ mode: 'resident' });
	const stats = svc.getStats();
	assert.equal(stats.mode, 'resident');
	assert.equal(stats.residentAlive, false);
	assert.equal(stats.interactiveQueueLength, 0);
	assert.equal(stats.backgroundQueueLength, 0);
	assert.equal(stats.restartCount, 0);
	assert.equal(stats.unexpectedExitCount, 0);
	svc.dispose();
});
