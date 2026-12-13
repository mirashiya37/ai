// 学習: 覚える語の判定と分類(src/modules/keyword/token-filter.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLearnableToken, isLearnableCommonNoun, isTrendOovKatakanaNoun, normalizeIgnoredKeywords, adjectiveBaseOf, compoundAdjectiveOf, adjectivesOf, isExcludedAdjective, kindOf, trendKeywordsOf } from '../built/modules/keyword/token-filter.js';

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
const naAdj = (surface, base = surface, sub1 = '一般', reading = 'ヨミ') => [surface, '形状詞', sub1, '*', '*', '*', '*', base, ...(reading == null ? [] : [reading])];
const naNoun = (surface, base = surface, reading = 'ヨミ') => [surface, '名詞', '普通名詞', '形状詞可能', '*', '*', '*', base, ...(reading == null ? [] : [reading])];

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
	assert.equal(adjectiveBaseOf(adj('美味しかった', '美味しい', '一般', null), none), null, '読みが無い');
	assert.equal(adjectiveBaseOf(adj('すごい', '*'), none), null, '原形が無い');
	assert.equal(adjectiveBaseOf(adj('美味しい'), new Set(['美味しい'])), null, '/forget 済み');
});

test('ナ形容詞(形状詞・一般と普通名詞・形状詞可能)は語幹に「な」を付けて覚える(2文字以上、ひらがな・英数字のみや末尾「な」は除外)', () => {
	assert.equal(adjectiveBaseOf(naNoun('シュール'), none), 'シュールな');
	assert.equal(adjectiveBaseOf(naNoun('不気味'), none), '不気味な');
	assert.equal(adjectiveBaseOf(naNoun('幻想的'), none), '幻想的な');
	assert.equal(adjectiveBaseOf(naAdj('奇妙'), none), '奇妙な');
	assert.equal(adjectiveBaseOf(naAdj('静か'), none), '静かな');
	assert.equal(adjectiveBaseOf(naAdj('ワイルド'), none), 'ワイルドな');

	assert.equal(adjectiveBaseOf(naAdj('変'), none), null, '1文字は除外');
	assert.equal(adjectiveBaseOf(naAdj('きれい'), none), null, 'ひらがなのみは除外');
	assert.equal(adjectiveBaseOf(naAdj('cool'), none), null, '英数字のみは除外');
	assert.equal(adjectiveBaseOf(naAdj('頑な'), none), null, '末尾が「な」の語幹は除外');
	assert.equal(adjectiveBaseOf(naAdj('堂々', '堂々', 'タリ'), none), null, '細分類が一般以外は除外');
	assert.equal(adjectiveBaseOf(naAdj('よう', 'よう', '助動詞語幹'), none), null, '助動詞語幹は除外');
	assert.equal(adjectiveBaseOf(naNoun('シュール', 'シュール', null), none), null, '読みが無い');
	assert.equal(adjectiveBaseOf(naNoun('シュール', '*'), none), null, '原形が無い');
	assert.equal(adjectiveBaseOf(naNoun('シュール'), new Set(['シュールな'])), null, '/forget 済み(な付き)');
	assert.equal(adjectiveBaseOf(naNoun('シュール'), new Set(['シュール'])), null, '/forget 済み(語幹)');
});

test('覚えない形容詞・形状詞の一覧の語(貶す語・汎用的すぎる基本語)は、カタカナ表記や「な」付きでも除外する', () => {
	assert.equal(isExcludedAdjective('きもい'), true);
	assert.equal(isExcludedAdjective('キモい'), true);
	assert.equal(isExcludedAdjective('ダサい'), true);
	assert.equal(isExcludedAdjective('ウザい'), true);
	assert.equal(isExcludedAdjective('臭い'), true);
	assert.equal(isExcludedAdjective('くさい'), true);
	assert.equal(isExcludedAdjective('悪い'), true);
	assert.equal(isExcludedAdjective('ワルい'), true);
	assert.equal(isExcludedAdjective('多い'), true);
	assert.equal(isExcludedAdjective('大きい'), true);
	assert.equal(isExcludedAdjective('高い'), true);
	assert.equal(isExcludedAdjective('新しい'), true);
	assert.equal(isExcludedAdjective('最悪な'), true);
	assert.equal(isExcludedAdjective('バカな'), true);
	assert.equal(isExcludedAdjective('普通な'), true);
	assert.equal(isExcludedAdjective('大丈夫な'), true);
	assert.equal(isExcludedAdjective('ムリな'), true);
	assert.equal(isExcludedAdjective('ダメな'), true);
	assert.equal(isExcludedAdjective('美味しい'), false);
	assert.equal(isExcludedAdjective('やさしい'), false, '「優しい」のひらがな表記は除外しない');
	assert.equal(isExcludedAdjective('ふかい'), false, '「深い」のひらがな表記は除外しない');
	assert.equal(isExcludedAdjective('シュールな'), false);
	assert.equal(isExcludedAdjective('奇妙な'), false);

	assert.equal(adjectiveBaseOf(adj('キモい'), none), null);
	assert.equal(adjectiveBaseOf(adj('うざい'), none), null);
	assert.equal(adjectiveBaseOf(adj('ダサかった', 'ダサい'), none), null);
	assert.equal(adjectiveBaseOf(adj('臭い'), none), null);
	assert.equal(adjectiveBaseOf(adj('悪い'), none), null);
	assert.equal(adjectiveBaseOf(adj('ワルい'), none), null);
	assert.equal(adjectiveBaseOf(adj('多かった', '多い'), none), null);
	assert.equal(adjectiveBaseOf(adj('高い'), none), null);
	assert.equal(adjectiveBaseOf(naAdj('最悪'), none), null);
	assert.equal(adjectiveBaseOf(naAdj('バカ'), none), null);
	assert.equal(adjectiveBaseOf(naAdj('普通'), none), null);
	assert.equal(adjectiveBaseOf(naAdj('大丈夫'), none), null);
	assert.equal(adjectiveBaseOf(naAdj('ムリ'), none), null);
	assert.equal(adjectiveBaseOf(naAdj('ダメ'), none), null);
});

