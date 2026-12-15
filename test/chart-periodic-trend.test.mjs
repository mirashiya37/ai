// チャート: 22時台の投稿数チャートと23時台の日次・週次・月次ランキングまとめ投稿(src/modules/chart/index.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');
const skipReason = !hasConfig && 'config.json がない';

async function createChartEnv({ failUpload = false, failPost = false, onPost = null } = {}) {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const { default: ChartModule, isLastDayOfMonth } = await import('../built/modules/chart/index.js');
	const { countKeywords, peekTrendWithCount } = await import('../built/utils/keyword-trend.js');

	const db = new loki('test.json');
	const uploaded = [];
	const apiCalls = [];
	const posts = [];
	let genChartCalls = 0;
	let shouldFailPost = failPost;

	const ai = {
		log() {},
		getCollection(name) {
			return db.getCollection(name) ?? db.addCollection(name);
		},
		moduleData: db.addCollection('moduleData'),
		async upload(buf, meta) {
			if (failUpload) throw new Error('upload failed');
			const id = `file-${uploaded.length + 1}`;
			uploaded.push({ id, size: buf.length, ...meta });
			return { id };
		},
		async api(endpoint, params) {
			apiCalls.push({ endpoint, params });
			return {};
		},
		async post(params) {
			if (onPost) await onPost(ai, params);
			if (shouldFailPost) throw new Error('post failed');
			posts.push(params);
		},
	};

	const mod = new ChartModule();
	mod.init(ai);
	// @bindThis のメソッドには直接代入せず Object.defineProperty で差し替える
	Object.defineProperty(mod, 'genChart', {
		value: async () => {
			genChartCalls++;
			return { id: 'chart-file' };
		},
		configurable: true,
	});

	return {
		ai,
		mod,
		uploaded,
		apiCalls,
		posts,
		get genChartCalls() {
			return genChartCalls;
		},
		isLastDayOfMonth,
		countKeywords,
		peekTrendWithCount,
		setFailPost(flag) {
			shouldFailPost = flag;
		},
	};
}

test('isLastDayOfMonth は月末日(うるう年2月29日・平年2月28日・30日・31日)を正しく判定する', { skip: skipReason }, async () => {
	const { isLastDayOfMonth } = await createChartEnv();
	assert.equal(isLastDayOfMonth(new Date(2024, 1, 28, 23, 0)), false); // 2024年はうるう年
	assert.equal(isLastDayOfMonth(new Date(2024, 1, 29, 23, 0)), true);
	assert.equal(isLastDayOfMonth(new Date(2025, 1, 28, 23, 0)), true);  // 2025年は平年
	assert.equal(isLastDayOfMonth(new Date(2026, 3, 30, 23, 0)), true);  // 4月30日
	assert.equal(isLastDayOfMonth(new Date(2026, 4, 30, 23, 0)), false); // 5月30日
	assert.equal(isLastDayOfMonth(new Date(2026, 4, 31, 23, 0)), true);  // 5月31日
});

test('22時台・23時台以外は投稿しない', { skip: skipReason }, async () => {
	const { ai, mod, uploaded, posts, countKeywords, peekTrendWithCount } = await createChartEnv();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['東京'] },
		{ id: 'n2', keywords: ['東京'] },
	]);

	await mod.post(new Date(2026, 4, 11, 21, 59));
	await mod.post(new Date(2026, 4, 11, 0, 0));
	assert.equal(posts.length, 0);
	assert.equal(uploaded.length, 0);
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'daily'), [{ keyword: '東京', count: 2 }]);
});

