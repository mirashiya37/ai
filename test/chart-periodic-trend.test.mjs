// チャート: 週次・月次「よく見かけた言葉」の定期投稿(src/modules/chart/index.ts)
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

test('毎週日曜23時台に週次ランキングを独立投稿し、同日2回目は重複投稿しない', { skip: skipReason }, async () => {
	const { ai, mod, uploaded, apiCalls, posts, countKeywords } = await createChartEnv();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['YouTube', '東京'] },
		{ id: 'n2', keywords: ['YouTube', '東京'] },
		{ id: 'n3', keywords: ['YouTube'] },
	]);

	// 2026-05-10 は日曜日(月末ではない)
	const sunday = new Date(2026, 4, 10, 23, 5);
	await mod.postPeriodicTrends(sunday);

	assert.equal(posts.length, 1);
	assert.equal(posts[0].text, '今週MiyaraKeyでよく見かけた言葉をまとめてみました！');
	assert.deepEqual(posts[0].fileIds, ['file-1']);
	assert.equal(uploaded[0].filename, 'trend-ranking-weekly.png');
	assert.equal(apiCalls[0].endpoint, 'drive/files/update');
	assert.equal(apiCalls[0].params.comment, '今週MiyaraKeyでよく見かけた言葉: 1. YouTube(3件) / 2. 東京(2件)');

	// 同じ日曜23時台にもう一度呼ばれても投稿しない
	countKeywords(ai, [
		{ id: 'n4', keywords: ['大阪'] },
		{ id: 'n5', keywords: ['大阪'] },
	]);
	await mod.postPeriodicTrends(new Date(2026, 4, 10, 23, 10));
	assert.equal(posts.length, 1);
});

test('日曜かつ月末日23時台は週次・月次の両方を別ノートで投稿する', { skip: skipReason }, async () => {
	const { ai, mod, uploaded, apiCalls, posts, countKeywords } = await createChartEnv();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['Claude', 'Misskey'] },
		{ id: 'n2', keywords: ['Claude', 'Misskey'] },
	]);

	// 2026-05-31 は日曜日かつ月末日
	const sundayMonthEnd = new Date(2026, 4, 31, 23, 0);
	await mod.postPeriodicTrends(sundayMonthEnd);

	assert.equal(posts.length, 2);
	assert.equal(posts[0].text, '今週MiyaraKeyでよく見かけた言葉をまとめてみました！');
	assert.equal(uploaded[0].filename, 'trend-ranking-weekly.png');
	assert.equal(posts[1].text, '5月にMiyaraKeyでよく見かけた言葉をまとめてみました！');
	assert.equal(uploaded[1].filename, 'trend-ranking-monthly.png');
	assert.equal(apiCalls[1].params.comment, '5月にMiyaraKeyでよく見かけた言葉: 1. Claude(2件) / 1. Misskey(2件)');
});

test('日曜でも月末でもない日や、該当語句0件のときは投稿しない', { skip: skipReason }, async () => {
	const { ai, mod, posts, countKeywords } = await createChartEnv();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['東京'] },
		{ id: 'n2', keywords: ['東京'] },
	]);

	// 2026-05-11 は月曜日(月末でもない)
	await mod.postPeriodicTrends(new Date(2026, 4, 11, 23, 0));
	assert.equal(posts.length, 0);

	// 該当語句0件の日曜
	const emptyEnv = await createChartEnv();
	await emptyEnv.mod.postPeriodicTrends(new Date(2026, 4, 10, 23, 0));
	assert.equal(emptyEnv.posts.length, 0);
});

test('画像アップロード失敗時はテキスト表記(上位5語・MFM無害化)でフォールバック投稿する', { skip: skipReason }, async () => {
	const { ai, mod, posts, countKeywords } = await createChartEnv({ failUpload: true });
	countKeywords(ai, [
		{ id: 'n1', keywords: ['東京', '@user'] },
		{ id: 'n2', keywords: ['東京', '@user'] },
	]);

	// 2026-04-30 は木曜日かつ月末日
	await mod.postPeriodicTrends(new Date(2026, 3, 30, 23, 0));

	assert.equal(posts.length, 1);
	assert.equal(posts[0].fileIds, undefined);
	assert.equal(posts[0].text, '4月にMiyaraKeyでよく見かけた言葉は「東京」「＠user」でした！');
});

