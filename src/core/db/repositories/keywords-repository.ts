import type { AiDatabase } from '../database.js';

export type KeywordKind = 'proper' | 'common' | 'trend' | 'taught';

export interface LearnedKeywordRecord {
	id: number;
	keyword: string;
	normalizedKey: string;
	kind: KeywordKind | null;
	learnedAt: number;
	refreshedAt: number | null;
}

export interface LearnedAdjectiveRecord {
	id: number;
	keyword: string;
	stem: string | null;
	kind: string | null;
	learnedAt: number;
}

export interface IgnoredKeywordRecord {
	rawWord: string;
	normalizedKey: string;
	createdAt: number;
}

interface KeywordRow {
	id: number;
	keyword: string;
	normalized_key: string;
	kind: string | null;
	learned_at: number;
	refreshed_at: number | null;
}

interface AdjectiveRow {
	id: number;
	keyword: string;
	stem: string | null;
	kind: string | null;
	learned_at: number;
}

interface IgnoredRow {
	raw_word: string;
	normalized_key: string;
	created_at: number;
}

export function normalizeKeyword(word: string): string {
	return word.normalize('NFKC').toLowerCase();
}

function rowToKeyword(row: KeywordRow): LearnedKeywordRecord {
	return {
		id: row.id,
		keyword: row.keyword,
		normalizedKey: row.normalized_key,
		kind: row.kind as KeywordKind | null,
		learnedAt: row.learned_at,
		refreshedAt: row.refreshed_at,
	};
}

function rowToAdjective(row: AdjectiveRow): LearnedAdjectiveRecord {
	return {
		id: row.id,
		keyword: row.keyword,
		stem: row.stem,
		kind: row.kind,
		learnedAt: row.learned_at,
	};
}

export class KeywordsRepository {
	private readonly db: AiDatabase;

	constructor(db: AiDatabase) {
		this.db = db;
	}

	insertKeyword(input: {
		keyword: string;
		kind?: KeywordKind | null | undefined;
		learnedAt: number;
		refreshedAt?: number | null | undefined;
	}): boolean {
		const res = this.db.raw
			.prepare(
				`INSERT OR IGNORE INTO learned_keywords (keyword, normalized_key, kind, learned_at, refreshed_at)
				 VALUES (?, ?, ?, ?, ?)`,
			)
			.run(
				input.keyword,
				normalizeKeyword(input.keyword),
				input.kind ?? null,
				input.learnedAt,
				input.refreshedAt ?? null,
			);
		return Number(res.changes) > 0;
	}

	refreshKeywordByNormalized(word: string, refreshedAt: number): boolean {
		const res = this.db.raw
			.prepare('UPDATE learned_keywords SET refreshed_at = ? WHERE normalized_key = ?')
			.run(refreshedAt, normalizeKeyword(word));
		return Number(res.changes) > 0;
	}

