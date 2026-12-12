// 学習: 覚える語の判定と分類(src/modules/keyword/token-filter.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLearnableToken, isLearnableCommonNoun, isTrendOovKatakanaNoun, normalizeIgnoredKeywords, adjectiveBaseOf, isExcludedAdjective, kindOf, trendKeywordsOf } from '../built/modules/keyword/token-filter.js';

// Sudachi 形式のトークン: [表層形, 品詞, 品詞細分類1, 品詞細分類2, 品詞細分類3, 活用型, 活用形, 原形, 読み]
const token = (s, pos, reading = 'ヨミ') => [s, ...pos, '*', '*', s, ...(reading == null ? [] : [reading])];
const proper = (s, sub2 = '一般', sub3 = '*') => token(s, ['名詞', '固有名詞', sub2, sub3]);
const common = (s, sub2 = '一般', reading) => token(s, ['名詞', '普通名詞', sub2, '*'], reading);
const none = new Set();

test('固有名詞は覚える。人名は姓・名だけを除き、フルネーム(一般)は覚える', () => {
	assert.equal(isLearnableToken(proper('ずんだもん'), none), true);
	assert.equal(isLearnableToken(proper('東京', '地名', '一般'), none), true);
	assert.equal(isLearnableToken(proper('初音ミク', '人名', '一般'), none), true);
	assert.equal(isLearnableToken(proper('田中', '人名', '姓'), none), false);
	assert.equal(isLearnableToken(proper('太郎', '人名', '名'), none), false);
});

test('普通名詞は、細分類が一般・3文字以上・英数字だけやひらがなだけでない語だけ', () => {
	assert.equal(isLearnableCommonNoun(common('武勇伝')), true);
	assert.equal(isLearnableCommonNoun(token('ジンギスカン', ['名詞', '一般', '*', '*'])), true, 'IPADIC の並び');
	assert.equal(isLearnableCommonNoun(common('天気')), false);
	assert.equal(isLearnableCommonNoun(common('ほんとう')), false);
	assert.equal(isLearnableCommonNoun(common('site')), false);
	assert.equal(isLearnableCommonNoun(common('ＬＬＭ')), false);
	assert.equal(isLearnableCommonNoun(common('発見する', 'サ変可能')), false);
	assert.equal(isLearnableCommonNoun(common('武勇伝', '一般', null)), false, '読みが無い');
});

test('読みが無い語と、覚えないようにした語は覚えない', () => {
	assert.equal(isLearnableToken(token('ずんだもん', ['名詞', '固有名詞', '一般', '*'], null), none), false);
	assert.equal(isLearnableToken(proper('ずんだもん'), new Set(['ずんだもん'])), false);
	assert.equal(isLearnableToken(token('走る', ['動詞', '一般', '*', '*']), none), false);
});

test('kindOf は固有名詞と普通名詞を見分ける', () => {
	assert.equal(kindOf(proper('初音ミク')), 'proper');
	assert.equal(kindOf(common('武勇伝')), 'common');
});

test('「よく見かけた言葉」には、2文字以上の固有名詞・3文字以上の普通名詞(一般)・3〜15文字のカタカナ未登録名詞を数える', () => {
	assert.deepEqual(
		trendKeywordsOf([
			proper('初音ミク'),
			proper('東京'),
			proper('田中', '人名', '姓'),
			proper('太郎', '人名', '名'),
			proper('X'),
			proper('AI'),
			common('武勇伝'),
			common('ジンギスカン'),
			common('天気'),
			common('ほんとう'),
			common('site'),
			common('確定申告', 'サ変可能'),
			common('ゼンゼロ', '一般', null), // OOV カタカナ名詞
			common('ｾﾞﾝｾﾞﾛ', '一般', null), // 半角カタカナ OOV 名詞も NFKC 正規化で対象
			common('ミヤラ・キー', '一般', null), // OOV カタカナ+中黒・長音
			common('アァ', '一般', null), // 2文字 OOV は除外
			common('アアアア', '一般', null), // 同一文字の連続は除外
			common('ーーー', '一般', null), // 長音のみは除外
			common('ア・・・', '一般', null), // カタカナ1文字+記号は除外
			common('アイウエオカキクケコサシスセソタ', '一般', null), // 16文字 OOV は除外
			common('unknowntag', '一般', null), // 英字 OOV は除外
			token('走る', ['動詞', '一般', '*', '*']),
		]),
		['初音ミク', '東京', 'AI', '武勇伝', 'ジンギスカン', 'ゼンゼロ', 'ｾﾞﾝｾﾞﾛ', 'ミヤラ・キー']
	);
	assert.equal(isLearnableToken(proper('X'), none), true, '語句の学習自体は1文字の固有名詞も従来どおり対象');
	assert.equal(isTrendOovKatakanaNoun(common('ブルアカ', '一般', null)), true);
	assert.equal(isTrendOovKatakanaNoun(common('ラーメン', '一般', 'ラーメン')), false, '読みあり(辞書登録済み)は OOV ではない');
	assert.deepEqual(
		trendKeywordsOf(
			[proper('YouTube'), proper('youtube'), proper('ＹｏｕＴｕｂｅ'), proper('東京')],
			normalizeIgnoredKeywords([' YouTube '])
		),
		['東京'],
		'ignored は trim・NFKC・大文字小文字をそろえて除外する'
	);
	assert.deepEqual(trendKeywordsOf([]), []);
});

