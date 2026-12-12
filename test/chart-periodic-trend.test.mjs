// チャート: 23時統一の日次・週次・月次ランキングまとめ投稿(src/modules/chart/index.ts)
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
		value: async () => ({ id: 'chart-file' }),
		configurable: true,
	});

	return {
		ai,
		mod,
		uploaded,
		apiCalls,
		posts,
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

test('23時台以外は投稿しない(22時台も含む)', { skip: skipReason }, async () => {
	const { ai, mod, uploaded, posts, countKeywords, peekTrendWithCount } = await createChartEnv();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['東京'] },
		{ id: 'n2', keywords: ['東京'] },
	]);

	await mod.post(new Date(2026, 4, 11, 22, 0));
	await mod.post(new Date(2026, 4, 11, 0, 0));
	assert.equal(posts.length, 0);
	assert.equal(uploaded.length, 0);
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'daily'), [{ keyword: '東京', count: 2 }]);
});

test('平日23時台: 該当語句の有無と画像アップロード失敗で本文(post / postWithTrend)を切り替え、フォールバックはMFM無害化する', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const weekday = new Date(2026, 4, 11, 23, 0); // 月曜(月末ではない)
	const dailyKeywords = [
		{ id: 'd1', keywords: ['東京', '@user'] },
		{ id: 'd2', keywords: ['東京', '@user'] },
	];

	// 1) 該当語句0件 → post + 画像1枚
	const empty = await createChartEnv();
	await empty.mod.post(weekday);
	assert.equal(empty.posts.length, 1);
	assert.equal(empty.posts[0].text, serifs.chart.post);
	assert.deepEqual(empty.posts[0].fileIds, ['chart-file']);

	// 2) アップロード成功 → postWithTrend + 画像2枚(チャート + 日次)
	const ok = await createChartEnv();
	ok.countKeywords(ok.ai, dailyKeywords);
	await ok.mod.post(weekday);
	assert.equal(ok.posts.length, 1);
	assert.equal(ok.posts[0].text, serifs.chart.postWithTrend);
	assert.deepEqual(ok.posts[0].fileIds, ['chart-file', 'file-1']);
	assert.equal(ok.uploaded[0].filename, 'trend-ranking.png');
	assert.equal(ok.apiCalls[0].params.comment, `${serifs.chart.trendTitle.daily}: 1. 東京(2件) / 1. @user(2件)`);

	// 同日23時台にもう一度呼ばれても重複投稿しない
	await ok.mod.post(new Date(2026, 4, 11, 23, 10));
	assert.equal(ok.posts.length, 1);

	// 3) アップロード失敗 → post + フォールバック文(MFM無害化済み) + 画像1枚
	const failed = await createChartEnv({ failUpload: true });
	failed.countKeywords(failed.ai, dailyKeywords);
	await failed.mod.post(weekday);
	assert.equal(failed.posts.length, 1);
	assert.equal(failed.posts[0].text, serifs.chart.post + '\n\n' + serifs.chart.trend(['東京', '＠user']));
	assert.deepEqual(failed.posts[0].fileIds, ['chart-file']);
});

test('日曜23時台はチャート+日次+週次を1ノート(3枚)にまとめて投稿し、週次・日次のカウントをリセットする', { skip: skipReason }, async () => {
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
	assert.equal(posts[0].text, serifs.chart.postWithTrend);
	assert.deepEqual(posts[0].fileIds, ['chart-file', 'file-1', 'file-2']);
	assert.deepEqual(uploaded.map(u => u.filename), ['trend-ranking.png', 'trend-ranking-weekly.png']);
	assert.equal(apiCalls[1].params.comment, '今週MiyaraKeyでよく見かけた言葉: 1. YouTube(3件) / 2. 東京(2件)');
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'daily'), []);
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'weekly'), []);
	// 月次は残っている
	assert.equal(peekTrendWithCount(ai, 10, 2, 'monthly').length, 2);
});

test('日曜かつ月末日23時台はチャート+日次+週次+月次を1ノート(4枚)にまとめて投稿する', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const { ai, mod, uploaded, apiCalls, posts, countKeywords, peekTrendWithCount } = await createChartEnv();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['Claude', 'Misskey'] },
		{ id: 'n2', keywords: ['Claude', 'Misskey'] },
	]);

	// 2026-05-31 は日曜日かつ月末日
	await mod.post(new Date(2026, 4, 31, 23, 0));

	assert.equal(posts.length, 1);
	assert.equal(posts[0].text, serifs.chart.postWithTrend);
	assert.deepEqual(posts[0].fileIds, ['chart-file', 'file-1', 'file-2', 'file-3']);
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

test('月末日23時台の画像アップロード失敗時は日次・月次のフォールバック文(MFM無害化)をまとめて本文に添える', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const { ai, mod, posts, countKeywords } = await createChartEnv({ failUpload: true });
	countKeywords(ai, [
		{ id: 'n1', keywords: ['東京', '@user'] },
		{ id: 'n2', keywords: ['東京', '@user'] },
	]);

	// 2026-04-30 は木曜日かつ月末日
	await mod.post(new Date(2026, 3, 30, 23, 0));

	assert.equal(posts.length, 1);
	assert.deepEqual(posts[0].fileIds, ['chart-file']);
	assert.equal(
		posts[0].text,
		serifs.chart.post
		+ '\n\n'
		+ '今日よく見かけた言葉は「東京」「＠user」でした！\n'
		+ '4月にMiyaraKeyでよく見かけた言葉は「東京」「＠user」でした！'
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

	// リトライ成功 → 1ノート(4枚)で投稿され、全期間リセットされる
	env.setFailPost(false);
	await env.mod.post(new Date(2026, 4, 31, 23, 3));
	assert.equal(env.posts.length, 1);
	assert.equal(env.posts[0].fileIds.length, 4);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'daily'), []);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'weekly'), []);
	assert.deepEqual(env.peekTrendWithCount(env.ai, 10, 2, 'monthly'), []);
});

test('連続失敗時は初回を含め最大4回(再試行3回)で打ち切り、カウントは残す', { skip: skipReason }, async () => {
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