test('22時台は投稿数チャートのみを単独投稿し、ランキング集計には触れない', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const env = await createChartEnv();
	env.countKeywords(env.ai, [
		{ id: 'n1', keywords: ['東京'] },
		{ id: 'n2', keywords: ['東京'] },
	]);

	await env.mod.post(new Date(2026, 4, 11, 22, 0));
	assert.equal(env.posts.length, 1);
	assert.equal(env.posts[0].text, serifs.chart.post);
	assert.deepEqual(env.posts[0].fileIds, ['chart-file']);
	assert.equal(env.uploaded.length, 0);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'daily'), [{ keyword: '東京', count: 2 }]);

	// 同日22時台にもう一度呼ばれても重複投稿しない
	await env.mod.post(new Date(2026, 4, 11, 22, 10));
	assert.equal(env.posts.length, 1);
	assert.equal(env.genChartCalls, 1);
});

test('22時台の投稿数チャートが連続失敗しても最大4回で打ち切り、23時台のランキング投稿には影響しない', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const env = await createChartEnv({ failPost: true });
	env.countKeywords(env.ai, [
		{ id: 'n1', keywords: ['東京'] },
		{ id: 'n2', keywords: ['東京'] },
	]);

	for (let i = 0; i < 5; i++) {
		await env.mod.post(new Date(2026, 4, 11, 22, i * 3));
	}
	assert.equal(env.genChartCalls, 4);
	assert.equal(env.posts.length, 0);

	// 23時台は独立したキーで投稿できる
	env.setFailPost(false);
	await env.mod.post(new Date(2026, 4, 11, 23, 0));
	assert.equal(env.posts.length, 1);
	assert.equal(env.posts[0].text, `${serifs.chart.trendPost}\n${serifs.chart.trendLearnedNote}`);
	assert.deepEqual(env.posts[0].fileIds, ['file-1']);
});

test('22時台の投稿数チャートが1回失敗したあと再試行で成功したら重複投稿しない', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const env = await createChartEnv({ failPost: true });

	await env.mod.post(new Date(2026, 4, 11, 22, 0));
	assert.equal(env.posts.length, 0);
	assert.equal(env.genChartCalls, 1);

	env.setFailPost(false);
	await env.mod.post(new Date(2026, 4, 11, 22, 3));
	assert.equal(env.posts.length, 1);
	assert.equal(env.posts[0].text, serifs.chart.post);
	assert.deepEqual(env.posts[0].fileIds, ['chart-file']);

	await env.mod.post(new Date(2026, 4, 11, 22, 6));
	assert.equal(env.posts.length, 1);
	assert.equal(env.genChartCalls, 2);
});

test('日曜23時台に日次が0件で週次だけ該当語句がある場合は週次画像1枚で投稿し日次もリセットする', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const { takeTrendSnapshot } = await import('../built/utils/keyword-trend.js');
	const env = await createChartEnv();
	env.countKeywords(env.ai, [
		{ id: 'w1', keywords: ['YouTube'] },
		{ id: 'w2', keywords: ['YouTube'] },
	]);
	// 日次だけ先にリセットし、1件だけの語句を残す(日次は0件、週次のみ2件)
	takeTrendSnapshot(env.ai, 10, 2, 'daily');
	env.countKeywords(env.ai, [{ id: 'd1', keywords: ['一回だけ'] }]);

	// 2026-05-10 は日曜日(月末ではない)
	await env.mod.post(new Date(2026, 4, 10, 23, 0));

	assert.equal(env.posts.length, 1);
	assert.equal(env.posts[0].text, `${serifs.chart.trendPost}\n${serifs.chart.trendLearnedNote}`);
	assert.deepEqual(env.posts[0].fileIds, ['file-1']);
	assert.deepEqual(env.uploaded.map(u => u.filename), ['trend-ranking-weekly.png']);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 1, 'daily'), []);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'weekly'), []);
});

