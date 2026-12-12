// 「今日よく見かけた言葉」の集計(src/utils/keyword-trend.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import loki from 'lokijs';
import { countKeywords, peekTrendWithCount, restoreTrendSnapshot, takeTrendSnapshot, takeTrendWithCount } from '../built/utils/keyword-trend.js';

function makeAi() {
	const db = new loki('test.json');
	return {
		getCollection(name) {
			return db.getCollection(name) ?? db.addCollection(name);
		},
	};
}

test('投稿数が多い順に上位を件数付きで返し、取り出し後にカウントをリセットする', () => {
	const ai = makeAi();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['東京', '大阪', '名古屋'] },
		{ id: 'n2', keywords: ['東京', '大阪'] },
		{ id: 'n3', keywords: ['東京'] },
	]);

	// minCount 既定値(2)未満の名古屋は含まれない
	assert.deepEqual(takeTrendWithCount(ai), [
		{ keyword: '東京', count: 3 },
		{ keyword: '大阪', count: 2 },
	]);
	// 取り出し後はリセットされている
	assert.deepEqual(takeTrendWithCount(ai), []);
});

test('同じ投稿 ID は二重カウントせず、1投稿内の重複も1回だけ数える', () => {
	const ai = makeAi();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['Misskey', 'Misskey', 'misskey'] },
	]);
	// 同じ投稿 ID をもう一度渡しても増えない(合計1回のままなので minCount=2 に届かない)
	countKeywords(ai, [
		{ id: 'n1', keywords: ['Misskey'] },
	]);
	assert.deepEqual(takeTrendWithCount(ai), []);

	// リセット後も n1 は既読のまま
	countKeywords(ai, [
		{ id: 'n1', keywords: ['Misskey'] },
		{ id: 'n2', keywords: ['Misskey'] },
	]);
	assert.deepEqual(takeTrendWithCount(ai), []);
});

test('英語の大文字・小文字を区別せず合算し、最も多い表記を代表にする', () => {
	const ai = makeAi();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['youtube'] },
		{ id: 'n2', keywords: ['YouTube'] },
		{ id: 'n3', keywords: ['YouTube'] },
		{ id: 'n4', keywords: ['claude'] },
		{ id: 'n5', keywords: ['Claude'] },
	]);

	// YouTube(計3: YouTube=2, youtube=1) > Claude(計2: Claude=1, claude=1 → 文字コード順で 'C' < 'c' の Claude)
	assert.deepEqual(takeTrendWithCount(ai), [
		{ keyword: 'YouTube', count: 3 },
		{ keyword: 'Claude', count: 2 },
	]);
});

test('小文字表記の方が多ければ小文字を代表にする', () => {
	const ai = makeAi();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['misskey'] },
		{ id: 'n2', keywords: ['misskey'] },
		{ id: 'n3', keywords: ['Misskey'] },
	]);

	assert.deepEqual(takeTrendWithCount(ai), [{ keyword: 'misskey', count: 3 }]);
});

test('旧形式データ(variants 無し・大文字キー混在)が残っていても合算して取り出せる', () => {
	const ai = makeAi();
	const col = ai.getCollection('_keyword_trend');
	col.insertOne({
		counts: { YouTube: 2, youtube: 1, Claude: 1 },
		seenNoteIds: ['old1', 'old2', 'old3'],
	});

	// アップデート後に新形式で追記されたケース
	countKeywords(ai, [
		{ id: 'new1', keywords: ['claude'] },
	]);

	// YouTube: 2+1=3 (YouTube=2 > youtube=1), Claude: 1+1=2 (Claude=1, claude=1 → 文字コード順で Claude)
	assert.deepEqual(takeTrendWithCount(ai), [
		{ keyword: 'YouTube', count: 3 },
		{ keyword: 'Claude', count: 2 },
	]);
});

