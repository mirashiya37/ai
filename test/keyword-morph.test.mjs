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

test('Sudachi: イ形容詞とナ形容詞(形状詞・形状詞可能)を判定し、貶す語や汎用的すぎる基本語を除外する', { skip: skipReason('sudachipy') }, async () => {
	const { sudachi } = await import('../built/modules/keyword/sudachi.js');
	const { adjectiveBaseOf } = await import('../built/modules/keyword/token-filter.js');
	const none = new Set();
	const res = await sudachi([
		'シュールで奇妙な映画が美味しかった',
		'不気味でレトロな部屋だったけどやさしい人がいた',
		'多い日も普通で大丈夫だし最悪なことはない',
	], 'sudachipy', 'full');

	const extracted = res.map(tokens => tokens.map(t => adjectiveBaseOf(t, none)).filter(v => v != null));
	assert.deepEqual(extracted[0], ['シュールな', '奇妙な', '美味しい']);
	assert.deepEqual(extracted[1], ['不気味な', 'レトロな', 'やさしい']);
	assert.deepEqual(extracted[2], []);
});

test('Sudachi: 2トークン結合(名詞+っぽい/らしい/的)を抽出し、代名詞・伝聞のらしい・否定接頭辞の直後を除外する', { skip: skipReason('sudachipy') }, async () => {
	const { sudachi } = await import('../built/modules/keyword/sudachi.js');
	const { adjectivesOf } = await import('../built/modules/keyword/token-filter.js');
	const none = new Set();
	const res = await sudachi([
		'猫っぽかったし昭和っぽい喫茶店で宇宙的な話をした',
		'初音ミクっぽい声と猫らしい動きだった',
		'明日は雨らしいしそれっぽい理由を田中っぽい人が言った',
		'非科学的な話や非日常的な体験',
		'超かわいいし超猫っぽい仕草で超人っぽい動きだった',
	], 'sudachipy', 'full');

	const extracted = res.map(tokens => adjectivesOf(tokens, none));
	assert.deepEqual(extracted[0], ['猫っぽい', '昭和っぽい', '宇宙的な']);
	assert.deepEqual(extracted[1], ['初音ミクっぽい', '猫らしい']);
	assert.deepEqual(extracted[2], []);
	assert.deepEqual(extracted[3], [], '否定の接頭辞「非」の直後は意味が逆になるため除外');
	assert.deepEqual(extracted[4], ['かわいい', '猫っぽい', '超人っぽい'], '強調の接頭辞「超」の直後や1語名詞「超人」は対象');
});
