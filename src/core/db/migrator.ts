import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { AiDatabase } from './database.js';
import {
	createRepositories,
	normalizeKeyword,
	type KeywordKind,
	type TrendPeriod,
} from './repositories/index.js';

export type LegacyVariantEntry = string | Record<string, number>;

export interface LegacyTrendPeriodData {
	counts: Record<string, number>;
	variants: Record<string, LegacyVariantEntry>;
}

export interface LegacyTrendDoc {
	counts: Record<string, number>;
	variants: Record<string, LegacyVariantEntry>;
	weekly: LegacyTrendPeriodData;
	monthly: LegacyTrendPeriodData;
	seenNoteIds: string[];
	lastNoteId?: string | null;
}

export interface MigrationSkipEntry {
	collection: string;
	reason: string;
}

export interface MigrationReport {
	counts: Record<string, number>;
	mergedDuplicates: Record<string, number>;
	skipped: MigrationSkipEntry[];
	warnings: string[];
	trendSource: 'trend.json' | '_keyword_trend' | 'none';
}

export interface MigrateFromLegacyOptions {
	memoryJsonPath?: string | undefined;
	memoryJsonText?: string | undefined;
	trendJsonPath?: string | undefined;
	trendJsonText?: string | undefined;
	force?: boolean | undefined;
	nowMs?: number | undefined;
}

export class LegacyMigrationAlreadyRanError extends Error {
	constructor(migratedAt: number) {
		super(`Legacy migration already ran at ${new Date(migratedAt).toISOString()}. Pass force: true to re-run.`);
		this.name = 'LegacyMigrationAlreadyRanError';
	}
}

interface LokiCollectionLike {
	name: string;
	data?: unknown[];
}

interface LokiSerializedLike {
	collections?: LokiCollectionLike[];
}

function stripLokiMeta(doc: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(doc)) {
		if (k === '$loki' || k === 'meta') continue;
		out[k] = v;
	}
	return out;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
	return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function getCollectionDocs(lokiJson: LokiSerializedLike, name: string): Record<string, unknown>[] {
	const col = lokiJson.collections?.find((c) => c.name === name);
	if (!col || !Array.isArray(col.data)) return [];
	return col.data.filter(isPlainRecord);
}

function loadRawJsonText(
	filePath: string | undefined,
	inlineText: string | undefined,
	label: string,
): string | undefined {
	if (inlineText !== undefined) return inlineText;
	if (filePath !== undefined) {
		if (!fs.existsSync(filePath)) {
			throw new Error(`Legacy migration source file not found (${label}): ${filePath}`);
		}
		return fs.readFileSync(filePath, 'utf-8');
	}
	return undefined;
}

function normalizeTrendPeriodData(
	countsRaw: unknown,
	variantsRaw: unknown,
	period: TrendPeriod,
	report: MigrationReport,
): Array<{ normalizedKey: string; count: number; surfaceCounts: Record<string, number> }> {
	const counts = isPlainRecord(countsRaw) ? countsRaw : {};
	const variants = isPlainRecord(variantsRaw) ? variantsRaw : {};
	const mergedByNorm = new Map<
		string,
		{ normalizedKey: string; count: number; surfaceCounts: Record<string, number> }
	>();

	for (const [rawKey, rawCount] of Object.entries(counts)) {
		if (typeof rawCount !== 'number' || !Number.isFinite(rawCount) || rawCount <= 0) {
			report.skipped.push({ collection: `trend.${period}`, reason: `non-positive count for key=${rawKey}` });
			continue;
		}
		const normalizedKey = normalizeKeyword(rawKey);
		const variant = Object.prototype.hasOwnProperty.call(variants, rawKey) ? variants[rawKey] : undefined;

		let bucket = mergedByNorm.get(normalizedKey);
		if (!bucket) {
			bucket = {
				normalizedKey,
				count: 0,
				surfaceCounts: Object.create(null) as Record<string, number>,
			};
			mergedByNorm.set(normalizedKey, bucket);
		}
		bucket.count += rawCount;

		if (typeof variant === 'string' && variant.length > 0) {
			bucket.surfaceCounts[variant] = (bucket.surfaceCounts[variant] ?? 0) + rawCount;
		} else if (isPlainRecord(variant)) {
			let hasValid = false;
			for (const [surface, c] of Object.entries(variant)) {
				if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
					bucket.surfaceCounts[surface] = (bucket.surfaceCounts[surface] ?? 0) + c;
					hasValid = true;
				}
			}
			if (!hasValid) {
				bucket.surfaceCounts[rawKey] = (bucket.surfaceCounts[rawKey] ?? 0) + rawCount;
				report.warnings.push(`trend.${period}: empty variants map for "${rawKey}", filled with rawKey`);
			}
		} else {
			bucket.surfaceCounts[rawKey] = (bucket.surfaceCounts[rawKey] ?? 0) + rawCount;
			report.warnings.push(`trend.${period}: missing variants for "${rawKey}", filled with rawKey`);
		}
	}
	return Array.from(mergedByNorm.values());
}