async function withFixedHour(hour, fn) {
	const origGetHours = Date.prototype.getHours;
	Date.prototype.getHours = () => hour;
	try {
		return await fn();
	} finally {
		Date.prototype.getHours = origGetHours;
	}
}

async function runDailyPost({ failUpload = false, failPost = false, keywords = [], onPost = null } = {}) {
	const env = await createChartEnv({ failUpload, failPost, onPost });
	if (keywords.length > 0) env.countKeywords(env.ai, keywords);
	// @bindThis のメソッドには直接代入せず Object.defineProperty で差し替える
	Object.defineProperty(env.mod, 'genChart', {
		value: async () => ({ id: 'chart-file' }),
		configurable: true,
	});
	await withFixedHour(22, () => env.mod.post());
	return env;
}

test('日次チャート投稿: ランキング画像の有無と失敗で本文(post / postWithTrend)を切り替え、フォールバックはMFM無害化する', { skip: skipReason }, async () => {
	const serifs = (await import('../built/serifs.js')).default;
	const dailyKeywords = [
		{ id: 'd1', keywords: ['東京', '@user'] },
		{ id: 'd2', keywords: ['東京', '@user'] },
	];

	// 1) 該当語句0件 → post + 画像1枚
	const empty = await runDailyPost();
	assert.equal(empty.posts.length, 1);
	assert.equal(empty.posts[0].text, serifs.chart.post);
	assert.deepEqual(empty.posts[0].fileIds, ['chart-file']);

	// 2) アップロード成功 → postWithTrend + 画像2枚
	const ok = await runDailyPost({ keywords: dailyKeywords });
	assert.equal(ok.posts.length, 1);
	assert.equal(ok.posts[0].text, serifs.chart.postWithTrend);
	assert.deepEqual(ok.posts[0].fileIds, ['chart-file', 'file-1']);
	assert.equal(ok.apiCalls[0].params.comment, `${serifs.chart.trendTitle.daily}: 1. 東京(2件) / 1. @user(2件)`);

	// 3) アップロード失敗 → post + フォールバック文(MFM無害化済み) + 画像1枚
	const failed = await runDailyPost({ failUpload: true, keywords: dailyKeywords });
	assert.equal(failed.posts.length, 1);
	assert.equal(failed.posts[0].text, serifs.chart.post + '\n\n' + serifs.chart.trend(['東京', '＠user']));
	assert.deepEqual(failed.posts[0].fileIds, ['chart-file']);
});