const adj = (surface, base = surface, sub1 = '一般', reading = 'ヨミ') => [surface, '形容詞', sub1, '*', '*', '形容詞', '基本形', base, ...(reading == null ? [] : [reading])];

test('イ形容詞は自立語の原形(終止形)を覚える(漢字・カタカナ含む2文字以上、ひらがなのみは3文字以上)', () => {
	assert.equal(adjectiveBaseOf(adj('美味しかった', '美味しい'), none), '美味しい');
	assert.equal(adjectiveBaseOf(adj('尊い'), none), '尊い');
	assert.equal(adjectiveBaseOf(adj('かわいい'), none), 'かわいい');
	assert.equal(adjectiveBaseOf(adj('やばい', 'やばい', '自立'), none), 'やばい', 'IPADIC の並び');
	assert.equal(adjectiveBaseOf(adj('悲しい'), none), '悲しい', '悪口でない語は覚える');
	assert.equal(adjectiveBaseOf(adj('怖い'), none), '怖い');
	assert.equal(adjectiveBaseOf(adj('痛い'), none), '痛い');

	assert.equal(adjectiveBaseOf(adj('いい'), none), null, 'ひらがな2文字は除外');
	assert.equal(adjectiveBaseOf(adj('ない', 'ない', '非自立可能'), none), null, '非自立は除外');
	assert.equal(adjectiveBaseOf(adj('よい', 'よい', '非自立可能'), none), null);
	assert.equal(adjectiveBaseOf(token('静か', ['形状詞', '一般', '*', '*']), none), null, '形状詞は除外');
	assert.equal(adjectiveBaseOf(adj('美味しかった', '美味しい', '一般', null), none), null, '読みが無い');
	assert.equal(adjectiveBaseOf(adj('すごい', '*'), none), null, '原形が無い');
	assert.equal(adjectiveBaseOf(adj('美味しい'), new Set(['美味しい'])), null, '/forget 済み');
});

test('覚えない形容詞の一覧の語は、カタカナ表記でも除外する', () => {
	assert.equal(isExcludedAdjective('きもい'), true);
	assert.equal(isExcludedAdjective('キモい'), true);
	assert.equal(isExcludedAdjective('ダサい'), true);
	assert.equal(isExcludedAdjective('ウザい'), true);
	assert.equal(isExcludedAdjective('臭い'), true);
	assert.equal(isExcludedAdjective('くさい'), true);
	assert.equal(isExcludedAdjective('悪い'), true);
	assert.equal(isExcludedAdjective('ワルい'), true);
	assert.equal(isExcludedAdjective('美味しい'), false);

	assert.equal(adjectiveBaseOf(adj('キモい'), none), null);
	assert.equal(adjectiveBaseOf(adj('うざい'), none), null);
	assert.equal(adjectiveBaseOf(adj('ダサかった', 'ダサい'), none), null);
	assert.equal(adjectiveBaseOf(adj('臭い'), none), null);
	assert.equal(adjectiveBaseOf(adj('悪い'), none), null);
	assert.equal(adjectiveBaseOf(adj('ワルい'), none), null);
});