/**
 * 現行 LokiJS の memory.json(全13コレクション)および data/trend.json を
 * 1 トランザクションで SQLite へロスレス移行する。
 */
export function migrateFromLegacy(
	db: AiDatabase,
	options: MigrateFromLegacyOptions = {},
): MigrationReport {
	const repos = createRepositories(db);
	const nowMs = options.nowMs ?? Date.now();

	const alreadyMigratedAt = repos.kv.get<number>('system', 'legacy_migrated_at');
	if (alreadyMigratedAt !== undefined && !options.force) {
		throw new LegacyMigrationAlreadyRanError(alreadyMigratedAt);
	}

	const memoryText = loadRawJsonText(options.memoryJsonPath, options.memoryJsonText, 'memory.json');
	const trendText = loadRawJsonText(options.trendJsonPath, options.trendJsonText, 'trend.json');

	if (memoryText === undefined && trendText === undefined) {
		throw new Error('Legacy migration requires at least memory.json or trend.json input');
	}

	let lokiJson: LokiSerializedLike = {};
	if (memoryText !== undefined) {
		try {
			lokiJson = JSON.parse(memoryText) as LokiSerializedLike;
		} catch (err) {
			throw new Error(`Failed to parse legacy memory.json: ${(err as Error).message}`);
		}
	}

	let trendJsonDoc: Record<string, unknown> | undefined;
	if (trendText !== undefined) {
		try {
			trendJsonDoc = JSON.parse(trendText) as Record<string, unknown>;
		} catch (err) {
			throw new Error(`Failed to parse legacy trend.json: ${(err as Error).message}`);
		}
	}

	const report: MigrationReport = {
		counts: {},
		mergedDuplicates: {},
		skipped: [],
		warnings: [],
		trendSource: 'none',
	};

	const incCount = (name: string) => {
		report.counts[name] = (report.counts[name] ?? 0) + 1;
	};
	const incDup = (name: string) => {
		report.mergedDuplicates[name] = (report.mergedDuplicates[name] ?? 0) + 1;
	};

	db.transaction(() => {
		// force 再実行時は、渡された入力に対応するテーブルのみをクリアして再構築する
		if (options.force) {
			if (memoryText !== undefined) {
				const memoryTables = [
					'friends',
					'learned_keywords',
					'learned_adjectives',
					'ignored_keywords',
					'reminders',
					'timers',
					'contexts',
					'game_sessions',
					'aichat_histories',
				];
				for (const table of memoryTables) {
					db.raw.exec(`DELETE FROM ${table}`);
				}
				db.raw.exec("DELETE FROM kv_state WHERE namespace IN ('meta', 'moduleData', 'lastEmoji')");
			}
			const hasTrendInput =
				trendJsonDoc !== undefined ||
				(memoryText !== undefined && getCollectionDocs(lokiJson, '_keyword_trend').length > 0);
			if (hasTrendInput) {
				db.raw.exec('DELETE FROM trend_buckets');
				db.raw.exec("DELETE FROM kv_state WHERE namespace = 'trend'");
			}
		}

		// 1. meta
		const metaDocs = getCollectionDocs(lokiJson, 'meta');
		if (metaDocs[0]) {
			repos.kv.set('meta', 'root', stripLokiMeta(metaDocs[0]), nowMs);
			incCount('meta');
		}

		// 2. moduleData (+ keyword.data.ignored -> ignored_keywords。重複時は現行 findOne と同じく先頭優先)
		const seenModules = new Set<string>();
		for (const doc of getCollectionDocs(lokiJson, 'moduleData')) {
			const modName = typeof doc.module === 'string' ? doc.module : '';
			if (!modName) {
				report.skipped.push({ collection: 'moduleData', reason: 'missing module name' });
				continue;
			}
			if (seenModules.has(modName)) {
				incDup('moduleData');
				continue;
			}
			seenModules.add(modName);
			const clean = stripLokiMeta(doc);
			if (modName === 'keyword' && isPlainRecord(clean.data) && Array.isArray(clean.data.ignored)) {
				for (const item of clean.data.ignored) {
					if (typeof item === 'string' && item.length > 0) {
						if (repos.keywords.addIgnored(item, nowMs)) {
							incCount('ignored_keywords');
						}
					}
				}
			}
			repos.kv.set('moduleData', modName, clean, nowMs);
			incCount('moduleData');
		}

		// 3. lastEmoji (コレクション先頭1件を移行)
		const lastEmojiDocs = getCollectionDocs(lokiJson, 'lastEmoji');
		if (lastEmojiDocs[0]) {
			repos.kv.set('lastEmoji', 'root', stripLokiMeta(lastEmojiDocs[0]), nowMs);
			incCount('lastEmoji');
		}

		// 4. friends (重複時は現行 findOne と同じく先頭優先)
		const seenFriendIds = new Set<string>();
		const FRIEND_KNOWN_KEYS = new Set([
			'userId',
			'name',
			'love',
			'reversiStrength',
			'married',
			'perModulesData',
			'user',
		]);
		for (const doc of getCollectionDocs(lokiJson, 'friends')) {
			if (typeof doc.userId !== 'string' || doc.userId === '') {
				report.skipped.push({ collection: 'friends', reason: 'missing userId' });
				continue;
			}
			if (seenFriendIds.has(doc.userId)) {
				incDup('friends');
				continue;
			}
			seenFriendIds.add(doc.userId);

			const clean = stripLokiMeta(doc);
			const extra: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(clean)) {
				if (!FRIEND_KNOWN_KEYS.has(k)) {
					extra[k] = v;
				}
			}

			const rawPerModulesData = isPlainRecord(clean.perModulesData) ? { ...clean.perModulesData } : {};
			if ('guessingGame' in rawPerModulesData) {
				if (!('guessing-game' in rawPerModulesData)) {
					rawPerModulesData['guessing-game'] = rawPerModulesData.guessingGame;
				}
				delete rawPerModulesData.guessingGame;
			}
			repos.friends.upsert({
				userId: doc.userId,
				name: typeof clean.name === 'string' ? clean.name : null,
				love: typeof clean.love === 'number' && Number.isFinite(clean.love) ? clean.love : 0,
				reversiStrength:
					typeof clean.reversiStrength === 'number' && Number.isFinite(clean.reversiStrength)
						? clean.reversiStrength
						: null,
				married: Boolean(clean.married),
				perModulesData: rawPerModulesData,
				userCache: isPlainRecord(clean.user) ? clean.user : {},
				extra,
				updatedAt: nowMs,
			});
			incCount('friends');
		}

		// 5. reminds
		const REMIND_KNOWN_KEYS = new Set([
			'id',
			'userId',
			'isChat',
			'thing',
			'quoteId',
			'notifyAt',
			'times',
			'createdAt',
		]);
		for (const doc of getCollectionDocs(lokiJson, 'reminds')) {
			if (typeof doc.id !== 'string' || !doc.id || typeof doc.userId !== 'string' || !doc.userId) {
				report.skipped.push({ collection: 'reminds', reason: 'missing id or userId' });
				continue;
			}
			const clean = stripLokiMeta(doc);
			const extra: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(clean)) {
				if (!REMIND_KNOWN_KEYS.has(k)) {
					extra[k] = v;
				}
			}
			const isChat = Boolean(clean.isChat);
			const notifyAt =
				typeof clean.notifyAt === 'number' && Number.isFinite(clean.notifyAt) ? clean.notifyAt : null;
			// v1 では notifyAt が数値であること自体が「日時指定(1回通知)」を意味するため、v2 の scheduled フラグを補完する
			if (notifyAt !== null && extra.scheduled === undefined) {
				extra.scheduled = true;
			}
			repos.reminders.upsert({
				id: doc.id,
				userId: doc.userId,
				noteId: isChat ? null : doc.id,
				isChat,
				thing: typeof clean.thing === 'string' ? clean.thing : null,
				quoteId: typeof clean.quoteId === 'string' ? clean.quoteId : null,
				notifyAt,
				times: typeof clean.times === 'number' && Number.isFinite(clean.times) ? clean.times : 0,
				createdAt: typeof clean.createdAt === 'number' && Number.isFinite(clean.createdAt) ? clean.createdAt : nowMs,
				extra,
			});
			incCount('reminders');
		}

		// 6. timers
		for (const doc of getCollectionDocs(lokiJson, 'timers')) {
			if (typeof doc.id !== 'string' || !doc.id || typeof doc.module !== 'string' || !doc.module) {
				report.skipped.push({ collection: 'timers', reason: 'missing id or module' });
				continue;
			}
			const insertedAt = typeof doc.insertedAt === 'number' && Number.isFinite(doc.insertedAt) ? doc.insertedAt : nowMs;
			const delay = typeof doc.delay === 'number' && Number.isFinite(doc.delay) ? doc.delay : 0;
			repos.timers.upsert({
				id: doc.id,
				module: doc.module === 'guessingGame' ? 'guessing-game' : doc.module,
				fireAt: insertedAt + delay,
				payload: doc.data ?? null,
				createdAt: insertedAt,
			});
			incCount('timers');
		}

		// 7. contexts (挿入順を保持するため createdAt に連番オフセットを付与)
		const contextDocs = getCollectionDocs(lokiJson, 'contexts');
		for (let idx = 0; idx < contextDocs.length; idx++) {
			const doc = contextDocs[idx]!;
			if (typeof doc.module !== 'string' || !doc.module) {
				report.skipped.push({ collection: 'contexts', reason: 'missing module' });
				continue;
			}
			const id =
				typeof doc.id === 'string' && doc.id
					? doc.id
					: typeof doc.$loki === 'number'
						? `ctx-loki-${doc.$loki}`
						: `ctx-${randomUUID()}`;
			repos.contexts.upsert({
				id,
				isChat: Boolean(doc.isChat),
				noteId: typeof doc.noteId === 'string' ? doc.noteId : null,
				userId: typeof doc.userId === 'string' ? doc.userId : null,
				module: doc.module === 'guessingGame' ? 'guessing-game' : doc.module,
				key: typeof doc.key === 'string' ? doc.key : null,
				data: doc.data,
				expiresAt: null,
				createdAt: nowMs + idx,
			});
			incCount('contexts');
		}

		// 8. guessingGame
		for (const doc of getCollectionDocs(lokiJson, 'guessingGame')) {
			const id =
				typeof doc.id === 'string' && doc.id
					? doc.id
					: typeof doc.$loki === 'number'
						? `guessing-loki-${doc.$loki}`
						: `guessing-${randomUUID()}`;
			const clean = stripLokiMeta(doc);
			repos.gameSessions.upsert({
				id,
				gameType: 'guessing',
				status: clean.isEnded ? 'ended' : 'active',
				data: clean,
				createdAt: typeof clean.startedAt === 'number' ? clean.startedAt : nowMs,
				updatedAt: nowMs,
			});
			incCount('guessingGame');
		}

		// 9. kazutori
		for (const doc of getCollectionDocs(lokiJson, 'kazutori')) {
			const id =
				typeof doc.postId === 'string' && doc.postId
					? `kazutori-${doc.postId}`
					: typeof doc.$loki === 'number'
						? `kazutori-loki-${doc.$loki}`
						: `kazutori-${randomUUID()}`;
			const clean = stripLokiMeta(doc);
			repos.gameSessions.upsert({
				id,
				gameType: 'kazutori',
				status: clean.isEnded ? 'ended' : 'active',
				data: clean,
				createdAt: typeof clean.startedAt === 'number' ? clean.startedAt : nowMs,
				updatedAt: nowMs,
			});
			incCount('kazutori');
		}

		// 10. aichatHist
		const aichatByPostId = new Map<string, Record<string, unknown>>();
		for (const doc of getCollectionDocs(lokiJson, 'aichatHist')) {
			if (typeof doc.postId !== 'string' || !doc.postId) {
				report.skipped.push({ collection: 'aichatHist', reason: 'missing postId' });
				continue;
			}
			const existing = aichatByPostId.get(doc.postId);
			if (existing) {
				incDup('aichat_histories');
				const existingAt = typeof existing.createdAt === 'number' ? existing.createdAt : 0;
				const currentAt = typeof doc.createdAt === 'number' ? doc.createdAt : 0;
				if (currentAt >= existingAt) {
					aichatByPostId.set(doc.postId, doc);
				}
			} else {
				aichatByPostId.set(doc.postId, doc);
			}
		}
		for (const doc of aichatByPostId.values()) {
			const history = Array.isArray(doc.history)
				? doc.history.filter(
						(h): h is { role: string; content: string } =>
							isPlainRecord(h) && typeof h.role === 'string' && typeof h.content === 'string',
					)
				: [];
			repos.aichat.upsert({
				postId: doc.postId as string,
				userId: null,
				type: typeof doc.type === 'string' ? doc.type : 'gemini',
				fromMention: Boolean(doc.fromMention),
				api: typeof doc.api === 'string' ? doc.api : null,
				grounding: typeof doc.grounding === 'boolean' ? doc.grounding : null,
				history,
				createdAt: typeof doc.createdAt === 'number' && Number.isFinite(doc.createdAt) ? doc.createdAt : nowMs,
			});
			incCount('aichat_histories');
		}

		// 11. _keyword_learnedKeywords (重複は最古 learnedAt・最新 refreshedAt でマージ)
		const kwMap = new Map<
			string,
			{ keyword: string; kind: KeywordKind | null; learnedAt: number; refreshedAt: number | null }
		>();
		for (const doc of getCollectionDocs(lokiJson, '_keyword_learnedKeywords')) {
			const kw = typeof doc.keyword === 'string' ? doc.keyword : '';
			if (!kw) {
				report.skipped.push({ collection: '_keyword_learnedKeywords', reason: 'empty keyword' });
				continue;
			}
			const learnedAt = typeof doc.learnedAt === 'number' && Number.isFinite(doc.learnedAt) ? doc.learnedAt : 0;
			const refreshedAt =
				typeof doc.refreshedAt === 'number' && Number.isFinite(doc.refreshedAt) ? doc.refreshedAt : null;
			const kind =
				doc.kind === 'proper' || doc.kind === 'common' || doc.kind === 'trend' || doc.kind === 'taught'
					? doc.kind
					: null;

			const existing = kwMap.get(kw);
			if (existing) {
				incDup('learned_keywords');
				existing.learnedAt = Math.min(existing.learnedAt, learnedAt);
				if (refreshedAt !== null) {
					existing.refreshedAt =
						existing.refreshedAt === null ? refreshedAt : Math.max(existing.refreshedAt, refreshedAt);
				}
				if (existing.kind === null && kind !== null) {
					existing.kind = kind;
				}
			} else {
				kwMap.set(kw, { keyword: kw, kind, learnedAt, refreshedAt });
			}
		}
		for (const entry of kwMap.values()) {
			repos.keywords.insertKeyword(entry);
			incCount('learned_keywords');
		}

		// 12. _keyword_learnedAdjectives (現行 { keyword, learnedAt } 互換)
		const adjMap = new Map<
			string,
			{ keyword: string; stem: string | null; kind: string | null; learnedAt: number }
		>();
		for (const doc of getCollectionDocs(lokiJson, '_keyword_learnedAdjectives')) {
			const kw = typeof doc.keyword === 'string' ? doc.keyword : '';
			if (!kw) {
				report.skipped.push({ collection: '_keyword_learnedAdjectives', reason: 'empty keyword' });
				continue;
			}
			const learnedAt = typeof doc.learnedAt === 'number' && Number.isFinite(doc.learnedAt) ? doc.learnedAt : 0;
			const stem = typeof doc.stem === 'string' ? doc.stem : null;
			const kind = typeof doc.kind === 'string' ? doc.kind : null;

			const existing = adjMap.get(kw);
			if (existing) {
				incDup('learned_adjectives');
				existing.learnedAt = Math.min(existing.learnedAt, learnedAt);
			} else {
				adjMap.set(kw, { keyword: kw, stem, kind, learnedAt });
			}
		}
		for (const entry of adjMap.values()) {
			repos.keywords.insertAdjective(entry);
			incCount('learned_adjectives');
		}

		// 13. trend.json (存在すれば trend.json のみ使用。無ければ旧 _keyword_trend 先頭1件)
		const legacyTrendDocs = getCollectionDocs(lokiJson, '_keyword_trend');
		let sourceTrend: Record<string, unknown> | undefined;
		if (trendJsonDoc !== undefined) {
			sourceTrend = trendJsonDoc;
			report.trendSource = 'trend.json';
		} else if (legacyTrendDocs[0]) {
			sourceTrend = stripLokiMeta(legacyTrendDocs[0]);
			report.trendSource = '_keyword_trend';
		}

		if (sourceTrend) {
			const dailyItems = normalizeTrendPeriodData(sourceTrend.counts, sourceTrend.variants, 'daily', report);
			for (const item of dailyItems) {
				repos.trend.upsertBucket({ period: 'daily', ...item });
				incCount('trend_buckets.daily');
			}

			if (isPlainRecord(sourceTrend.weekly)) {
				const weeklyItems = normalizeTrendPeriodData(
					sourceTrend.weekly.counts,
					sourceTrend.weekly.variants,
					'weekly',
					report,
				);
				for (const item of weeklyItems) {
					repos.trend.upsertBucket({ period: 'weekly', ...item });
					incCount('trend_buckets.weekly');
				}
			}

			if (isPlainRecord(sourceTrend.monthly)) {
				const monthlyItems = normalizeTrendPeriodData(
					sourceTrend.monthly.counts,
					sourceTrend.monthly.variants,
					'monthly',
					report,
				);
				for (const item of monthlyItems) {
					repos.trend.upsertBucket({ period: 'monthly', ...item });
					incCount('trend_buckets.monthly');
				}
			}

			if (typeof sourceTrend.lastNoteId === 'string' || sourceTrend.lastNoteId === null) {
				repos.kv.set('trend', 'lastNoteId', sourceTrend.lastNoteId, nowMs);
			}
			const seenNoteIds = Array.isArray(sourceTrend.seenNoteIds)
				? sourceTrend.seenNoteIds.filter((id): id is string => typeof id === 'string')
				: [];
			repos.kv.set('trend', 'seenNoteIds', seenNoteIds, nowMs);
		}

		// 再実行ガード記録
		repos.kv.set('system', 'legacy_migrated_at', nowMs, nowMs);
	});

	return report;
}
