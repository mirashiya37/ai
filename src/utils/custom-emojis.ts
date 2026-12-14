import * as mfm from 'mfm-js';
import { sudachi } from '@/modules/keyword/sudachi.js';
import { katakanaToHiragana } from '@/utils/japanese.js';

export type RawMisskeyEmoji = {
	name?: unknown;
	category?: unknown;
	aliases?: unknown;
	isSensitive?: unknown;
};

export type CustomEmojiEntry = {
	name: string;
	category: string | null;
	aliases: string[];
	/** 検索用に正規化(NFKC・小文字・ひらがな化)したエイリアス一覧 */
	normalizedAliases: string[];
	isSensitive: boolean;
};

export type CustomEmojiCatalog = {
	/** 有効な name を持つすべての絵文字 */
	all: CustomEmojiEntry[];
	/** 非センシティブな絵文字(出力候補のベース) */
	safe: CustomEmojiEntry[];
	/** name の完全一致で引くマップ */
	byExact: Map<string, CustomEmojiEntry>;
	/** name の小文字で引くマップ */
	byLower: Map<string, CustomEmojiEntry>;
};

export type EmojiCategoryFilter = {
	categories?: string[];
	ignoredCategories?: string[];
};

export type TokenAnalyzer = (texts: string[]) => Promise<string[][][]>;

type EmojiApiClient = {
	api: (endpoint: string, param?: any) => Promise<any>;
	log?: (msg: string) => void;
};

type CacheEntry = {
	catalog: CustomEmojiCatalog | null;
	fetchedAt: number;
	failedAt: number;
	inflight: Promise<CustomEmojiCatalog | null> | null;
};

const REFRESH_INTERVAL_MS = 1000 * 60 * 30;
const RETRY_INTERVAL_MS = 1000 * 60;
const MAX_ALIASES_IN_PROMPT = 4;
const MAX_ALIASES_IN_INPUT_HINT = 5;
const SKIP_POS = new Set(['助詞', '助動詞', '補助記号', '空白', '記号']);
const FALLBACK_TERM_RE = /[\u30a1-\u30f6ー]{2,}|[\u3041-\u3096ー]{2,}|[a-z0-9_]{3,}/gi;
const URL_RE = /https?:\/\/\S+/g;
const EMOJI_CODE_RE = /:[a-zA-Z0-9_+-]+(?:@[a-zA-Z0-9.-]+)?:/g;

const cacheByClient = new WeakMap<object, CacheEntry>();

/**
 * 照合用に文字列を正規化する(NFKC・小文字・カタカナ→ひらがな)。
 */
export function normalizeForEmojiMatch(text: string): string {
	return katakanaToHiragana(text.normalize('NFKC').toLowerCase()).trim();
}

/**
 * Misskey の `emojis` API のレスポンス配列から、検索・出力用のカタログを構築する。
 */
export function buildCustomEmojiCatalog(rawEmojis: ReadonlyArray<RawMisskeyEmoji>): CustomEmojiCatalog {
	const all: CustomEmojiEntry[] = [];
	const safe: CustomEmojiEntry[] = [];
	const byExact = new Map<string, CustomEmojiEntry>();
	const byLower = new Map<string, CustomEmojiEntry>();

	for (const raw of rawEmojis) {
		if (typeof raw?.name !== 'string' || raw.name.length === 0) continue;
		const name = raw.name;
		if (byExact.has(name)) continue;

		const rawCategory = typeof raw.category === 'string' ? raw.category.trim() : '';
		const category = rawCategory.length > 0 ? rawCategory : null;

		const aliases: string[] = [];
		const aliasSeen = new Set<string>();
		const normalizedAliases: string[] = [];
		const normalizedSeen = new Set<string>();

		if (Array.isArray(raw.aliases)) {
			for (const a of raw.aliases) {
				if (typeof a !== 'string') continue;
				const trimmed = a.trim();
				if (trimmed.length === 0) continue;
				if (!aliasSeen.has(trimmed)) {
					aliasSeen.add(trimmed);
					aliases.push(trimmed);
				}
				const norm = normalizeForEmojiMatch(trimmed);
				if (norm.length > 0 && !normalizedSeen.has(norm)) {
					normalizedSeen.add(norm);
					normalizedAliases.push(norm);
				}
			}
		}

		const isSensitive = raw.isSensitive === true;
		const entry: CustomEmojiEntry = {
			name,
			category,
			aliases,
			normalizedAliases,
			isSensitive,
		};

		all.push(entry);
		if (!isSensitive) {
			safe.push(entry);
		}
		byExact.set(name, entry);
		const lower = name.toLowerCase();
		if (!byLower.has(lower)) {
			byLower.set(lower, entry);
		}
	}

	return { all, safe, byExact, byLower };
}

