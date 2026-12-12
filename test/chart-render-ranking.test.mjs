// チャート: 「今日よく見かけた言葉」のランキング画像描画(src/modules/chart/render-ranking.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatRankingAlt, rankItems, renderRanking } from '../built/modules/chart/render-ranking.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngDimensions(buf) {
	assert.equal(buf.subarray(0, 8).equals(PNG_SIGNATURE), true, 'PNG シグネチャで始まる');
	// IHDR チャンク: 16..19 が width、20..23 が height (big-endian)
	return {
		width: buf.readUInt32BE(16),
		height: buf.readUInt32BE(20),
	};
}

test('rankItems は同率順位を同じ順位にして次の順位を飛ばす', () => {
	const ranked = rankItems([
		{ keyword: 'YouTube', count: 18 },
		{ keyword: 'Claude', count: 12 },
		{ keyword: 'Gemini', count: 12 },
		{ keyword: 'ずんだもん', count: 9 },
	]);
	assert.deepEqual(
		ranked.map(r => [r.rank, r.keyword, r.count]),
		[
			[1, 'YouTube', 18],
			[2, 'Claude', 12],
			[2, 'Gemini', 12],
			[4, 'ずんだもん', 9],
		]
	);
	assert.deepEqual(rankItems([]), []);
});

test('formatRankingAlt は同率順位付きの代替テキストを500字以内で返す', () => {
	const alt = formatRankingAlt([
		{ keyword: 'YouTube', count: 18 },
		{ keyword: 'Claude', count: 12 },
		{ keyword: 'Gemini', count: 12 },
		{ keyword: 'ずんだもん', count: 9 },
	]);
	assert.equal(alt, '今日よく見かけた言葉: 1. YouTube(18件) / 2. Claude(12件) / 2. Gemini(12件) / 4. ずんだもん(9件)');

	const longItems = Array.from({ length: 10 }, (_, i) => ({
		keyword: '𩸽'.repeat(40) + i,
		count: 10 - i,
	}));
	const longAlt = formatRankingAlt(longItems);
	assert.ok(longAlt.length <= 500);
	assert.equal(longAlt.endsWith('…'), true);
	// 末尾の省略記号の直前が壊れたサロゲートペア(単独のハイサロゲート)になっていないこと
	const beforeEllipsis = longAlt.charCodeAt(longAlt.length - 2);
	assert.equal(beforeEllipsis >= 0xd800 && beforeEllipsis <= 0xdbff, false);
});

test('ランキング画像(1280x768 PNG)を1件・10件・同率・長い語句・0件で生成できる', () => {
	const one = renderRanking([{ keyword: 'YouTube', count: 5 }]);
	assert.deepEqual(pngDimensions(one), { width: 1280, height: 768 });

	const ten = renderRanking([
		{ keyword: 'YouTube', count: 18 },
		{ keyword: 'Claude', count: 12 },
		{ keyword: 'Gemini', count: 12 },
		{ keyword: 'ずんだもん', count: 9 },
		{ keyword: 'とても長い固有名詞のテスト文字列で省略されることを確認する', count: 7 },
		{ keyword: '東京', count: 6 },
		{ keyword: '大阪', count: 5 },
		{ keyword: '札幌', count: 4 },
		{ keyword: '福岡', count: 3 },
		{ keyword: '京都', count: 2 },
	]);
	assert.deepEqual(pngDimensions(ten), { width: 1280, height: 768 });
	assert.ok(ten.length > one.length, '10件の画像は1件の画像より情報量が多い');

	const empty = renderRanking([]);
	assert.deepEqual(pngDimensions(empty), { width: 1280, height: 768 });

	// カスタムタイトル・4桁件数でも 1280x768 PNG を生成できる
	const large = renderRanking([
		{ keyword: 'YouTube', count: 1234 },
		{ keyword: 'Claude', count: 567 },
	], '12月によく見かけた言葉');
	assert.deepEqual(pngDimensions(large), { width: 1280, height: 768 });
	assert.equal(
		formatRankingAlt([{ keyword: 'YouTube', count: 1234 }], '今週よく見かけた言葉'),
		'今週よく見かけた言葉: 1. YouTube(1234件)'
	);
});
