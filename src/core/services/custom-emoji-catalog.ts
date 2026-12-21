import type { JstClock } from './jst-clock.js';
import type { LogFn } from '../types/common.js';

export interface RawMisskeyEmoji {
	name?: unknown;
	category?: unknown;
	aliases?: unknown;
	isSensitive?: unknown;
}

export interface CustomEmojiEntry {
	name: string;
	category: string | null;
	aliases: string[];
	normalizedAliases: string[];
	isSensitive: boolean;
}

export interface CustomEmojiCatalog {
	all: CustomEmojiEntry[];
	safe: CustomEmojiEntry[];
	byExact: Map<string, CustomEmojiEntry>;
	byLower: Map<string, CustomEmojiEntry>;
}

export interface EmojiCategoryFilter {
	categories?: readonly string[] | undefined;
	ignoredCategories?: readonly string[] | undefined;
}

const DEFAULT_REFRESH_MS = 30 * 60 * 1000;
const DEFAULT_RETRY_MS = 60 * 1000;

function katakanaToHiragana(str: string): string {
	return str.replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

export function normalizeForEmojiMatch(text: string): string {
	return katakanaToHiragana(text.normalize('NFKC').toLowerCase()).trim();
}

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
		if (!isSensitive) safe.push(entry);
		byExact.set(name, entry);
		const lower = name.toLowerCase();
		if (!byLower.has(lower)) byLower.set(lower, entry);
	}

	return { all, safe, byExact, byLower };
}

function normalizeCategoryList(list: readonly string[] | undefined): Set<string> | null {
	if (!Array.isArray(list) || list.length === 0) return null;
	const set = new Set<string>();
	for (const item of list) {
		if (typeof item !== 'string') continue;
		const trimmed = item.trim();
		if (trimmed.length > 0) set.add(trimmed);
	}
	return set.size > 0 ? set : null;
}

export function lookupCustomEmoji(catalog: CustomEmojiCatalog, name: string): CustomEmojiEntry | undefined {
	return catalog.byExact.get(name) ?? catalog.byLower.get(name.toLowerCase());
}

export function filterOutputEmojis(
	catalog: CustomEmojiCatalog,
	filter: EmojiCategoryFilter = {},
): CustomEmojiEntry[] {
	const allowSet = normalizeCategoryList(filter.categories);
	const ignoreSet = normalizeCategoryList(filter.ignoredCategories);

	return catalog.safe.filter((entry) => {
		if (ignoreSet && entry.category !== null && ignoreSet.has(entry.category)) {
			return false;
		}
		if (allowSet && (entry.category === null || !allowSet.has(entry.category))) {
			return false;
		}
		return true;
	});
}

export interface CustomEmojiCatalogServiceOptions {
	fetchEmojis: () => Promise<ReadonlyArray<RawMisskeyEmoji>>;
	clock: JstClock;
	refreshIntervalMs?: number | undefined;
	retryIntervalMs?: number | undefined;
	logger?: LogFn | undefined;
}

/**
 * サーバーのカスタム絵文字一覧を 30 分キャッシュ・失敗時 1 分リトライ・inflight 重複排除で提供する。
 */
export class CustomEmojiCatalogService {
	private readonly fetchEmojis: () => Promise<ReadonlyArray<RawMisskeyEmoji>>;
	private readonly clock: JstClock;
	private readonly refreshIntervalMs: number;
	private readonly retryIntervalMs: number;
	private readonly logger: LogFn;

	private catalog: CustomEmojiCatalog | null = null;
	private fetchedAt = 0;
	private failedAt = 0;
	private inflight: Promise<CustomEmojiCatalog | null> | null = null;

	constructor(options: CustomEmojiCatalogServiceOptions) {
		this.fetchEmojis = options.fetchEmojis;
		this.clock = options.clock;
		this.refreshIntervalMs = options.refreshIntervalMs ?? DEFAULT_REFRESH_MS;
		this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_MS;
		this.logger = options.logger ?? (() => {});
	}

	async getCatalog(forceRefresh = false): Promise<CustomEmojiCatalog | null> {
		const now = this.clock.nowMs();
		if (!forceRefresh) {
			if (this.catalog && now - this.fetchedAt < this.refreshIntervalMs) {
				return this.catalog;
			}
			if (this.failedAt > 0 && now - this.failedAt < this.retryIntervalMs) {
				return this.catalog;
			}
		}

		if (this.inflight) return this.inflight;

		this.inflight = (async () => {
			try {
				const raw = await this.fetchEmojis();
				this.catalog = buildCustomEmojiCatalog(raw);
				this.fetchedAt = this.clock.nowMs();
				this.failedAt = 0;
				return this.catalog;
			} catch (err) {
				this.failedAt = this.clock.nowMs();
				this.logger(`[emoji-catalog] Failed to fetch emojis: ${String(err)}`);
				return this.catalog;
			} finally {
				this.inflight = null;
			}
		})();

		return this.inflight;
	}
}