/**
 * カタログから絵文字名(大文字小文字を無視)でエントリを引く。完全一致を優先する。
 */
export function lookupCustomEmoji(catalog: CustomEmojiCatalog, name: string): CustomEmojiEntry | undefined {
	return catalog.byExact.get(name) ?? catalog.byLower.get(name.toLowerCase());
}

/**
 * 出力候補に使えるカスタム絵文字をカテゴリ条件で絞り込む。
 * `isSensitive: true` の絵文字は常に除外される。
 */
export function filterOutputEmojis(
	catalog: CustomEmojiCatalog,
	filter?: EmojiCategoryFilter,
): CustomEmojiEntry[] {
	const allowList = normalizeCategoryList(filter?.categories);
	const ignoreList = normalizeCategoryList(filter?.ignoredCategories);

	return catalog.safe.filter(entry => {
		if (allowList.size > 0) {
			if (entry.category == null || !allowList.has(entry.category)) {
				return false;
			}
		}
		if (ignoreList.size > 0) {
			if (entry.category != null && ignoreList.has(entry.category)) {
				return false;
			}
		}
		return true;
	});
}

function normalizeCategoryList(list?: string[]): Set<string> {
	const set = new Set<string>();
	if (!Array.isArray(list)) return set;
	for (const item of list) {
		if (typeof item !== 'string') continue;
		const trimmed = item.trim();
		if (trimmed.length > 0) set.add(trimmed);
	}
	return set;
}

/**
 * Misskey の `emojis` API からカスタム絵文字カタログを取得し、クライアント単位でキャッシュする。
 * 30 分ごとに再取得し、失敗時は 1 分後に再試行する。
 */
export async function getCustomEmojiCatalog(
	client: EmojiApiClient,
	opts?: { force?: boolean; now?: number },
): Promise<CustomEmojiCatalog | null> {
	const now = opts?.now ?? Date.now();
	let entry = cacheByClient.get(client);
	if (!entry) {
		entry = { catalog: null, fetchedAt: 0, failedAt: 0, inflight: null };
		cacheByClient.set(client, entry);
	}

	if (!opts?.force) {
		if (entry.catalog != null && now - entry.fetchedAt < REFRESH_INTERVAL_MS) {
			return entry.catalog;
		}
		if (entry.failedAt > 0 && now - entry.failedAt < RETRY_INTERVAL_MS) {
			return entry.catalog;
		}
	}

	if (entry.inflight) {
		return entry.inflight;
	}

	const target = entry;
	target.inflight = (async () => {
		try {
			const res = await client.api('emojis') as { emojis?: RawMisskeyEmoji[] } | null;
			if (!Array.isArray(res?.emojis)) {
				client.log?.('Failed to fetch custom emojis: unexpected response');
				target.failedAt = now;
				return target.catalog;
			}
			const catalog = buildCustomEmojiCatalog(res.emojis);
			target.catalog = catalog;
			target.fetchedAt = now;
			target.failedAt = 0;
			return catalog;
		} catch (err) {
			client.log?.(`Failed to fetch custom emojis: ${err instanceof Error ? err.message : String(err)}`);
			target.failedAt = now;
			return target.catalog;
		} finally {
			target.inflight = null;
		}
	})();

	return target.inflight;
}

/**
 * テキストから Sudachi で内容語の読み(ひらがな)と基本形を抽出する。
 * Sudachi が利用できない・失敗した場合は、テキスト中のひらがな/カタカナ/英数字語句をフォールバック抽出する。
 */
