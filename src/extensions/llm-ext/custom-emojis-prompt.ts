import * as mfm from 'mfm-js';
import {
	filterOutputEmojis,
	lookupCustomEmoji,
	normalizeForEmojiMatch,
	type CustomEmojiCatalog,
	type CustomEmojiEntry,
	type EmojiCategoryFilter,
	type MorphTokenizeOptions,
} from '../../core/index.js';

export interface TokenizeLike {
	tokenize(texts: readonly string[], options?: MorphTokenizeOptions): Promise<string[][][]>;
}

const MAX_ALIASES_IN_PROMPT = 4;
const MAX_ALIASES_IN_INPUT_HINT = 5;
const SKIP_POS = new Set(['助詞', '助動詞', '補助記号', '空白', '記号']);
const FALLBACK_TERM_RE = /[\u30a1-\u30f6ー]{2,}|[\u3041-\u3096ー]{2,}|[a-z0-9_]{3,}/gi;
const URL_RE = /https?:\/\/\S+/g;
const EMOJI_CODE_RE = /:[a-zA-Z0-9_+-]+(?:@[a-zA-Z0-9.-]+)?:/g;

/**
 * テキストから MorphService(Sudachi)で内容語の読み(ひらがな)と基本形を抽出する。
 * 解析失敗時や結果が空の場合はテキスト中のかな・英数字語句へフォールバックする。
 */
