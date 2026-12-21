import * as mfm from 'mfm-js';

/**
 * 解析で語として扱わない MFM 関数。
 * unixtime は数字だけ(中の文字は語ではない)。
 */
const DROPPED_FUNCTIONS = new Set(['unixtime']);

/**
 * 閉じていない MFM はパーサーが全体をただの文字として返すため、
 * 関数の開き($[name / $[name.arg=...)と装飾タグだけを取り除く。
 */
const UNPARSED_MFM = /\$\[[\w]+(?:\.[\w.=,\-]*)?\s?|<\/?(?:small|center|plain|i|b|s)>/g;

/** URL は後ろに空白なしで日本語が続くこともあるため、URL に使える ASCII 文字だけを取り除く */
const URL_PATTERN = /https?:\/\/[\w\-.~:/?#\[\]@!$&'()*+,;=%]+/g;

/** カスタム絵文字の記法(:meow_sushi: や :name@host:)。直前が英数字のもの(時刻の 12:30:45 等)は残す */
const EMOJI_CODE_PATTERN = /(?<![A-Za-z0-9]):[\w+\-]+(?:@[\w.\-]+)?:/g;

/**
 * 利用者が書いた文字列を、藍の投稿に入れてもメンション・MFM・リンク・ハッシュタグにならないようにする。
 * 現行 src/utils/neutralize-mfm.ts と完全同一の正規表現ベース全角変換ロジックを維持する。
 */
export function neutralizeMfm(text: string): string {
	return text
		.replace(/\p{Cc}/gu, ' ')
		.replace(/[@$<>`*~#:\\[\]()]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
}

/**
 * タグ付きテンプレートリテラルで、補間されたユーザー由来文字列へ自動的に neutralizeMfm() を適用する。
 */
export function mfmText(
	strings: TemplateStringsArray,
	...values: ReadonlyArray<string | number | boolean | null | undefined>
): string {
	let out = '';
	for (let i = 0; i < strings.length; i++) {
		out += strings[i] ?? '';
		if (i < values.length) {
			const val = values[i];
			if (val !== null && val !== undefined) {
				out += neutralizeMfm(String(val));
			}
		}
	}
	return out;
}

/**
 * 本文から語として学習してよい文字だけを取り出す(現行 src/modules/keyword/strip-mfm.ts と完全互換)。
 */
export function stripMfm(text: string): string {
	let result: string;
	try {
		result = textOf(mfm.parse(text), false);
	} catch {
		result = text.replace(UNPARSED_MFM, ' ');
	}

	return result.replace(URL_PATTERN, ' ').replace(EMOJI_CODE_PATTERN, ' ');
}

function textOf(nodes: readonly mfm.MfmNode[], raw: boolean): string {
	return nodes.map((node) => nodeText(node, raw)).join('');
}

function nodeText(node: mfm.MfmNode, raw: boolean): string {
	switch (node.type) {
		case 'text':
			return raw ? node.props.text : node.props.text.replace(UNPARSED_MFM, ' ');

		case 'plain':
			return textOf(node.children, true);

		case 'hashtag':
			return ` ${node.props.hashtag} `;

		case 'search':
			return ` ${node.props.query} `;

		case 'link':
			return ` ${textOf(node.children, raw)} `;

		case 'fn':
			if (DROPPED_FUNCTIONS.has(node.props.name)) return ' ';
			if (node.props.name === 'ruby') {
				return textOf(node.children, raw).trim().split(/\s+/)[0] ?? '';
			}
			return textOf(node.children, raw);

		case 'bold':
		case 'small':
		case 'italic':
		case 'strike':
		case 'center':
			return textOf(node.children, raw);

		case 'quote':
		case 'blockCode':
		case 'inlineCode':
		case 'mathBlock':
		case 'mathInline':
		case 'mention':
		case 'url':
		case 'emojiCode':
		case 'unicodeEmoji':
		default:
			return ' ';
	}
}

export interface MfmService {
	neutralize(text: string): string;
	strip(text: string): string;
	format: typeof mfmText;
}

export function createMfmService(): MfmService {
	return {
		neutralize: neutralizeMfm,
		strip: stripMfm,
		format: mfmText,
	};
}
