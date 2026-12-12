import * as mfm from 'mfm-js';

export type EmojiIndex = {
	exact: Set<string>;
	lower: Map<string, string>;
};

export type CustomEmojiMatch =
	| { kind: 'none' }
	| { kind: 'multiple' }
	| { kind: 'single'; reaction: string };

/**
 * Misskey の `emojis` API が返す配列から、絵文字名の検索用インデックスを作る。
 * 完全一致を優先しつつ、大文字小文字を無視した照合にも使えるようにする。
 */
export function buildEmojiIndex(emojis: ReadonlyArray<{ name?: unknown }>): EmojiIndex {
	const exact = new Set<string>();
	const lower = new Map<string, string>();

	for (const emoji of emojis) {
		if (typeof emoji?.name !== 'string' || emoji.name.length === 0) continue;
		exact.add(emoji.name);
		const key = emoji.name.toLowerCase();
		// 大文字・小文字違いが複数あり完全一致しない場合は、先に登録されていた名前を使う
		if (!lower.has(key)) {
			lower.set(key, emoji.name);
		}
	}

	return { exact, lower };
}

/**
 * テキストから MFM のカスタム絵文字コード(`:name:`)をすべて抜き出す。
 * URL・インラインコード・`<plain>`・時刻の `12:34:56`・リモート絵文字(`:name@host:`)は対象外になる。
 */
export function extractCustomEmojiNames(text: string): string[] {
	let nodes: mfm.MfmNode[];
	try {
		nodes = mfm.parse(text);
	} catch {
		return [];
	}

	const names: string[] = [];
	const walk = (list: mfm.MfmNode[]) => {
		for (const node of list) {
			if (node.type === 'emojiCode') {
				names.push(node.props.name);
			} else if ('children' in node && Array.isArray(node.children)) {
				walk(node.children);
			}
		}
	};
	walk(nodes);
	return names;
}

/**
 * 本文に含まれるカスタム絵文字のうち、サーバに存在するショートコード(大文字小文字を無視)だけを抽出し、
 * リアクション対象を決定する。
 * - 存在する絵文字が 0 件(または一覧未取得): `none`(後続の通常絵文字・語句判定へ進む)
 * - 存在する絵文字が 2 種類以上: `multiple`(リアクションをキャンセル)
 * - 存在する絵文字が 1 種類のみ: `single`(サーバ登録名の `:name:` を返す)
 */
export function pickCustomEmojiReaction(text: string, index: EmojiIndex | null): CustomEmojiMatch {
	if (index == null) return { kind: 'none' };

	const names = extractCustomEmojiNames(text);
	if (names.length === 0) return { kind: 'none' };

	const matched: string[] = [];
	for (const name of names) {
		if (index.exact.has(name)) {
			matched.push(name);
		} else {
			const canonical = index.lower.get(name.toLowerCase());
			if (canonical !== undefined) {
				matched.push(canonical);
			}
		}
	}

	if (matched.length === 0) return { kind: 'none' };
	if (!matched.every(val => val === matched[0])) return { kind: 'multiple' };

	return { kind: 'single', reaction: `:${matched[0]}:` };
}
