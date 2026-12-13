// 学習: 覚える語の選び方(src/modules/keyword/pick-candidate.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickAdjectiveCandidate, pickCandidate, resolveProperRate, DEFAULT_PROPER_RATE } from '../built/modules/keyword/pick-candidate.js';
import { kindOf } from '../built/modules/keyword/token-filter.js';

// Sudachi 形式のトークン: [表層形, 品詞, 品詞細分類1, 品詞細分類2, 品詞細分類3, ...]
const proper = s => [s, '名詞', '固有名詞', '一般', '*', '*', s, 'ヨミ'];
const common = s => [s, '名詞', '普通名詞', '一般', '*', '*', s, 'ヨミ'];
const candidates = (p, c) => [
	...Array.from({ length: p }, (_, i) => proper('固' + 'あ'.repeat(i % 4 + 1) + i)),
	...Array.from({ length: c }, (_, i) => common('普' + 'あ'.repeat(i % 4 + 2) + i)),
];
const properShare = (cands, rate, n = 40000) => {
	let p = 0;
	for (let i = 0; i < n; i++) if (kindOf(pickCandidate([...cands], rate)) === 'proper') p++;
	return p / n;
};

test('固有名詞が選ばれる割合は、設定した確率になる', () => {
	for (const rate of [0.6, 0.3]) {
		const share = properShare(candidates(10, 25), rate);
		assert.ok(Math.abs(share - rate) < 0.02, `rate ${rate}: ${share}`);
	}
	assert.equal(properShare(candidates(10, 25), 1, 2000), 1);
	assert.equal(properShare(candidates(10, 25), 0, 2000), 0);
});

test('選んだ側に候補がなければ、もう一方から選ぶ', () => {
	assert.equal(kindOf(pickCandidate(candidates(0, 5), 1)), 'common');
	assert.equal(kindOf(pickCandidate(candidates(5, 0), 0)), 'proper');
	assert.equal(pickCandidate([], 0.6), undefined);
});

test('渡した配列を書き換えない', () => {
	const cands = candidates(3, 3);
	const before = JSON.stringify(cands);
	pickCandidate(cands, 0.6);
	assert.equal(JSON.stringify(cands), before);
});

test('同じ種類の中では、長い語が選ばれやすい', () => {
	const pool = ['ア', 'アイ', 'アイウ', 'アイウエ', 'アイウエオ'].map(proper);
	let long = 0, short = 0;
	for (let i = 0; i < 20000; i++) {
		const len = pickCandidate([...pool], 1)[0].length;
		if (len >= 4) long++;
		if (len <= 2) short++;
	}
	assert.ok(long > short * 2, `long ${long}, short ${short}`);
});

test('resolveProperRate は 0〜1 の数だけを受け、それ以外は初期値にする', () => {
	assert.equal(DEFAULT_PROPER_RATE, 0.6);
	for (const [value, expected] of [[0.6, 0.6], [0.7, 0.7], [0, 0], [1, 1]]) assert.equal(resolveProperRate(value), expected);
	for (const value of [1.5, -0.1, '0.7', 'abc', '', undefined, null, NaN]) assert.equal(resolveProperRate(value), DEFAULT_PROPER_RATE);
});

test('{ token, noteId } 形式の候補を渡したとき、選ばれたトークン元のオブジェクトがそのまま返る', () => {
	const wrapped = [
		{ token: proper('ずんだもん'), noteId: 'note-1' },
		{ token: proper('ずんだもん'), noteId: 'note-2' },
		{ token: common('武勇伝'), noteId: 'note-3' },
	];
	const before = JSON.stringify(wrapped);

	// 同じ語でも異なるノート由来なら、乱数に応じてそれぞれの候補オブジェクトが返る
	const firstProper = pickCandidate(wrapped, 1, () => 0.99);
	const secondProper = pickCandidate(wrapped, 1, () => 0.01);
	assert.ok(firstProper === wrapped[0] || firstProper === wrapped[1]);
	assert.ok(secondProper === wrapped[0] || secondProper === wrapped[1]);
	assert.notEqual(firstProper, secondProper);
	assert.deepEqual(new Set([firstProper.noteId, secondProper.noteId]), new Set(['note-1', 'note-2']));

	const pickedCommon = pickCandidate(wrapped, 0, () => 0.5);
	assert.equal(pickedCommon, wrapped[2]);
	assert.equal(pickedCommon.noteId, 'note-3');

	assert.equal(JSON.stringify(wrapped), before);
});

test('pickAdjectiveCandidate は重複を除いてから、長い語が選ばれやすいように1つ選ぶ', () => {
	assert.equal(pickAdjectiveCandidate([]), undefined);
	assert.equal(pickAdjectiveCandidate(['尊い']), '尊い');

	// 固定乱数で順位ごとの選ばれ方を確かめる(1 - sqrt(r) なので、r が大きいほど先頭=長い語)
	const fixedPool = ['熱い', '熱い', '奇妙な', 'シュールな'];
	assert.equal(pickAdjectiveCandidate(fixedPool, () => 0.99), 'シュールな');
	assert.equal(pickAdjectiveCandidate(fixedPool, () => 0.25), '奇妙な');
	assert.equal(pickAdjectiveCandidate(fixedPool, () => 0.01), '熱い');

	// 重複した短い語が大量にあっても、長い語が選ばれやすい
	const pool = [
		...Array(50).fill('熱い'),
		'奇妙な',
		'美味しい',
		'甘酸っぱい',
		'シュールな',
	];
	const before = JSON.stringify(pool);
	let long = 0, short = 0;
	for (let i = 0; i < 20000; i++) {
		const picked = pickAdjectiveCandidate(pool);
		if (picked.length >= 5) long++;
		if (picked === '熱い') short++;
	}
	assert.ok(long > short * 3, `long ${long}, short ${short}`);
	assert.equal(JSON.stringify(pool), before, '渡した配列を書き換えない');
});