test('投稿失敗時はカウントを復元し(画像は削除せず)、次回リトライで投稿・リセットされる(日次・週次)', { skip: skipReason }, async () => {
	// 日次: 投稿失敗 → カウント復元(drive/files/delete は呼ばない) → リトライ成功 → リセット
	const dailyEnv = await runDailyPost({
		failPost: true,
		keywords: [
			{ id: 'd1', keywords: ['東京'] },
			{ id: 'd2', keywords: ['東京'] },
		],
	});
	assert.equal(dailyEnv.posts.length, 0);
	assert.deepEqual(dailyEnv.peekTrendWithCount(dailyEnv.ai, 10, 2, 'daily'), [{ keyword: '東京', count: 2 }]);
	assert.equal(dailyEnv.apiCalls.filter(c => c.endpoint === 'drive/files/delete').length, 0);

	dailyEnv.setFailPost(false);
	await withFixedHour(22, () => dailyEnv.mod.post());
	assert.equal(dailyEnv.posts.length, 1);
	assert.deepEqual(dailyEnv.peekTrendWithCount(dailyEnv.ai, 10, 2, 'daily'), []);

	// 週次: 投稿失敗 → カウント復元(drive/files/delete は呼ばない) → リトライ成功 → リセット
	const weeklyEnv = await createChartEnv({ failPost: true });
	weeklyEnv.countKeywords(weeklyEnv.ai, [
		{ id: 'w1', keywords: ['大阪'] },
		{ id: 'w2', keywords: ['大阪'] },
	]);
	const sunday = new Date(2026, 4, 10, 23, 0);
	await weeklyEnv.mod.postPeriodicTrends(sunday);
	assert.equal(weeklyEnv.posts.length, 0);
	assert.deepEqual(weeklyEnv.peekTrendWithCount(weeklyEnv.ai, 10, 2, 'weekly'), [{ keyword: '大阪', count: 2 }]);
	assert.equal(weeklyEnv.apiCalls.filter(c => c.endpoint === 'drive/files/delete').length, 0);

	weeklyEnv.setFailPost(false);
	await weeklyEnv.mod.postPeriodicTrends(new Date(2026, 4, 10, 23, 3));
	assert.equal(weeklyEnv.posts.length, 1);
	assert.deepEqual(weeklyEnv.peekTrendWithCount(weeklyEnv.ai, 10, 2, 'weekly'), []);
});

test('連続失敗時は初回を含め最大4回(再試行3回)で打ち切り、カウントは残す', { skip: skipReason }, async () => {
	const weeklyEnv = await createChartEnv({ failPost: true });
	weeklyEnv.countKeywords(weeklyEnv.ai, [
		{ id: 'w1', keywords: ['大阪'] },
		{ id: 'w2', keywords: ['大阪'] },
	]);
	const sunday = new Date(2026, 4, 10, 23, 0);
	// 5回呼んでもアップロードは4回(初回 + 再試行3回)で止まる
	for (let i = 0; i < 5; i++) {
		await weeklyEnv.mod.postPeriodicTrends(new Date(2026, 4, 10, 23, i * 3));
	}
	assert.equal(weeklyEnv.uploaded.length, 4);
	assert.equal(weeklyEnv.posts.length, 0);
	assert.deepEqual(weeklyEnv.peekTrendWithCount(weeklyEnv.ai, 10, 2, 'weekly'), [{ keyword: '大阪', count: 2 }]);
});

test('投稿の途中で学習(countKeywords)が走っても、新しく数えた語句が消えない', { skip: skipReason }, async () => {
	// 投稿成功時: 途中で入った語句が次の期間に残る
	const { countKeywords } = await import('../built/utils/keyword-trend.js');
	const okEnv = await runDailyPost({
		keywords: [
			{ id: 'd1', keywords: ['東京'] },
			{ id: 'd2', keywords: ['東京'] },
		],
		onPost(ai) {
			countKeywords(ai, [
				{ id: 'mid1', keywords: ['福岡'] },
				{ id: 'mid2', keywords: ['福岡'] },
			]);
		},
	});
	assert.equal(okEnv.posts.length, 1);
	assert.deepEqual(okEnv.peekTrendWithCount(okEnv.ai, 10, 2, 'daily'), [{ keyword: '福岡', count: 2 }]);

	// 投稿失敗時: 元の語句と途中で入った語句の両方が残る
	const failEnv = await runDailyPost({
		failPost: true,
		keywords: [
			{ id: 'd1', keywords: ['東京'] },
			{ id: 'd2', keywords: ['東京'] },
		],
		onPost(ai) {
			countKeywords(ai, [
				{ id: 'mid1', keywords: ['福岡'] },
				{ id: 'mid2', keywords: ['福岡'] },
			]);
		},
	});
	assert.equal(failEnv.posts.length, 0);
	assert.deepEqual(failEnv.peekTrendWithCount(failEnv.ai, 10, 2, 'daily'), [
		{ keyword: '東京', count: 2 },
		{ keyword: '福岡', count: 2 },
	]);
});
