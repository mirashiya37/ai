// トークンは MeCab(IPADIC)と同じ並び: [表層形, 品詞, 品詞細分類1, 品詞細分類2, 品詞細分類3, 活用型, 活用形, 原形, 読み]
import { katakanaToHiragana } from '@/utils/japanese.js';
import { normalizeKeyword } from '@/utils/keyword-trend.js';
import { KEYWORD_MAX_LENGTH } from '@/utils/gen-item-with-keyword.js';

export type KeywordKind = 'proper' | 'common';

/** 普通名詞として覚える語の、最小の文字数 */
const COMMON_NOUN_MIN_LENGTH = 3;

/** 形容詞として覚える語の、最小の文字数(ひらがなだけの語は3文字以上、漢字やカタカナを含む語は2文字以上) */
const ADJECTIVE_MIN_LENGTH = 2;
const ADJECTIVE_HIRA_MIN_LENGTH = 3;

/** ナ形容詞(形状詞)の語幹として覚える語の、最小の文字数 */
const NA_ADJECTIVE_MIN_LENGTH = 2;

const HIRAGANA_ONLY = /^[ぁ-ゟー]+$/;
const ALNUM_ONLY = /^[\x21-\x7Eａ-ｚＡ-Ｚ０-９]+$/;
const SINGLE_KANJI = /^[\u4E00-\u9FFF]$/;

/** 直前に付くと後ろの語の意味が逆になる否定の接頭辞 */
const NEGATIVE_PREFIXES: ReadonlySet<string> = new Set(['非', '不', '無', '未', '反']);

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
		&& !ALNUM_ONLY.test(surface)
		&& !HIRAGANA_ONLY.test(surface);
}

/**
 * 覚えない形容詞・形状詞のうち、人や物を貶す語(あだ名やおみくじに付かないようにする)。
 * 原形をひらがなにしてから比べる(「キモい」「きもい」をまとめて除く)。漢字表記がある語は漢字も入れる。
 * 形状詞は語幹(「な」を除いた形)で入れる。
 */
const OFFENSIVE_ADJECTIVES: readonly string[] = [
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
	// ナ形容詞(形状詞の語幹)
	'最悪', 'さいあく', '最低', 'さいてい',
	'不潔', 'ふけつ', '下品', 'げひん',
	'無能', 'むのう', '馬鹿', 'ばか', 'あほ',
	'嫌い', 'きらい', '不快',
	'邪魔', 'じゃま', '無駄', 'むだ',
];

/**
 * 覚えない形容詞・形状詞のうち、汎用的すぎる基本語。
 * ありふれた語で面白い形容詞が埋もれないようにする。形状詞は語幹(「な」を除いた形)で入れる。
 */
const GENERIC_ADJECTIVES: readonly string[] = [
	// イ形容詞
	'多い', 'おおい', '少ない', 'すくない',
	'大きい', 'おおきい', '小さい', 'ちいさい',
	'高い', 'たかい', '低い', 'ひくい',
	'長い', 'ながい', '短い', 'みじかい',
	'近い', 'ちかい', '遠い', 'とおい',
	'早い', 'はやい', '遅い', 'おそい',
	'新しい', 'あたらしい', '古い', 'ふるい',
	'良い', 'よい',
	'難しい', 'むずかしい', '易しい',
	'広い', 'ひろい', '狭い', 'せまい',
	// ナ形容詞(形状詞の語幹)
	'大丈夫', '普通', '簡単', '便利',
	'必要', '不要', '可能', '不可能',
	'重要', '大変', '色々', '様々',
	'無理', 'むり', 'だめ', '十分', '適切',
	'正確', '明確', '当然', '自然',
	'一般', '基本', '安全', '無料', '有料',
	'有効', '無効', '正常', '適当', '微妙',
	'面倒', '苦手', '上手', '下手',
];

/** 覚えない形容詞・形状詞の一覧(貶す語と汎用的すぎる基本語) */
export const EXCLUDED_ADJECTIVES: ReadonlySet<string> = new Set([
	...OFFENSIVE_ADJECTIVES,
	...GENERIC_ADJECTIVES,
]);

/** 覚えない形容詞・形状詞の一覧に当てはまるか(カタカナ表記はひらがなに直し、末尾の「な」を外した語幹でも比べる) */
export function isExcludedAdjective(word: string): boolean {
	if (EXCLUDED_ADJECTIVES.has(word) || EXCLUDED_ADJECTIVES.has(katakanaToHiragana(word))) {
		return true;
	}
	if (word.endsWith('な') && word.length >= 2) {
		const stem = word.slice(0, -1);
		return EXCLUDED_ADJECTIVES.has(stem) || EXCLUDED_ADJECTIVES.has(katakanaToHiragana(stem));
	}
	return false;
}