test('constructor や __proto__ などの特別なプロパティ名でも壊れずに集計できる', () => {
	const ai = makeAi();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['Constructor', '__proto__', '東京'] },
	]);
	// 1件ずつなので minCount=2 に届かず空になる(Object 関数が書き換わったり文字列連結されたりしない)
	assert.equal(Object.prototype.hasOwnProperty.call(Object, 'Constructor'), false);
	assert.deepEqual(takeTrendWithCount(ai), []);

	// 2件以上あれば普通に集計される
	countKeywords(ai, [
		{ id: 'n2', keywords: ['Constructor', '__proto__'] },
		{ id: 'n3', keywords: ['constructor', '__proto__'] },
	]);
	assert.deepEqual(takeTrendWithCount(ai), [
		{ keyword: 'Constructor', count: 2 },
		{ keyword: '__proto__', count: 2 },
	]);
});

test('takeTrendWithCount は件数付きで最大10件まで多い順に返し、リセットする', () => {
	const ai = makeAi();
	const words = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11'];
	const notes = [];
	for (let i = 0; i < words.length; i++) {
		const count = words.length - i + 1; // A1=12件 ... A11=2件
		for (let c = 0; c < count; c++) {
			notes.push({ id: `n-${i}-${c}`, keywords: [words[i]] });
		}
	}
	countKeywords(ai, notes);

	const res = takeTrendWithCount(ai);
	assert.equal(res.length, 10);
	assert.deepEqual(res[0], { keyword: 'A1', count: 12 });
	assert.deepEqual(res[9], { keyword: 'A10', count: 3 });
	assert.deepEqual(takeTrendWithCount(ai), []);
});

test('daily / weekly / monthly がそれぞれ独立してカウント・リセットされる', () => {
	const ai = makeAi();
	countKeywords(ai, [
		{ id: 'd1-1', keywords: ['東京', '大阪'] },
		{ id: 'd1-2', keywords: ['東京', 'YouTube'] },
	]);

	// 1日目の日次リセット
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'daily'), [
		{ keyword: '東京', count: 2 },
	]);
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'daily'), []);

	// 2日目の投稿を追加
	countKeywords(ai, [
		{ id: 'd2-1', keywords: ['大阪', 'youtube'] },
		{ id: 'd2-2', keywords: ['大阪'] },
	]);

	// 2日目の日次は大阪のみ
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'daily'), [
		{ keyword: '大阪', count: 2 },
	]);

	// 週次は1日目+2日目の合算(大阪=3, 東京=2, YouTube=2 → 同数は日本語優先で東京が先)
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'weekly'), [
		{ keyword: '大阪', count: 3 },
		{ keyword: '東京', count: 2 },
		{ keyword: 'YouTube', count: 2 },
	]);
	// 週次リセット後は空
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'weekly'), []);

	// 翌週の投稿を追加
	countKeywords(ai, [
		{ id: 'w2-1', keywords: ['東京'] },
		{ id: 'w2-2', keywords: ['東京'] },
	]);

	// 月次は1週目+2週目の合算が残っている(東京=4, 大阪=3, YouTube=2)
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'monthly'), [
		{ keyword: '東京', count: 4 },
		{ keyword: '大阪', count: 3 },
		{ keyword: 'YouTube', count: 2 },
	]);
	// 月次リセット後は空だが、2週目の週次バケットはまだ残っている
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'monthly'), []);
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'weekly'), [
		{ keyword: '東京', count: 2 },
	]);
});

test('旧形式データ(weekly/monthly 無し)が残っていても壊れずに週次・月次を加算できる', () => {
	const ai = makeAi();
	const col = ai.getCollection('_keyword_trend');
	col.insertOne({
		counts: { 東京: 2 },
		variants: { 東京: { 東京: 2 } },
		seenNoteIds: ['old1', 'old2'],
	});

	countKeywords(ai, [
		{ id: 'new1', keywords: ['大阪'] },
		{ id: 'new2', keywords: ['大阪'] },
	]);

	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'daily'), [
		{ keyword: '大阪', count: 2 },
		{ keyword: '東京', count: 2 },
	]);
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'weekly'), [
		{ keyword: '大阪', count: 2 },
	]);
	assert.deepEqual(takeTrendWithCount(ai, 10, 2, 'monthly'), [
		{ keyword: '大阪', count: 2 },
	]);
});

