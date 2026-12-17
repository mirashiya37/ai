import { stripMfm } from '@/modules/keyword/strip-mfm.js';
import { isExcludedPersonNameToken } from '@/modules/keyword/token-filter.js';
import { KEYWORD_MAX_LENGTH } from '@/utils/gen-item-with-keyword.js';
import { normalizeKeyword } from '@/utils/keyword-trend.js';

/** 質問として受け付ける語句の最大文字数 */
export const KNOW_WORD_MAX_LENGTH = KEYWORD_MAX_LENGTH;

/** 会話から新たに覚える語句の最小文字数 */
export const KNOW_LEARN_MIN_LENGTH = 2;

const KNOW_PATTERN = /^(?:「([^「」]+)」|『([^『』]+)』|([^\s「」『』]+?))(?:って|を)(?:知って|しって)(?:る|ます|います|るか|ますか|いますか|るかな|ますかな)?[？?！!。．\s]*$/;

/** 質問対象から除外する指示語・代名詞・疑問語 */
const EXCLUDED_QUERY_WORDS: ReadonlySet<string> = new Set([
	'これ', 'それ', 'あれ', 'どれ',
	'ここ', 'そこ', 'あそこ', 'どこ',
	'なに', '何', 'だれ', '誰', 'いつ', 'どう', 'なぜ', 'なんで',
	'私', 'わたし', 'あたし', '僕', 'ぼく', '俺', 'おれ', '自分',
	'あなた', 'あんた', 'きみ', '君', 'おまえ', 'みんな', '皆',
	'こと', 'もの', 'の', 'か',
]);

/** 「私のこと」「何の日か」のような文の断片を除外する語尾 */
const EXCLUDED_QUERY_SUFFIX = /(?:のこと|こと|のか|かな)$/;

/** 覚える語句に含めてはいけない記号・制御文字・空白 */
const FORBIDDEN_LEARN_CHARS = /[\s\p{Cc}@$<>`*~#:\\[\]()]/u;

/** 語句に1文字以上含まれるべき文字(ひらがな・カタカナ・漢字・英字) */
const HAS_WORD_CHAR = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}A-Za-z]/u;

/** 同一文字の連続のみ */
const SAME_CHAR_REPEAT = /^(.)\1+$/u;

/**
 * メンション本文(extractedText)が「〇〇って知ってる？」形式の質問であれば、対象の語句を返す。
 * 対象外(複数行、長すぎる、メンション・URL・MFM を含む、指示語など)の場合は null。
 */
export function extractKnowWord(extractedText: string): string | null {
	if (typeof extractedText !== 'string') return null;
	if (/[\r\n]/.test(extractedText)) return null;

	const trimmed = extractedText.trim();
	if (trimmed.length === 0) return null;

	const match = trimmed.match(KNOW_PATTERN);
	if (match == null) return null;

	const rawWord = (match[1] ?? match[2] ?? match[3] ?? '').trim();
	if (rawWord.length === 0) return null;

	// 空白やメンション(@)・URL・MFM を含む語句は対象外(返信連鎖の @other 等を弾く)
	if (/[\s@]/.test(rawWord)) return null;
	const stripped = stripMfm(rawWord).trim();
	if (stripped.length === 0 || stripped !== rawWord) return null;

	const length = Array.from(rawWord).length;
	if (length < 1 || length > KNOW_WORD_MAX_LENGTH) return null;

	const normalized = normalizeKeyword(rawWord);
	if (EXCLUDED_QUERY_WORDS.has(rawWord) || EXCLUDED_QUERY_WORDS.has(normalized)) return null;
	if (EXCLUDED_QUERY_SUFFIX.test(rawWord)) return null;

	return rawWord;
}

/**
 * 学習済み語句(名詞・形容詞)の中に、対象の語句が含まれるか判定する。
 * NFKC・英字小文字化で照合し、ナ形容詞は末尾の「な」を外した語幹でも一致とみなす。
 */
export function hasLearnedWord(
	word: string,
	learnedKeywords: readonly string[],
	learnedAdjectives: readonly string[] = [],
): boolean {
	const target = normalizeKeyword(word);
	if (target.length === 0) return false;

	for (const k of learnedKeywords) {
		if (normalizeKeyword(k) === target) return true;
	}
	for (const adj of learnedAdjectives) {
		if (normalizeKeyword(adj) === target) return true;
		if (adj.endsWith('な') && adj.length >= 2 && normalizeKeyword(adj.slice(0, -1)) === target) {
			return true;
		}
	}
	return false;
}

/**
 * 会話から5%の確率で新しく覚えてよい語句か検証し、保存用の NFKC 正規化済み表記を返す。
 * 条件を満たさない場合は null を返す。
 */
export function validateLearnableWord(word: string, ignored: ReadonlySet<string>): string | null {
	const normalized = word.normalize('NFKC').trim();
	const length = Array.from(normalized).length;
	if (length < KNOW_LEARN_MIN_LENGTH || length > KEYWORD_MAX_LENGTH) return null;
	if (FORBIDDEN_LEARN_CHARS.test(normalized)) return null;
	if (!HAS_WORD_CHAR.test(normalized)) return null;
	if (SAME_CHAR_REPEAT.test(normalized)) return null;

	const key = normalizeKeyword(normalized);
	if (ignored.has(key)) return null;

	return normalized;
}

/**
 * Sudachi の解析結果トークン配列に、人名(姓・名)のトークンが含まれるか判定する。
 * キャラクター名など辞書にフルネームで載っている「人名,一般」は除外対象にしない(isLearnableProperNoun と同じ基準)。
 */
export function containsPersonNameToken(tokens: readonly string[][]): boolean {
	return tokens.some(isExcludedPersonNameToken);
}

/**
 * Sudachi の解析結果トークン配列に、名詞トークンが1つ以上含まれるか判定する。
 */
export function containsNounToken(tokens: readonly string[][]): boolean {
	return tokens.some(token => token[1] === '名詞');
}
