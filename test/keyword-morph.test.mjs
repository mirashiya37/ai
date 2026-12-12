// 学習: Sudachi による形態素解析(src/modules/keyword/sudachi.ts)と、本物の解析結果での語の判定(token-filter.ts)
// 本物の Sudachi(sudachipy、full 辞書)を使う。入っていなければ skip する
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const has = command => spawnSync('sh', ['-c', `command -v ${command}`]).status === 0;
const skipReason = command => !has(command) ? `${command} が入っていない` : false;

// 「田中さん」は full 辞書に1語(固有名詞,一般)で載っているので、例文は敬称を付けない
const TEXTS = ['初音ミクと東京へ行った', '田中は武勇伝を語った', ''];

async function assertTokens(result) {
	const { isLearnableToken, kindOf } = await import('../built/modules/keyword/token-filter.js');
	const none = new Set();

	assert.equal(result.length, TEXTS.length, 'テキストごとに結果がある');
	assert.deepEqual(result[2], [], '空のテキストは語なし');

	const find = (tokens, surface) => tokens.find(token => token[0] === surface);
	const miku = find(result[0], '初音ミク');
	const tokyo = find(result[0], '東京');
	const tanaka = find(result[1], '田中');
	const buyuden = find(result[1], '武勇伝');

	// 並びは IPADIC と同じ: [表層形, 品詞, 細分類1, 細分類2, 細分類3, 活用型, 活用形, 原形, 読み]
	assert.deepEqual([miku[1], miku[2], miku[8]], ['名詞', '固有名詞', 'ハツネミク']);

	const learnable = result.flat().filter(token => isLearnableToken(token, none)).map(token => [token[0], kindOf(token)]);
	assert.deepEqual(learnable, [['初音ミク', 'proper'], ['東京', 'proper'], ['武勇伝', 'common']], '人名の姓(田中)は覚えない');
	assert.ok(tanaka && tokyo && buyuden);
}

test('Sudachi: 空配列を渡したときはプロセスを起動せず空配列を返す', async () => {
	const { sudachi } = await import('../built/modules/keyword/sudachi.js');
	assert.deepEqual(await sudachi([], '__nonexistent_sudachipy__', 'full'), []);
});

test('Sudachi: テキストごとに IPADIC 形式のトークンを返し、覚える語を正しく判定できる', { skip: skipReason('sudachipy') }, async () => {
	const { sudachi } = await import('../built/modules/keyword/sudachi.js');
	await assertTokens(await sudachi(TEXTS, 'sudachipy', 'full'));
});

test('Sudachi: 辞書に未登録のカタカナ造語(OOV)や普通名詞が trendKeywordsOf で抽出される', { skip: skipReason('sudachipy') }, async () => {
	const { sudachi } = await import('../built/modules/keyword/sudachi.js');
	const { trendKeywordsOf, isTrendOovKatakanaNoun } = await import('../built/modules/keyword/token-filter.js');
	const [tokens] = await sudachi(['ミヤラキーズとラーメンを食べた'], 'sudachipy', 'full');
	const oov = tokens.find(t => t[0] === 'ミヤラキーズ');
	assert.ok(oov, '未登録カタカナ造語が1トークンとして返る');
	assert.equal(isTrendOovKatakanaNoun(oov), true, 'OOV カタカナ名詞として判定される');
	assert.deepEqual(trendKeywordsOf(tokens), ['ミヤラキーズ', 'ラーメン']);
});
