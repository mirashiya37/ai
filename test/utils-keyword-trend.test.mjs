// 「今日よく見かけた言葉」の集計(src/utils/keyword-trend.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import loki from 'lokijs';
import { countKeywords, takeTrendWithCount } from '../built/utils/keyword-trend.js';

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