test('countKeywords は空配列や既読ノートのみのときコレクションを更新しない', () => {
	const ai = makeAi();
	const col = ai.getCollection('_keyword_trend');
	let updates = 0;
	const origUpdate = col.update.bind(col);
	col.update = doc => {
		updates++;
		return origUpdate(doc);
	};

	countKeywords(ai, []);
	assert.equal(updates, 0);

	countKeywords(ai, [{ id: 'n1', keywords: ['東京'] }]);
	assert.equal(updates, 1);

	countKeywords(ai, [{ id: 'n1', keywords: ['東京'] }]);
	assert.equal(updates, 1);
});

test('全角・半角の差(英数字・カタカナ)を NFKC で合算し、同投稿内の表記ゆれも1回だけ数える', () => {
	const ai = makeAi();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['Ｍｉｓｓｋｅｙ', 'Misskey'] },
		{ id: 'n2', keywords: ['Ｍｉｓｓｋｅｙ'] },
		{ id: 'n3', keywords: ['ｶﾀｶﾅ'] },
		{ id: 'n4', keywords: ['カタカナ'] },
	]);

	// カタカナ(計2: 全角1・半角1 → 日本語優先で全角カタカナ) > Ｍｉｓｓｋｅｙ(計2: 全角2・半角1 → 多い方の全角表記)
	assert.deepEqual(takeTrendWithCount(ai), [
		{ keyword: 'カタカナ', count: 2 },
		{ keyword: 'Ｍｉｓｓｋｅｙ', count: 2 },
	]);
});

test('同率順位は日本語(半角カタカナ含む)を英数字・記号より優先し、全角日本語を半角カタカナより優先する', () => {
	const ai = makeAi();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['Alpha', '@tag', 'ｶﾀｶﾅ', 'ずんだもん', 'Misskey日本語', '東京'] },
		{ id: 'n2', keywords: ['Alpha', '@tag', 'ｶﾀｶﾅ', 'ずんだもん', 'Misskey日本語', '東京'] },
	]);

	// 全角日本語あり(Misskey日本語 < ずんだもん < 東京) → 半角カタカナ(ｶﾀｶﾅ) → 日本語なし(@tag < Alpha)
	assert.deepEqual(takeTrendWithCount(ai), [
		{ keyword: 'Misskey日本語', count: 2 },
		{ keyword: 'ずんだもん', count: 2 },
		{ keyword: '東京', count: 2 },
		{ keyword: 'ｶﾀｶﾅ', count: 2 },
		{ keyword: '@tag', count: 2 },
		{ keyword: 'Alpha', count: 2 },
	]);
});

test('takeTrendSnapshot は取り出しと同時にリセットし、restoreTrendSnapshot で途中追加分を保ったまま復元できる', () => {
	const ai = makeAi();
	countKeywords(ai, [
		{ id: 'n1', keywords: ['東京', '大阪'] },
		{ id: 'n2', keywords: ['東京'] },
	]);

	const { trend, snapshot } = takeTrendSnapshot(ai, 10, 2, 'daily');
	assert.deepEqual(trend, [{ keyword: '東京', count: 2 }]);
	assert.deepEqual(peekTrendWithCount(ai, 10, 1, 'daily'), []);
	// weekly / monthly は残っている
	assert.deepEqual(peekTrendWithCount(ai, 10, 2, 'weekly'), [{ keyword: '東京', count: 2 }]);

	// 投稿処理中に新しく学習された語句
	countKeywords(ai, [
		{ id: 'n3', keywords: ['大阪', '福岡'] },
	]);

	// 投稿失敗を想定してスナップショットを復元すると、元の分 + 途中追加分が合算される
	restoreTrendSnapshot(ai, snapshot);
	assert.deepEqual(peekTrendWithCount(ai, 10, 1, 'daily'), [
		{ keyword: '大阪', count: 2 },
		{ keyword: '東京', count: 2 },
		{ keyword: '福岡', count: 1 },
	]);
});