test('平日23時台: 該当語句0件なら投稿せず、あれば日次ランキングのみを投稿する(アップロード失敗時はフォールバック文のみ)', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const weekday = new Date(2026, 4, 11, 23, 0); // 月曜(月末ではない)
	const dailyKeywords = [
		{ id: 'd1', keywords: ['東京', '@user'] },
		{ id: 'd2', keywords: ['東京', '@user'] },
	];

	// 1) 該当語句0件 → 投稿しない(1件だけの語句もリセットされる)
	const empty = await createChartEnv();
	empty.countKeywords(empty.ai, [{ id: 's1', keywords: ['一回だけ'] }]);
	await empty.mod.post(weekday);
	assert.equal(empty.posts.length, 0);
	assert.equal(empty.genChartCalls, 0);
	assert.deepEqual(empty.peekTrendWithCount(empty.ai, 10, 1, 'daily'), []);

	// 2) アップロード成功 → trendPost + 画像1枚(日次のみ)
	const ok = await createChartEnv();
	ok.countKeywords(ok.ai, dailyKeywords);
	await ok.mod.post(weekday);
	assert.equal(ok.posts.length, 1);
	assert.equal(ok.genChartCalls, 0);
	assert.equal(ok.posts[0].text, `${serifs.chart.trendPost}\n${serifs.chart.trendLearnedNote}`);
	assert.deepEqual(ok.posts[0].fileIds, ['file-1']);
	assert.equal(ok.uploaded[0].filename, 'trend-ranking.png');
	assert.equal(ok.apiCalls[0].params.comment, `${serifs.chart.trendTitle.daily}: 1. 東京(2件) / 1. @user(2件)`);

	// 同日23時台にもう一度呼ばれても重複投稿しない
	await ok.mod.post(new Date(2026, 4, 11, 23, 10));
	assert.equal(ok.posts.length, 1);

	// 3) アップロード失敗 → フォールバック文のみ(MFM無害化済み・fileIdsなし)
	const failed = await createChartEnv({ failUpload: true });
	failed.countKeywords(failed.ai, dailyKeywords);
	await failed.mod.post(weekday);
	assert.equal(failed.posts.length, 1);
	assert.equal(failed.posts[0].text, `${serifs.chart.trend(['東京', '＠user'])}\n${serifs.chart.trendLearnedNote}`);
	assert.equal(failed.posts[0].fileIds, undefined);
});

test('日曜23時台は日次+週次を1ノート(2枚)にまとめて投稿し、週次・日次のカウントをリセットする', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const { ai, mod, uploaded, apiCalls, posts, countKeywords, peekTrendWithCount } = await createChartEnv();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['YouTube', '東京'] },
		{ id: 'n2', keywords: ['YouTube', '東京'] },
		{ id: 'n3', keywords: ['YouTube'] },
	]);

	// 2026-05-10 は日曜日(月末ではない)
	await mod.post(new Date(2026, 4, 10, 23, 5));

	assert.equal(posts.length, 1);
	assert.equal(posts[0].text, `${serifs.chart.trendPost}\n${serifs.chart.trendLearnedNote}`);
	assert.deepEqual(posts[0].fileIds, ['file-1', 'file-2']);
	assert.deepEqual(uploaded.map(u => u.filename), ['trend-ranking.png', 'trend-ranking-weekly.png']);
	assert.equal(apiCalls[1].params.comment, '今週MiyaraKeyでよく見かけた言葉: 1. YouTube(3件) / 2. 東京(2件)');
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'daily'), []);
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'weekly'), []);
	// 月次は残っている
	assert.equal(peekTrendWithCount(ai, 10, 2, 'monthly').length, 2);
});

test('日曜かつ月末日23時台は日次+週次+月次を1ノート(3枚)にまとめて投稿する', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const { ai, mod, uploaded, apiCalls, posts, countKeywords, peekTrendWithCount } = await createChartEnv();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['Claude', 'Misskey'] },
		{ id: 'n2', keywords: ['Claude', 'Misskey'] },
	]);

	// 2026-05-31 は日曜日かつ月末日
	await mod.post(new Date(2026, 4, 31, 23, 0));

	assert.equal(posts.length, 1);
	assert.equal(posts[0].text, `${serifs.chart.trendPost}\n${serifs.chart.trendLearnedNote}`);
	assert.deepEqual(posts[0].fileIds, ['file-1', 'file-2', 'file-3']);
	assert.deepEqual(uploaded.map(u => u.filename), [
		'trend-ranking.png',
		'trend-ranking-weekly.png',
		'trend-ranking-monthly.png',
	]);
	assert.equal(apiCalls[2].params.comment, '5月にMiyaraKeyでよく見かけた言葉: 1. Claude(2件) / 1. Misskey(2件)');
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'daily'), []);
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'weekly'), []);
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'monthly'), []);
});

