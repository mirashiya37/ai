// 学習した語句(名詞・形容詞)を混ぜたアイテム生成(src/utils/gen-item-with-keyword.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import seedrandom from 'seedrandom';
import { getLearnedKeywords, getLearnedAdjectives, genItemWithKeyword, KEYWORD_MAX_LENGTH } from '../built/utils/gen-item-with-keyword.js';
import { genItem, itemPrefixes, items } from '../built/vocabulary.js';

const seqRng = values => {
	let i = 0;
	return () => values[i++] ?? 0.5;
};

// 変更前の genItemWithKeyword(形容詞が空のときに完全一致することを検証するための基準実装)
function legacyGenItemWithKeyword(keywords, rng = Math.random) {
	const useKeyword = rng() < 0.3;
	const pick = rng();

	keywords = keywords.filter(keyword => keyword.length <= KEYWORD_MAX_LENGTH);
	if (!useKeyword || keywords.length === 0) return genItem(rng);

	const keyword = keywords[Math.floor(pick * keywords.length)];
	if (Math.floor(rng() * 5) === 0) return keyword;
	return itemPrefixes[Math.floor(rng() * itemPrefixes.length)] + keyword;
}

test('形容詞が空のとき、複数のシードで変更前とまったく同じ結果になる(おみくじの同日再現性)', () => {
	const keywords = ['スカイツリー', 'ずんだもん', 'ジンギスカン', '武勇伝'];
	for (let i = 0; i < 30; i++) {
		const seed = `2026/12/12@user${i}`;
		assert.equal(
			genItemWithKeyword(keywords, seedrandom(seed), []),
			legacyGenItemWithKeyword(keywords, seedrandom(seed)),
			`seed=${seed}`,
		);
		assert.equal(
			genItemWithKeyword([], seedrandom(seed), []),
			legacyGenItemWithKeyword([], seedrandom(seed)),
			`empty keywords seed=${seed}`,
		);
	}
});

test('学習した形容詞と学習した名詞を組み合わせて生成できる', () => {
	// useKeyword=0.1(true), pick=0, prefixCheck=0.5(!==0), itemPrefix=0, useAdjective=0.1(<0.3), pickAdj=0
	const result = genItemWithKeyword(['スカイツリー'], seqRng([0.1, 0, 0.5, 0, 0.1, 0]), ['香ばしい']);
	assert.equal(result, '香ばしいスカイツリー');
});

test('学習した形容詞と既存アイテムを組み合わせて生成できる', () => {
	// useKeyword=0.5(false), pick=0, genItem(rng)でprefixなし(0.0)+item(0)+andなし(0.5), useAdjective=0.1(<0.3), pickAdj=0, body=items[0]
	const result = genItemWithKeyword(['スカイツリー'], seqRng([0.5, 0, 0.0, 0, 0.5, 0.1, 0, 0]), ['かわいい']);
	assert.equal(result, 'かわいい' + items[0]);
});

test('学習した名詞と既存接頭辞を組み合わせて生成できる', () => {
	// useKeyword=0.1(true), pick=0, prefixCheck=0.5(!==0), itemPrefix=0, useAdjective=0.5(>=0.3)
	const result = genItemWithKeyword(['スカイツリー'], seqRng([0.1, 0, 0.5, 0, 0.5]), ['かわいい']);
	assert.equal(result, itemPrefixes[0] + 'スカイツリー');
});

test('10文字を超える形容詞は使われず、従来の結果を返す', () => {
	const tooLong = 'あ'.repeat(11);
	// useKeyword=0.1(true), pick=0, prefixCheck=0.5(!==0), itemPrefix=0
	const result = genItemWithKeyword(['スカイツリー'], seqRng([0.1, 0, 0.5, 0]), [tooLong]);
	assert.equal(result, itemPrefixes[0] + 'スカイツリー');
});

test('同じシードなら同じ結果になる(おみくじの再現性)', () => {
	const a = genItemWithKeyword(['スカイツリー', 'ずんだもん'], seedrandom('2026/12/12@user1'), ['香ばしい', 'かわいい']);
	const b = genItemWithKeyword(['スカイツリー', 'ずんだもん'], seedrandom('2026/12/12@user1'), ['香ばしい', 'かわいい']);
	assert.equal(a, b);
});

test('getLearnedKeywords / getLearnedAdjectives は learnedBefore より前の語だけを学習順で返す', () => {
	const cols = {
		_keyword_learnedKeywords: [
			{ keyword: 'B', learnedAt: 200 },
			{ keyword: 'A', learnedAt: 100 },
			{ keyword: 'C', learnedAt: 300 },
		],
		_keyword_learnedAdjectives: [
			{ keyword: 'かわいい', learnedAt: 150 },
			{ keyword: '香ばしい', learnedAt: 50 },
			{ keyword: 'やばい', learnedAt: 250 },
		],
	};
	const ai = { getCollection: name => ({ find: () => cols[name] }) };

	assert.deepEqual(getLearnedKeywords(ai, 250), ['A', 'B']);
	assert.deepEqual(getLearnedAdjectives(ai, 200), ['香ばしい', 'かわいい']);
});