	findKeywordsByNormalized(word: string): LearnedKeywordRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM learned_keywords WHERE normalized_key = ? ORDER BY id')
			.all(normalizeKeyword(word)) as unknown as KeywordRow[];
		return rows.map(rowToKeyword);
	}

	/** おみくじ同日再現性のため、指定時刻(当日 JST 0時)より前に覚えた語句を ID 順で取得する */
	listKeywordsLearnedBefore(beforeMs: number): LearnedKeywordRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM learned_keywords WHERE learned_at < ? ORDER BY id')
			.all(beforeMs) as unknown as KeywordRow[];
		return rows.map(rowToKeyword);
	}

	/** 指定時刻以降(>= afterMs)に覚えた語句を ID 順で取得する(「最近覚えた言葉」アンケート用) */
	listKeywordsLearnedAfter(afterMs: number): LearnedKeywordRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM learned_keywords WHERE learned_at >= ? ORDER BY id')
			.all(afterMs) as unknown as KeywordRow[];
		return rows.map(rowToKeyword);
	}

	/**
	 * 30日忘却用: refreshed_at(未設定なら learned_at) が cutoffMs より古い語句を削除して削除語一覧を返す。
	 */
	deleteKeywordsOlderThan(cutoffMs: number): LearnedKeywordRecord[] {
		const rows = this.db.raw
			.prepare('DELETE FROM learned_keywords WHERE COALESCE(refreshed_at, learned_at) < ? RETURNING *')
			.all(cutoffMs) as unknown as KeywordRow[];
		return rows.sort((a, b) => a.id - b.id).map(rowToKeyword);
	}

	/**
	 * 30日忘却用: learned_at が cutoffMs より古い形容詞を削除して削除一覧を返す。
	 */
	deleteAdjectivesOlderThan(cutoffMs: number): LearnedAdjectiveRecord[] {
		const rows = this.db.raw
			.prepare('DELETE FROM learned_adjectives WHERE learned_at < ? RETURNING *')
			.all(cutoffMs) as unknown as AdjectiveRow[];
		return rows.sort((a, b) => a.id - b.id).map(rowToAdjective);
	}

	listAllKeywords(): LearnedKeywordRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM learned_keywords ORDER BY id')
			.all() as unknown as KeywordRow[];
		return rows.map(rowToKeyword);
	}

	deleteKeywordByExact(keyword: string): boolean {
		const res = this.db.raw
			.prepare('DELETE FROM learned_keywords WHERE keyword = ?')
			.run(keyword);
		return Number(res.changes) > 0;
	}

	deleteAdjectiveByExact(keyword: string): boolean {
		const res = this.db.raw
			.prepare('DELETE FROM learned_adjectives WHERE keyword = ?')
			.run(keyword);
		return Number(res.changes) > 0;
	}

	insertAdjective(input: {
		keyword: string;
		stem?: string | null | undefined;
		kind?: string | null | undefined;
		learnedAt: number;
	}): boolean {
		const res = this.db.raw
			.prepare(
				`INSERT OR IGNORE INTO learned_adjectives (keyword, stem, kind, learned_at)
				 VALUES (?, ?, ?, ?)`,
			)
			.run(input.keyword, input.stem ?? null, input.kind ?? null, input.learnedAt);
		return Number(res.changes) > 0;
	}

	listAllAdjectives(): LearnedAdjectiveRecord[] {
		const rows = this.db.raw
			.prepare('SELECT * FROM learned_adjectives ORDER BY id')
			.all() as unknown as AdjectiveRow[];
		return rows.map(rowToAdjective);
	}

	addIgnored(rawWord: string, nowMs: number = Date.now()): boolean {
		const res = this.db.raw
			.prepare(
				`INSERT OR IGNORE INTO ignored_keywords (raw_word, normalized_key, created_at)
				 VALUES (?, ?, ?)`,
			)
			.run(rawWord, normalizeKeyword(rawWord), nowMs);
		return Number(res.changes) > 0;
	}

	removeIgnored(rawWord: string): boolean {
		const res = this.db.raw
			.prepare('DELETE FROM ignored_keywords WHERE raw_word = ?')
			.run(rawWord);
		return Number(res.changes) > 0;
	}

	isIgnored(word: string): boolean {
		const row = this.db.raw
			.prepare('SELECT 1 AS found FROM ignored_keywords WHERE normalized_key = ? LIMIT 1')
			.get(normalizeKeyword(word)) as { found: number } | undefined;
		return row !== undefined;
	}

	listAllIgnored(): IgnoredKeywordRecord[] {
		const rows = this.db.raw
			.prepare('SELECT raw_word, normalized_key, created_at FROM ignored_keywords ORDER BY created_at, raw_word')
			.all() as unknown as IgnoredRow[];
		return rows.map((row) => ({
			rawWord: row.raw_word,
			normalizedKey: row.normalized_key,
			createdAt: row.created_at,
		}));
	}
}