test('月末日23時台の画像アップロード失敗時は日次・月次のフォールバック文(MFM無害化)をまとめて本文にする', { skip: skipReason }, async () => {
	const { ai, mod, posts, countKeywords } = await createChartEnv({ failUpload: true });
	countKeywords(ai, [
		{ id: 'n1', keywords: ['東京', '@user'] },
		{ id: 'n2', keywords: ['東京', '@user'] },
	]);

	// 2026-04-30 は木曜日かつ月末日
	await mod.post(new Date(2026, 3, 30, 23, 0));

	assert.equal(posts.length, 1);
	assert.equal(posts[0].fileIds, undefined);
	assert.equal(
		posts[0].text,
		'今日よく見かけた言葉は「東京」「＠user」でした！\n'
		+ '4月にMiyaraKeyでよく見かけた言葉は「東京」「＠user」でした！\n'
		+ 'ランクインした言葉はしっかり覚えておきますね！'
	);
});

test('投稿失敗時は対象期間のカウントをすべて復元し(画像は削除せず)、次回リトライで投稿・リセットされる', { skip: skipReason }, async () => {
	const env = await createChartEnv({ failPost: true });
	env.countKeywords(env.ai, [
		{ id: 'n1', keywords: ['東京'] },
		{ id: 'n2', keywords: ['東京'] },
	]);

	// 日曜かつ月末日で失敗 → 日次・週次・月次すべて復元され、画像削除は呼ばれない
	const sundayMonthEnd = new Date(2026, 4, 31, 23, 0);
	await env.mod.post(sundayMonthEnd);
	assert.equal(env.posts.length, 0);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'daily'), [{ keyword: '東京', count: 2 }]);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'weekly'), [{ keyword: '東京', count: 2 }]);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'monthly'), [{ keyword: '東京', count: 2 }]);
	assert.equal(env.apiCalls.filter(c => c.endpoint === 'drive/files/delete').length, 0);

	// リトライ成功 → 1ノート(3枚)で投稿され、全期間リセットされる
	env.setFailPost(false);
	await env.mod.post(new Date(2026, 4, 31, 23, 3));
	assert.equal(env.posts.length, 1);
	assert.equal(env.posts[0].fileIds.length, 3);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'daily'), []);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'weekly'), []);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'monthly'), []);
});

test('23時台のランキング投稿が連続失敗時は初回を含め最大4回(再試行3回)で打ち切り、カウントは残す', { skip: skipReason }, async () => {
	const env = await createChartEnv({ failPost: true });
	env.countKeywords(env.ai, [
		{ id: 'n1', keywords: ['大阪'] },
		{ id: 'n2', keywords: ['大阪'] },
	]);

	// 5回呼んでもアップロードは4回(初回 + 再試行3回)で止まる
	for (let i = 0; i < 5; i++) {
		await env.mod.post(new Date(2026, 4, 11, 23, i * 3));
	}
	assert.equal(env.uploaded.length, 4);
	assert.equal(env.posts.length, 0);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'daily'), [{ keyword: '大阪', count: 2 }]);
});