export async function extractQueryTerms(
	text: string,
	opts?: {
		sudachi?: string;
		analyzeTokens?: TokenAnalyzer;
		log?: (msg: string) => void;
	},
): Promise<string[]> {
	const cleaned = text
		.replace(URL_RE, ' ')
		.replace(EMOJI_CODE_RE, ' ')
		.trim();
	if (cleaned.length === 0) return [];

	const terms = new Set<string>();
	const addTerm = (raw: string | undefined) => {
		if (!raw) return;
		const norm = normalizeForEmojiMatch(raw);
		if (norm.length >= 2) {
			terms.add(norm);
		}
	};

	const analyzer: TokenAnalyzer = opts?.analyzeTokens
		?? (texts => sudachi(texts, opts?.sudachi || 'sudachipy', 'full'));

	try {
		const [tokens = []] = await analyzer([cleaned]);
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
		opts?.log?.(`Custom emoji Sudachi fallback: ${err instanceof Error ? err.message : String(err)}`);
	}

	// Sudachi が使えない環境や OOV の補完として、テキスト中のかな・英数字語句も拾う
	if (terms.size === 0) {
		for (const match of cleaned.matchAll(FALLBACK_TERM_RE)) {
			addTerm(match[0]);
		}
	}

	return [...terms];
}

/**
 * 候補プールから、検索語句(ひらがな読み等)に関連する絵文字を優先抽出し、残りをランダム補完して返す。
 */
export function pickCustomEmojisForPrompt(
	pool: ReadonlyArray<CustomEmojiEntry>,
	queryTerms: ReadonlyArray<string>,
	opts?: {
		maxTotal?: number;
		maxMatched?: number;
		random?: () => number;
	},
): CustomEmojiEntry[] {
	const maxTotal = opts?.maxTotal ?? 50;
	const maxMatched = Math.min(opts?.maxMatched ?? 30, maxTotal);
	const random = opts?.random ?? Math.random;

	if (pool.length === 0 || maxTotal <= 0) return [];
	if (pool.length <= maxTotal) return [...pool];

	const normalizedTerms = [...new Set(
		queryTerms
			.map(normalizeForEmojiMatch)
			.filter(t => t.length >= 2),
	)];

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

	scored.sort((a, b) => (b.score - a.score) || (a.tie - b.tie));

	const picked: CustomEmojiEntry[] = [];
	const pickedNames = new Set<string>();

	const matchedLimit = Math.min(maxMatched, scored.length);
	for (let i = 0; i < matchedLimit; i++) {
		const entry = scored[i].entry;
		picked.push(entry);
		pickedNames.add(entry.name);
	}

	const rest: CustomEmojiEntry[] = [...unmatched];
	for (let i = matchedLimit; i < scored.length; i++) {
		rest.push(scored[i].entry);
	}

	const remainingSlots = maxTotal - picked.length;
	for (let i = 0; i < remainingSlots && rest.length > 0; i++) {
		const idx = Math.floor(random() * rest.length);
		const [chosen] = rest.splice(idx, 1);
		if (!pickedNames.has(chosen.name)) {
			picked.push(chosen);
			pickedNames.add(chosen.name);
		}
	}

	return picked;
}

/**
 * Gemini の systemInstruction に渡す、カスタム絵文字一覧と使用ルールを整形する。
 */
export function formatCustomEmojiPromptSection(
	emojis: ReadonlyArray<CustomEmojiEntry>,
	opts?: { maxPerReply?: number },
): string {
	if (emojis.length === 0) return '';
	const maxPerReply = opts?.maxPerReply ?? 2;
	const items = emojis.map(e => {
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
 * テキストから MFM のカスタム絵文字コード(`:name:`)をすべて抜き出す。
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
 * ユーザーの投稿(および引用など)に含まれるカスタム絵文字の意味(エイリアス)を補足文として組み立てる。
 * 該当する絵文字が無い、またはエイリアスが無い場合は空文字を返す。
 */
export function buildInputCustomEmojiHints(
	texts: ReadonlyArray<string | null | undefined>,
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