/**
 * イ形容詞・ナ形容詞(形状詞)のうち、裏で覚えて語彙生成の修飾語に使ってよいもの。
 * 名詞の前にそのまま付けられる形(イ形容詞は原形、ナ形容詞は語幹+「な」)を返す。対象外なら null。
 * - イ形容詞: 品詞が「形容詞」で細分類1が「一般」(Sudachi)か「自立」(IPADIC)。原形が「い」で終わり、読みがある。
 *   漢字やカタカナを含む語は2文字以上(「尊い」「熱い」)、ひらがなだけの語は3文字以上(「かわいい」「やばい」)
 * - ナ形容詞: 品詞が「形状詞,一般」または「名詞,普通名詞,形状詞可能」(Sudachi)。語幹が2文字以上で読みがあり、
 *   ひらがなだけ・英数字だけ・末尾が「な」の語ではない(例: 「シュール」→「シュールな」、「奇妙」→「奇妙な」)
 * - 覚えない形容詞の一覧(EXCLUDED_ADJECTIVES)や /forget で除外した語ではない
 */
export function adjectiveBaseOf(token: string[], ignored: ReadonlySet<string>): string | null {
	if (token[8] == null) return null;

	const base = token[7];
	if (!base || base === '*') return null;

	const isIAdjective = token[1] === '形容詞' && (token[2] === '一般' || token[2] === '自立');
	if (isIAdjective) {
		if (!base.endsWith('い')) return null;

		const minLength = HIRAGANA_ONLY.test(base) ? ADJECTIVE_HIRA_MIN_LENGTH : ADJECTIVE_MIN_LENGTH;
		if (base.length < minLength || ignored.has(base) || isExcludedAdjective(base)) return null;

		return base;
	}

	const isNaAdjective = (token[1] === '形状詞' && token[2] === '一般')
		|| (token[1] === '名詞' && token[2] === '普通名詞' && token[3] === '形状詞可能');
	if (isNaAdjective) {
		if (base.length < NA_ADJECTIVE_MIN_LENGTH || base.endsWith('な')) return null;
		if (HIRAGANA_ONLY.test(base) || ALNUM_ONLY.test(base)) return null;

		const form = `${base}な`;
		if (ignored.has(form) || ignored.has(base) || isExcludedAdjective(form)) return null;

		return form;
	}

	return null;
}

/** 2トークン結合(名詞+接尾辞)の前半に使える名詞か */
function isCompoundAdjectiveNoun(token: string[]): boolean {
	if (token[8] == null) return false;
	const surface = token[0];
	if (!surface) return false;

	if (isLearnableProperNoun(token)) {
		return surface.length >= 2;
	}

	const isCommonNoun = token[1] === '名詞' && (token[2] === '一般' || (token[2] === '普通名詞' && token[3] === '一般'));
	if (!isCommonNoun) return false;
	if (HIRAGANA_ONLY.test(surface) || ALNUM_ONLY.test(surface)) return false;

	return surface.length >= 2 || SINGLE_KANJI.test(surface);
}

/**
 * 隣り合う2トークン(名詞 + 接尾辞)から修飾語を1つ作る。対象外なら null。
 * - 名詞 + 接尾辞(形容詞的: 「っぽい」「らしい」) → 例: 「猫っぽい」「昭和らしい」(活用形も原形に揃える)
 * - 名詞 + 接尾辞(形状詞的: 「的」) → 例: 「宇宙的な」「伝説的な」(末尾に「な」を付ける)
 * 結合後が KEYWORD_MAX_LENGTH 文字を超える語や、名詞・結合語・語幹が /forget 済みの語は除く。
 */
export function compoundAdjectiveOf(prev: string[], next: string[], ignored: ReadonlySet<string>): string | null {
	if (!isCompoundAdjectiveNoun(prev) || next[8] == null) return null;

	const nextBase = next[7];
	let suffix: string | null = null;
	if (next[1] === '接尾辞' && next[2] === '形容詞的' && (nextBase === 'っぽい' || nextBase === 'らしい')) {
		suffix = nextBase;
	} else if (next[1] === '接尾辞' && next[2] === '形状詞的' && nextBase === '的') {
		suffix = '的な';
	}
	if (suffix == null) return null;

	const noun = prev[0];
	const compound = noun + suffix;
	if (compound.length > KEYWORD_MAX_LENGTH) return null;

	if (ignored.has(compound) || ignored.has(noun) || isExcludedAdjective(compound)) return null;
	if (suffix === '的な' && ignored.has(compound.slice(0, -1))) return null;

	return compound;
}

/**
 * 形態素解析のトークン配列から、学習対象となる形容詞(単一トークンおよび名詞+接尾辞の2トークン結合)を取り出す。
 * 直前のトークンが否定の接頭辞(「非」「不」「無」「未」「反」)のときは、接頭辞を落として意味が逆になるのを防ぐためスキップする。
 */
export function adjectivesOf(tokens: string[][], ignored: ReadonlySet<string>): string[] {
	const results: string[] = [];
	for (let i = 0; i < tokens.length; i++) {
		if (i > 0 && tokens[i - 1][1] === '接頭辞' && NEGATIVE_PREFIXES.has(tokens[i - 1][0])) continue;
		const adj = adjectiveBaseOf(tokens[i], ignored);
		if (adj != null) results.push(adj);
		if (i + 1 < tokens.length) {
			const compound = compoundAdjectiveOf(tokens[i], tokens[i + 1], ignored);
			if (compound != null) results.push(compound);
		}
	}
	return results;
}