test('投稿の途中で学習(countKeywords)が走っても、新しく数えた語句が消えない', { skip: skipReason }, async () => {
	const { countKeywords } = await import('../built/utils/keyword-trend.js');
	const weekday = new Date(2026, 4, 11, 23, 0);

	// 投稿成功時: 途中で入った語句が次の期間に残る
	const okEnv = await createChartEnv({
		onPost(ai) {
			countKeywords(ai, [
				{ id: 'mid1', keywords: ['福岡'] },
				{ id: 'mid2', keywords: ['福岡'] },
			]);
		},
	});
	okEnv.countKeywords(okEnv.ai, [
		{ id: 'd1', keywords: ['東京'] },
		{ id: 'd2', keywords: ['東京'] },
	]);
	await okEnv.mod.post(weekday);
	assert.equal(okEnv.posts.length, 1);
	assert.deepEqual(okEnv.peekTrendWithCount(okEnv.ai, 10, 2, 'daily'), [{ keyword: '福岡', count: 2 }]);

	// 投稿失敗時: 元の語句と途中で入った語句の両方が残る
	const failEnv = await createChartEnv({
		failPost: true,
		onPost(ai) {
			countKeywords(ai, [
				{ id: 'mid1', keywords: ['福岡'] },
				{ id: 'mid2', keywords: ['福岡'] },
			]);
		},
	});
	failEnv.countKeywords(failEnv.ai, [
		{ id: 'd1', keywords: ['東京'] },
		{ id: 'd2', keywords: ['東京'] },
	]);
	await failEnv.mod.post(weekday);
	assert.equal(failEnv.posts.length, 0);
	assert.deepEqual(failEnv.peekTrendWithCount(failEnv.ai, 10, 2, 'daily'), [
		{ keyword: '東京', count: 2 },
		{ keyword: '福岡', count: 2 },
	]);
});

test('23時台のランキング投稿で対象期間のトップ10を強制学習・再学習し、失敗時や keywordEnabled=false 時は学習しない', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const config = (await import('../built/config.js')).default;
	const origKeywordEnabled = config.keywordEnabled;

	try {
		config.keywordEnabled = true;

		// 1) 投稿成功時: 新規学習 + 既学習語句の refreshedAt 更新(learnedAt 不変)
		const env = await createChartEnv();
		const oldTime = new Date(2026, 0, 1, 10, 0).getTime();
		const learnedCol = env.ai.getCollection('_keyword_learnedKeywords');
		learnedCol.insertOne({ keyword: 'youtube', learnedAt: oldTime, kind: 'proper' });
		env.countKeywords(env.ai, [
			{ id: 'n1', keywords: ['YouTube', 'ラーメン'] },
			{ id: 'n2', keywords: ['YouTube', 'ラーメン'] },
		]);
		const targetDate = new Date(2026, 4, 11, 23, 0);
		await env.mod.post(targetDate);

		assert.equal(env.posts.length, 1);
		assert.equal(env.posts[0].text, `${serifs.chart.trendPost}\n${serifs.chart.trendLearnedNote}`);
		const yt = learnedCol.findOne({ keyword: 'youtube' });
		assert.equal(yt.learnedAt, oldTime);
		assert.equal(yt.refreshedAt, targetDate.getTime());
		const ramen = learnedCol.findOne({ keyword: 'ラーメン' });
		assert.equal(ramen.learnedAt, targetDate.getTime());

		// 2) 投稿失敗時: 学習コレクションは更新されない
		const failEnv = await createChartEnv({ failPost: true });
		failEnv.countKeywords(failEnv.ai, [
			{ id: 'f1', keywords: ['札幌'] },
			{ id: 'f2', keywords: ['札幌'] },
		]);
		await failEnv.mod.post(targetDate);
		assert.equal(failEnv.ai.getCollection('_keyword_learnedKeywords').count(), 0);

		// 3) keywordEnabled=false 時: 学習せず、本文に trendLearnedNote も付かない
		config.keywordEnabled = false;
		const disabledEnv = await createChartEnv();
		disabledEnv.countKeywords(disabledEnv.ai, [
			{ id: 'd1', keywords: ['仙台'] },
			{ id: 'd2', keywords: ['仙台'] },
		]);
		await disabledEnv.mod.post(targetDate);
		assert.equal(disabledEnv.posts.length, 1);
		assert.equal(disabledEnv.posts[0].text, serifs.chart.trendPost);
		assert.equal(disabledEnv.ai.getCollection('_keyword_learnedKeywords').count(), 0);
	} finally {
		config.keywordEnabled = origKeywordEnabled;
	}
});
