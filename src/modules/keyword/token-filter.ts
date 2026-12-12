// トークンは MeCab(IPADIC)と同じ並び: [表層形, 品詞, 品詞細分類1, 品詞細分類2, 品詞細分類3, 活用型, 活用形, 原形, 読み]
import { katakanaToHiragana } from '@/utils/japanese.js';

export type KeywordKind = 'proper' | 'common';

/** 普通名詞として覚える語の、最小の文字数 */
const COMMON_NOUN_MIN_LENGTH = 3;

/** 形容詞として覚える語の、最小の文字数(ひらがなだけの語は3文字以上、漢字やカタカナを含む語は2文字以上) */
const ADJECTIVE_MIN_LENGTH = 2;
const ADJECTIVE_HIRA_MIN_LENGTH = 3;

const HIRAGANA_ONLY = /^[ぁ-ゟー]+$/;

/**
 * 普通名詞のうち、覚えてよいもの。
 * 一般的すぎる語(「天気」「ほんと」「site」など)で、固有名詞の語が埋もれないよう、次の条件で絞る。
 * - 細分類が「一般」(「今日」などの副詞可能、「発見」などのサ変可能、助数詞可能は除く)
 * - 3文字以上
 * - 読みがある
 * - 英数字だけ・ひらがなだけの語ではない
 *
 * 品詞の並びは MeCab(IPADIC)と同じ。Sudachi は「名詞,普通名詞,一般」、IPADIC は「名詞,一般」なので、どちらも受ける。
 */
export function isLearnableCommonNoun(token: string[]): boolean {
	const isCommonNoun = token[1] === '名詞' && (token[2] === '一般' || (token[2] === '普通名詞' && token[3] === '一般'));
	if (!isCommonNoun || token[8] == null) return false;

	const surface = token[0];
	return surface.length >= COMMON_NOUN_MIN_LENGTH
		&& !/^[\x21-\x7Eａ-ｚＡ-Ｚ０-９]+$/.test(surface)
		&& !HIRAGANA_ONLY.test(surface);
}

/**
 * 覚えない形容詞の一覧(人や物を貶す語。あだ名やおみくじに付かないようにする)。
 * 原形をひらがなにしてから比べる(「キモい」「きもい」をまとめて除く)。漢字表記がある語は漢字も入れる。
 */
export const EXCLUDED_ADJECTIVES: ReadonlySet<string> = new Set([
	'きもい', '気持ち悪い', 'きもちわるい', '悪い', 'わるい',
	'うざい', '鬱陶しい', 'うっとうしい',
	'ださい',
	'臭い', 'くさい',
	'汚い', 'きたない',
	'醜い', 'みにくい',
	'ずるい',
	'えろい', 'いやらしい',
	'しょぼい',
	'うるさい',
]);

/** 覚えない形容詞の一覧に当てはまるか(カタカナ表記はひらがなに直して比べる) */
export function isExcludedAdjective(word: string): boolean {
	return EXCLUDED_ADJECTIVES.has(word) || EXCLUDED_ADJECTIVES.has(katakanaToHiragana(word));
}

/**
 * イ形容詞のうち、裏で覚えて語彙生成の修飾語に使ってよいもの。原形(終止形)を返す。対象外なら null。
 * - 品詞が「形容詞」で、細分類1が「一般」(Sudachi)か「自立」(IPADIC)。「ない」「よい」などの非自立は除く
 * - 原形(token[7])があり、「い」で終わる
 * - 読みがある(辞書にない崩れた語を避ける)
 * - 漢字やカタカナを含む語は2文字以上(「尊い」「熱い」)、ひらがなだけの語は3文字以上(「かわいい」「やばい」)
 * - 覚えない形容詞の一覧(EXCLUDED_ADJECTIVES)や /forget で除外した語ではない
 */
export function adjectiveBaseOf(token: string[], ignored: ReadonlySet<string>): string | null {
	const isAdjective = token[1] === '形容詞' && (token[2] === '一般' || token[2] === '自立');
	if (!isAdjective || token[8] == null) return null;

	const base = token[7];
	if (!base || base === '*' || !base.endsWith('い')) return null;

	const minLength = HIRAGANA_ONLY.test(base) ? ADJECTIVE_HIRA_MIN_LENGTH : ADJECTIVE_MIN_LENGTH;
	if (base.length < minLength || ignored.has(base) || isExcludedAdjective(base)) return null;

	return base;
}

/**
 * 覚えてよい語か。
 * - 固有名詞。人名は、名字・名前(姓・名)だけを除く。キャラクター名など辞書にフルネームで載っている名前(一般)は覚える
 * - 普通名詞は、一般的すぎる語を除いた一部だけ(isLearnableCommonNoun)
 * - 読みがある
 * - /forget で覚えないようにした語ではない
 * @param ignored 覚えないようにした語句
 */
export function isLearnableToken(token: string[], ignored: ReadonlySet<string>): boolean {
	const isProperNoun = token[2] === '固有名詞' && (token[3] !== '人名' || token[4] === '一般');
	return (isProperNoun || isLearnableCommonNoun(token)) && token[8] != null && !ignored.has(token[0]);
}

/** 解析結果のトークンが、固有名詞か普通名詞か(isLearnableToken で選んだトークンだけを渡す) */
export function kindOf(token: string[]): KeywordKind {
	return token[2] === '固有名詞' ? 'proper' : 'common';
}

/** 「今日よく見かけた言葉」に数える語の、最小の文字数 */
const TREND_KEYWORD_MIN_LENGTH = 2;

/** 「今日よく見かけた言葉」に数える語。2文字以上の固有名詞だけにする(普通名詞や1文字の語は上位に混ざりやすいので数えない) */
export function trendKeywordsOf(tokens: string[][]): string[] {
	return tokens
		.filter(token => kindOf(token) === 'proper' && token[0].length >= TREND_KEYWORD_MIN_LENGTH)
		.map(token => token[0]);
}