/**
 * 除外対象となる人名(姓・名)のトークンか。
 * キャラクター名など辞書にフルネームで載っている名前(細分類3が「一般」)は除外しない。
 */
export function isExcludedPersonNameToken(token: readonly string[]): boolean {
	return token[2] === '固有名詞' && token[3] === '人名' && token[4] !== '一般';
}

/**
 * 固有名詞のうち、覚えてよいもの(人名の姓・名を除き、読みがあるもの)。
 * キャラクター名など辞書にフルネームで載っている名前(一般)は対象にする。
 */
export function isLearnableProperNoun(token: string[]): boolean {
	return token[2] === '固有名詞' && !isExcludedPersonNameToken(token) && token[8] != null;
}

/**
 * 覚えてよい語か。
 * - 固有名詞(isLearnableProperNoun)
 * - 普通名詞は、一般的すぎる語を除いた一部だけ(isLearnableCommonNoun)
 * - /forget で覚えないようにした語ではない
 * @param ignored 覚えないようにした語句
 */
export function isLearnableToken(token: string[], ignored: ReadonlySet<string>): boolean {
	return (isLearnableProperNoun(token) || isLearnableCommonNoun(token)) && !ignored.has(token[0]);
}

/** 解析結果のトークンが、固有名詞か普通名詞か(isLearnableToken で選んだトークンだけを渡す) */
export function kindOf(token: string[]): KeywordKind {
	return token[2] === '固有名詞' ? 'proper' : 'common';
}

/** 「よく見かけた言葉」に数える語の文字数条件 */
const TREND_PROPER_MIN_LENGTH = 2;
const TREND_OOV_KATAKANA_MIN_LENGTH = 3;
const TREND_OOV_KATAKANA_MAX_LENGTH = 15;
const KATAKANA_OOV_PATTERN = /^[ァ-ヶー・]+$/;
const KATAKANA_CHAR_GLOBAL = /[ァ-ヶ]/g;
const SAME_CHAR_REPEAT = /^(.)\1+$/;
const EMPTY_IGNORED: ReadonlySet<string> = new Set();

/** 除外語リストを、集計キーと同じ正規化(NFKC・小文字)の Set に変換する */
export function normalizeIgnoredKeywords(words: Iterable<string>): Set<string> {
	const set = new Set<string>();
	for (const w of words) {
		const trimmed = w.trim();
		if (trimmed.length > 0) set.add(normalizeKeyword(trimmed));
	}
	return set;
}

/**
 * 辞書に未登録(OOV)の名詞のうち、トレンド集計に含めてよいカタカナ語か。
 * 新しい作品名・キャラ名・界隈ワードを拾うため、NFKC 正規化後に 3〜15 文字のカタカナ名詞
 * (カタカナ2文字以上、同一文字の連続を除く)を許可する。
 */
export function isTrendOovKatakanaNoun(token: string[]): boolean {
	if (token[8] != null) return false;
	const isNoun = token[1] === '名詞'
		&& (token[2] === '一般' || token[2] === '固有名詞' || (token[2] === '普通名詞' && token[3] === '一般'));
	if (!isNoun) return false;

	const normalized = token[0].normalize('NFKC');
	if (normalized.length < TREND_OOV_KATAKANA_MIN_LENGTH || normalized.length > TREND_OOV_KATAKANA_MAX_LENGTH) {
		return false;
	}
	if (!KATAKANA_OOV_PATTERN.test(normalized) || SAME_CHAR_REPEAT.test(normalized)) {
		return false;
	}
	return (normalized.match(KATAKANA_CHAR_GLOBAL)?.length ?? 0) >= 2;
}

/**
 * 「よく見かけた言葉」に数える語を取り出す(形態素解析のトークン配列をそのまま渡す)。
 * - 2文字以上の固有名詞(isLearnableProperNoun)
 * - 3文字以上の普通名詞・一般(isLearnableCommonNoun)
 * - 3〜15文字のカタカナ未登録名詞(isTrendOovKatakanaNoun)
 * - normalizedIgnored には normalizeIgnoredKeywords() 済みの Set を渡す
 */
export function trendKeywordsOf(tokens: string[][], normalizedIgnored: ReadonlySet<string> = EMPTY_IGNORED): string[] {
	const results: string[] = [];
	for (const token of tokens) {
		const surface = token[0];
		if (!surface) continue;

		const isProper = isLearnableProperNoun(token) && surface.length >= TREND_PROPER_MIN_LENGTH;
		if (!isProper && !isLearnableCommonNoun(token) && !isTrendOovKatakanaNoun(token)) continue;
		if (normalizedIgnored.size > 0 && normalizedIgnored.has(normalizeKeyword(surface))) continue;

		results.push(surface);
	}
	return results;
}