export async function extractQueryTerms(
	text: string,
	morph?: TokenizeLike | undefined,
	log?: ((msg: string) => void) | undefined,
): Promise<string[]> {
	const cleaned = text.replace(URL_RE, ' ').replace(EMOJI_CODE_RE, ' ').trim();
	if (cleaned.length === 0) return [];

	const terms = new Set<string>();
	const addTerm = (raw: string | undefined) => {
		if (!raw) return;
		const norm = normalizeForEmojiMatch(raw);
		if (norm.length >= 2) {
			terms.add(norm);
		}
	};

	if (morph) {
		try {
			const [tokens = []] = await morph.tokenize([cleaned], { priority: 'interactive' });
			for (const token of tokens) {
				const surface = token[0];
				const pos = token[1];
				const dictForm = token[7];
				const reading = token[8];
				if (pos && SKIP_POS.has(pos)) continue;
				addTerm(reading);
				addTerm(dictForm);
				addTerm(surface);
			}
		} catch (err) {
			log?.(`Custom emoji Sudachi fallback: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	if (terms.size === 0) {
		for (const match of cleaned.matchAll(FALLBACK_TERM_RE)) {
			addTerm(match[0]);
		}
	}

	return [...terms];
}

/**
 * 候補プールから、検索語句に関連する絵文字を優先抽出し、残りをランダム補完して返す。
 */
export function pickCustomEmojisForPrompt(
	pool: readonly CustomEmojiEntry[],
	queryTerms: readonly string[],
	opts?: {
		readonly maxTotal?: number | undefined;
		readonly maxMatched?: number | undefined;
		readonly random?: (() => number) | undefined;
	},
): CustomEmojiEntry[] {
	const maxTotal = opts?.maxTotal ?? 50;
	const maxMatched = Math.min(opts?.maxMatched ?? 30, maxTotal);
	const random = opts?.random ?? Math.random;

	if (pool.length === 0 || maxTotal <= 0) return [];
	if (pool.length <= maxTotal) return [...pool];

	const normalizedTerms = [...new Set(queryTerms.map(normalizeForEmojiMatch).filter((t) => t.length >= 2))];

	const scored: Array<{ entry: CustomEmojiEntry; score: number; tie: number }> = [];
	const unmatched: CustomEmojiEntry[] = [];

	for (const entry of pool) {
		let score = 0;
		if (normalizedTerms.length > 0) {
			const lowerName = entry.name.toLowerCase();
			for (const term of normalizedTerms) {
				let bestForTerm = 0;
				for (const alias of entry.normalizedAliases) {
					if (alias === term) {
						bestForTerm = Math.max(bestForTerm, 10);
					} else if (alias.length >= 2 && (alias.includes(term) || term.includes(alias))) {
						bestForTerm = Math.max(bestForTerm, 3);
					}
				}
				if (bestForTerm === 0 && /^[a-z0-9_]{3,}$/.test(term) && lowerName.includes(term)) {
					bestForTerm = 4;
				}
				score += bestForTerm;
			}
		}

		if (score > 0) {
			scored.push({ entry, score, tie: random() });
		} else {
			unmatched.push(entry);
		}
	}

	scored.sort((a, b) => b.score - a.score || a.tie - b.tie);

	const picked: CustomEmojiEntry[] = [];
	const pickedNames = new Set<string>();

	const matchedLimit = Math.min(maxMatched, scored.length);
	for (let i = 0; i < matchedLimit; i++) {
		const entry = scored[i]!.entry;
		picked.push(entry);
		pickedNames.add(entry.name);
	}

	const rest: CustomEmojiEntry[] = [...unmatched];
	for (let i = matchedLimit; i < scored.length; i++) {
		rest.push(scored[i]!.entry);
	}

	const remainingSlots = maxTotal - picked.length;
	for (let i = 0; i < remainingSlots && rest.length > 0; i++) {
		const idx = Math.floor(random() * rest.length);
		const [chosen] = rest.splice(idx, 1);
		if (chosen && !pickedNames.has(chosen.name)) {
			picked.push(chosen);
			pickedNames.add(chosen.name);
		}
	}

	return picked;
}

/**
 * Gemini の systemInstruction に渡すカスタム絵文字一覧と使用ルールを整形する。
 */
export function formatCustomEmojiPromptSection(
	emojis: readonly CustomEmojiEntry[],
	opts?: { readonly maxPerReply?: number | undefined },
): string {
	if (emojis.length === 0) return '';
	const maxPerReply = opts?.maxPerReply ?? 2;
	const items = emojis.map((e) => {
		if (e.aliases.length === 0) return `:${e.name}:`;
		return `:${e.name}:(${e.aliases.slice(0, MAX_ALIASES_IN_PROMPT).join(',')})`;
	});

	return (
		`このサーバーのカスタム絵文字候補(一部): ${items.join(' ')}\n` +
		`文脈や感情に合うものがあれば、1回の文章につき最大${maxPerReply}個まで :絵文字名: の形式で自然に使ってよいです(無理に使わなくて構いません)。` +
		'必ず上の候補にある :絵文字名: だけを使い、存在しない絵文字名を創作しないでください。'
	);
}

/**
 * テキストから MFM のカスタム絵文字コード(`:name:`)を抜き出す。
 * URL・インラインコード・`<plain>`・時刻・リモート絵文字(`:name@host:`)は対象外。
 */
export function extractCustomEmojiCodes(text: string): string[] {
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
 * ユーザー投稿に含まれるカスタム絵文字の意味(エイリアス)を補足文として組み立てる。
 */
export function buildInputCustomEmojiHints(
	texts: readonly (string | null | undefined)[],
	catalog: CustomEmojiCatalog,
): string {
	const descriptions: string[] = [];
	const seen = new Set<string>();

	for (const text of texts) {
		if (typeof text !== 'string' || text.length === 0) continue;
		for (const rawName of extractCustomEmojiCodes(text)) {
			const entry = lookupCustomEmoji(catalog, rawName);
			if (!entry || seen.has(entry.name) || entry.aliases.length === 0) continue;
			seen.add(entry.name);
			descriptions.push(`:${entry.name}: = ${entry.aliases.slice(0, MAX_ALIASES_IN_INPUT_HINT).join('、')}`);
		}
	}

	if (descriptions.length === 0) return '';
	return `相手の投稿に含まれるカスタム絵文字の意味: ${descriptions.join(' / ')}`;
}

/**
 * 出力カテゴリフィルタを適用した CustomEmojiCatalog を構築する。
 */
export function filterCatalogForOutput(
	catalog: CustomEmojiCatalog,
	filter?: EmojiCategoryFilter,
): CustomEmojiCatalog {
	const safe = filterOutputEmojis(catalog, filter);
	const byExact = new Map<string, CustomEmojiEntry>();
	const byLower = new Map<string, CustomEmojiEntry>();
	for (const entry of safe) {
		byExact.set(entry.name, entry);
		const lower = entry.name.toLowerCase();
		if (!byLower.has(lower)) byLower.set(lower, entry);
	}
	return { all: safe, safe, byExact, byLower };
}

/**
 * Gemini の出力テキストから、カタログに存在しない(またはセンシティブな)カスタム絵文字コードだけを除去する。
 * 大文字小文字違いは正規名へ揃え、URL・コードブロック・時刻などは壊さない。
 */
export function stripUnknownCustomEmojis(text: string, catalog: CustomEmojiCatalog): string {
	if (text.length === 0 || !text.includes(':')) return text;

	let nodes: mfm.MfmNode[];
	try {
		nodes = mfm.parse(text);
	} catch {
		return text;
	}

	let changed = false;
	const transform = (list: mfm.MfmNode[]): mfm.MfmNode[] => {
		const out: mfm.MfmNode[] = [];
		for (const node of list) {
			if (node.type === 'emojiCode') {
				const entry = lookupCustomEmoji(catalog, node.props.name);
				if (!entry || entry.isSensitive) {
					changed = true;
					continue;
				}
				if (entry.name !== node.props.name) {
					changed = true;
					out.push({ ...node, props: { ...node.props, name: entry.name } });
				} else {
					out.push(node);
				}
			} else if ('children' in node && Array.isArray(node.children)) {
				const nextChildren = transform(node.children);
				out.push({ ...node, children: nextChildren } as mfm.MfmNode);
			} else {
				out.push(node);
			}
		}
		return out;
	};

	const transformed = transform(nodes);
	if (!changed) return text;
	return mfm.toString(transformed);
}