const suffixAdj = (surface, base = surface, reading = 'ヨミ') => [surface, '接尾辞', '形容詞的', '*', '*', '形容詞', '基本形', base, ...(reading == null ? [] : [reading])];
const suffixNa = (surface, base = surface, reading = 'ヨミ') => [surface, '接尾辞', '形状詞的', '*', '*', '*', '*', base, ...(reading == null ? [] : [reading])];

test('2トークン結合(名詞 + 接尾辞「っぽい」「らしい」「的」)を修飾語として覚える', () => {
	assert.equal(compoundAdjectiveOf(common('猫'), suffixAdj('っぽい'), none), '猫っぽい', '漢字1文字の普通名詞+っぽい');
	assert.equal(compoundAdjectiveOf(common('猫'), suffixAdj('っぽかっ', 'っぽい'), none), '猫っぽい', '活用形も原形に揃える');
	assert.equal(compoundAdjectiveOf(common('ゲーム'), suffixAdj('っぽい'), none), 'ゲームっぽい');
	assert.equal(compoundAdjectiveOf(proper('昭和'), suffixAdj('らしい'), none), '昭和らしい');
	assert.equal(compoundAdjectiveOf(proper('初音ミク', '人名', '一般'), suffixAdj('っぽい'), none), '初音ミクっぽい');
	assert.equal(compoundAdjectiveOf(common('宇宙'), suffixNa('的'), none), '宇宙的な', '接尾辞「的」には「な」を付ける');
	assert.equal(compoundAdjectiveOf(proper('昭和'), suffixNa('的'), none), '昭和的な');

	// 除外ケース
	assert.equal(compoundAdjectiveOf(proper('田中', '人名', '姓'), suffixAdj('っぽい'), none), null, '人名の姓は除外');
	assert.equal(compoundAdjectiveOf(proper('X'), suffixAdj('っぽい'), none), null, '1文字の固有名詞は除外');
	assert.equal(compoundAdjectiveOf(common('ア'), suffixAdj('っぽい'), none), null, 'カタカナ1文字の普通名詞は除外');
	assert.equal(compoundAdjectiveOf(common('こと'), suffixAdj('っぽい'), none), null, 'ひらがなのみの普通名詞は除外');
	assert.equal(compoundAdjectiveOf(common('site'), suffixAdj('っぽい'), none), null, '英数字のみの普通名詞は除外');
	assert.equal(compoundAdjectiveOf(common('今日', '副詞可能'), suffixAdj('っぽい'), none), null, '副詞可能は除外');
	assert.equal(compoundAdjectiveOf(token('私', ['代名詞', '*', '*', '*']), suffixAdj('っぽい'), none), null, '代名詞は除外');
	assert.equal(compoundAdjectiveOf(common('猫'), suffixAdj('くさい'), none), null, '対象外の形容詞的接尾辞は除外');
	assert.equal(compoundAdjectiveOf(common('雨'), token('らしい', ['助動詞', '*', '*', '*']), none), null, '伝聞の助動詞「らしい」は除外');
	assert.equal(compoundAdjectiveOf(common('猫'), suffixNa('風'), none), null, '「的」以外の形状詞的接尾辞は除外');
	assert.equal(compoundAdjectiveOf(common('超長い普通名詞の例'), suffixAdj('っぽい'), none), null, '結合後11文字以上は除外');
	assert.equal(compoundAdjectiveOf(common('猫', '一般', null), suffixAdj('っぽい'), none), null, '名詞に読みが無い');
	assert.equal(compoundAdjectiveOf(common('猫'), suffixAdj('っぽい', 'っぽい', null), none), null, '接尾辞に読みが無い');

	// /forget による除外
	assert.equal(compoundAdjectiveOf(common('猫'), suffixAdj('っぽい'), new Set(['猫っぽい'])), null, '結合語で /forget 済み');
	assert.equal(compoundAdjectiveOf(common('猫'), suffixAdj('っぽい'), new Set(['猫'])), null, '名詞側で /forget 済み');
	assert.equal(compoundAdjectiveOf(common('宇宙'), suffixNa('的'), new Set(['宇宙的'])), null, '語幹(〜的)で /forget 済み');
	assert.equal(compoundAdjectiveOf(common('宇宙'), suffixNa('的'), new Set(['宇宙的な'])), null, '結合語(〜的な)で /forget 済み');
});

test('adjectivesOf は単一トークンと2トークン結合の形容詞をまとめて取り出し、否定の接頭辞の直後だけスキップする', () => {
	const prefix = s => token(s, ['接頭辞', '*', '*', '*']);
	const tokens = [
		common('猫'),
		suffixAdj('っぽかっ', 'っぽい'),
		prefix('非'),
		naNoun('科学的'),
		prefix('不'),
		common('自然'),
		suffixNa('的'),
		prefix('超'),
		adj('かわいい'),
		prefix('超'),
		common('犬'),
		suffixAdj('っぽい'),
		naNoun('シュール'),
		common('宇宙'),
		suffixNa('的'),
		adj('美味しかった', '美味しい'),
	];
	assert.deepEqual(adjectivesOf(tokens, none), ['猫っぽい', 'かわいい', '犬っぽい', 'シュールな', '宇宙的な', '美味しい']);
});
