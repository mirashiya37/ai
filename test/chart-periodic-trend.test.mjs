// チャート: 週次・月次「よく見かけた言葉」の定期投稿(src/modules/chart/index.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');
const skipReason = !hasConfig && 'config.json がない';

async function createChartEnv({ failUpload = false } = {}) {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const { default: ChartModule, isLastDayOfMonth } = await import('../built/modules/chart/index.js');
	const { countKeywords } = await import('../built/utils/keyword-trend.js');

	const db = new loki('test.json');
	const uploaded = [];
	const apiCalls = [];
	const posts = [];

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
		post(params) {
			posts.push(params);
		},
	};

	const mod = new ChartModule();
	mod.init(ai);

	return { ai, mod, uploaded, apiCalls, posts, isLastDayOfMonth, countKeywords };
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

async function runDailyPost({ failUpload = false, keywords = [] } = {}) {
	const env = await createChartEnv({ failUpload });
	if (keywords.length > 0) env.countKeywords(env.ai, keywords);
	// @bindThis のメソッドには直接代入せず Object.defineProperty で差し替える
	Object.defineProperty(env.mod, 'genChart', {
		value: async () => ({ id: 'chart-file' }),
		configurable: true,
	});
	const origGetHours = Date.prototype.getHours;
	Date.prototype.getHours = () => 22;
	try {
		await env.mod.post();
	} finally {
		Date.prototype.getHours = origGetHours;
	}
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
