import * as fs from 'node:fs';
import * as path from 'node:path';
import type 藍 from '@/ai.js';

/** 同じ投稿を2回数えないために覚えておく投稿IDの数(1回の収集上限1000件より十分多ければよい) */
const SEEN_NOTES_LIMIT = 2000;

export type TrendPeriod = 'daily' | 'weekly' | 'monthly';

export type TrendNoteInput = {
	id: string;
	/** 投稿者のユーザーID(指定時は1回の収集周期につき同一ユーザー・同一語句を1回まで数える) */
	userId?: string;
	keywords: string[];
};

type VariantEntry = string | Record<string, number>;

type TrendBucket = {
	counts: Record<string, number>;
	/**
	 * 正規化キー(NFKC・小文字)ごとの元の表記情報(発表時の代表表記を選ぶため)。
	 * 表記が1種類だけの間は文字列を直接持ち、2種類以上になったときだけ表記別の出現数マップを持つ。
	 */
	variants: Record<string, VariantEntry>;
};

type TrendDoc = {
	counts: Record<string, number>;
	variants?: Record<string, VariantEntry>;
	weekly?: TrendBucket;
	monthly?: TrendBucket;
	seenNoteIds: string[];
	/** 次回収集の基準となる最新の投稿ID */
	lastNoteId?: string;
};

/** ai インスタンスごとのメモリキャッシュ(trend.json モード用) */
const fileDocCache = new WeakMap<object, TrendDoc>();

function emptyBucket(): TrendBucket {
	return { counts: {}, variants: {} };
}

function emptyDoc(): TrendDoc {
	return {
		counts: {},
		variants: {},
		weekly: emptyBucket(),
		monthly: emptyBucket(),
		seenNoteIds: [],
	};
}

function ensureDocShape(doc: TrendDoc): TrendDoc {
	if (doc.counts == null) doc.counts = {};
	if (doc.variants == null) doc.variants = {};
	if (doc.weekly == null) doc.weekly = emptyBucket();
	if (doc.weekly.counts == null) doc.weekly.counts = {};
	if (doc.weekly.variants == null) doc.weekly.variants = {};
	if (doc.monthly == null) doc.monthly = emptyBucket();
	if (doc.monthly.counts == null) doc.monthly.counts = {};
	if (doc.monthly.variants == null) doc.monthly.variants = {};
	if (!Array.isArray(doc.seenNoteIds)) doc.seenNoteIds = [];
	return doc;
}

/**
 * 永続化先の trend.json パスを返す。
 * memory.json → trend.json、test.memory.json → test.trend.json のように対応させ、テスト用と本番を分ける。
 * テスト用の軽量モック(ai.db.filename を持たない)では null を返し、従来のインメモリコレクションを使う。
 */
function resolveTrendFilePath(ai: 藍): string | null {
	const explicit = (ai as any).trendFilePath;
	if (typeof explicit === 'string' && explicit.length > 0) return explicit;
	const dbFilename = (ai as any).db?.filename;
	if (typeof dbFilename === 'string' && dbFilename.length > 0) {
		const base = path.basename(dbFilename);
		if (base.endsWith('memory.json')) {
			return path.join(path.dirname(dbFilename), base.replace(/memory\.json$/, 'trend.json'));
		}
	}
	return null;
}

function writeTrendFile(filePath: string, doc: TrendDoc) {
	const dir = path.dirname(filePath);
	if (!fs.existsSync(dir)) {
		fs.mkdirSync(dir, { recursive: true });
	}
	const tmpPath = `${filePath}.tmp.${process.pid}`;
	fs.writeFileSync(tmpPath, JSON.stringify(doc), 'utf8');
	fs.renameSync(tmpPath, filePath);
}

function loadOrCreateDoc(ai: 藍): { doc: TrendDoc; save: () => void } {
	const filePath = resolveTrendFilePath(ai);
	if (filePath == null) {
		const collection = ai.getCollection('_keyword_trend');
		const raw = collection.findOne({}) ?? collection.insertOne(emptyDoc());
		const doc = ensureDocShape(raw);
		return {
			doc,
			save: () => collection.update(doc),
		};
	}

	let doc = fileDocCache.get(ai as object);
	if (doc == null) {
		if (fs.existsSync(filePath)) {
			try {
				doc = ensureDocShape(JSON.parse(fs.readFileSync(filePath, 'utf8')));
			} catch (e) {
				const backupPath = `${filePath}.broken-${Date.now()}`;
				try {
					fs.renameSync(filePath, backupPath);
					(ai as any).log?.(`[trend]: Failed to load ${filePath}, moved to ${backupPath}: ${e}`);
				} catch {
					(ai as any).log?.(`[trend]: Failed to load ${filePath}: ${e}`);
				}
				doc = emptyDoc();
			}
		} else {
			// 初回移行: 旧 memory.json の _keyword_trend にデータがあれば trend.json へ書き出したあと旧データを削除する
			let migrated: TrendDoc | null = null;
			try {
				const collection = ai.getCollection('_keyword_trend');
				const oldDoc = collection.findOne({});
				if (oldDoc != null) {
					migrated = ensureDocShape({
						counts: oldDoc.counts ?? {},
						variants: oldDoc.variants ?? {},
						weekly: oldDoc.weekly,
						monthly: oldDoc.monthly,
						seenNoteIds: oldDoc.seenNoteIds ?? [],
						lastNoteId: oldDoc.lastNoteId,
					});
					writeTrendFile(filePath, migrated);
					collection.remove(oldDoc);
				}
			} catch (e) {
				(ai as any).log?.(`[trend]: Failed to migrate _keyword_trend to ${filePath}: ${e}`);
			}
			doc = migrated ?? emptyDoc();
		}
		fileDocCache.set(ai as object, doc);
	}

	const cached = doc;
	return {
		doc: cached,
		save: () => writeTrendFile(filePath, cached),
	};
}

function getBucket(doc: TrendDoc, period: TrendPeriod): TrendBucket {
	if (period === 'weekly') return doc.weekly!;
	if (period === 'monthly') return doc.monthly!;
	return { counts: doc.counts, variants: doc.variants! };
}

function resetBucket(doc: TrendDoc, period: TrendPeriod) {
	if (period === 'weekly') {
		doc.weekly = emptyBucket();
	} else if (period === 'monthly') {
		doc.monthly = emptyBucket();
	} else {
		doc.counts = {};
		doc.variants = {};
	}
}

const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

function setOwn<T>(obj: Record<string, T>, key: string, value: T) {
	if (key === '__proto__') {
		Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
	} else {
		obj[key] = value;
	}
}

function addNoteSurfacesToBucket(bucket: TrendBucket, noteKeySurfaces: Map<string, string[]>) {
	for (const [key, surfaces] of noteKeySurfaces.entries()) {
		const prevCount = hasOwn(bucket.counts, key) ? bucket.counts[key] : 0;
		const existing = hasOwn(bucket.variants, key) ? bucket.variants[key] : undefined;

		if (surfaces.length === 1 && (existing === undefined || existing === surfaces[0])) {
			// 表記が1種類だけの間は文字列のまま保持して省メモリ化する
			if (existing === undefined) {
				setOwn(bucket.variants, key, surfaces[0]);
			}
		} else {
			let vBucket: Record<string, number>;
			if (typeof existing === 'string') {
				vBucket = {};
				setOwn(vBucket, existing, prevCount);
				setOwn(bucket.variants, key, vBucket);
			} else if (existing != null) {
				vBucket = existing;
			} else {
				vBucket = {};
				setOwn(bucket.variants, key, vBucket);
			}
			for (const surface of surfaces) {
				setOwn(vBucket, surface, (hasOwn(vBucket, surface) ? vBucket[surface] : 0) + 1);
			}
		}

		setOwn(bucket.counts, key, prevCount + 1);
	}
}

/** 全角・半角と英字の大文字・小文字の差を吸収した正規化キー */
export function normalizeKeyword(surface: string): string {
	return surface.normalize('NFKC').toLowerCase();
}

const FULL_JAPANESE_CHAR = /[\u3040-\u309F\u30A0-\u30FF\p{Script=Han}]/u;
const ANY_JAPANESE_CHAR = /[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9F\p{Script=Han}]/u;

/** 同率時の並び順: 日本語を含む語を優先(全角を半角カタカナより優先)し、同じ側どうしは文字コード順 */
function compareKeywordTieBreak(a: string, b: string): number {
	const aAny = ANY_JAPANESE_CHAR.test(a);
	const bAny = ANY_JAPANESE_CHAR.test(b);
	if (aAny !== bAny) return aAny ? -1 : 1;
	const aFull = FULL_JAPANESE_CHAR.test(a);
	const bFull = FULL_JAPANESE_CHAR.test(b);
	if (aFull !== bFull) return aFull ? -1 : 1;
	return a < b ? -1 : a > b ? 1 : 0;
}

function cloneBucket(bucket: TrendBucket): TrendBucket {
	const counts: Record<string, number> = {};
	for (const [key, count] of Object.entries(bucket.counts)) {
		setOwn(counts, key, count);
	}
	const variants: Record<string, VariantEntry> = {};
	for (const [key, entry] of Object.entries(bucket.variants)) {
		if (typeof entry === 'string') {
			setOwn(variants, key, entry);
		} else {
			const copy: Record<string, number> = {};
			for (const [surface, count] of Object.entries(entry)) {
				setOwn(copy, surface, count);
			}
			setOwn(variants, key, copy);
		}
	}
	return { counts, variants };
}

function mergeBucket(target: TrendBucket, source: TrendBucket) {
	for (const [key, srcCount] of Object.entries(source.counts)) {
		const dstCount = hasOwn(target.counts, key) ? target.counts[key] : 0;
		const srcEntry = hasOwn(source.variants, key) ? source.variants[key] : undefined;
		const dstEntry = hasOwn(target.variants, key) ? target.variants[key] : undefined;

		if (typeof srcEntry === 'string' && (dstEntry === undefined || dstEntry === srcEntry)) {
			if (dstEntry === undefined) setOwn(target.variants, key, srcEntry);
		} else if (srcEntry !== undefined) {
			let vTarget: Record<string, number>;
			if (typeof dstEntry === 'string') {
				vTarget = {};
				setOwn(vTarget, dstEntry, dstCount);
				setOwn(target.variants, key, vTarget);
			} else if (dstEntry != null) {
				vTarget = dstEntry;
			} else {
				vTarget = {};
				setOwn(target.variants, key, vTarget);
			}
			if (typeof srcEntry === 'string') {
				setOwn(vTarget, srcEntry, (hasOwn(vTarget, srcEntry) ? vTarget[srcEntry] : 0) + srcCount);
			} else {
				for (const [surface, count] of Object.entries(srcEntry)) {
					setOwn(vTarget, surface, (hasOwn(vTarget, surface) ? vTarget[surface] : 0) + count);
				}
			}
		}

		setOwn(target.counts, key, dstCount + srcCount);
	}
}

function computeTrend(bucket: TrendBucket, limit: number, minCount: number): TrendEntry[] {
	const { counts, variants } = bucket;

	// 旧形式(大文字・全角を含むキーで直接 counts に保存されていたデータ)が残っていても合算できるようにマージする
	const mergedCounts = new Map<string, number>();
	const mergedVariants = new Map<string, Map<string, number>>();

	for (const [rawKey, count] of Object.entries(counts)) {
		const key = normalizeKeyword(rawKey);
		mergedCounts.set(key, (mergedCounts.get(key) ?? 0) + count);

		const vMap = mergedVariants.get(key) ?? new Map<string, number>();
		const vEntry = hasOwn(variants, rawKey) ? variants[rawKey] : undefined;
		if (typeof vEntry === 'string') {
			vMap.set(vEntry, (vMap.get(vEntry) ?? 0) + count);
		} else if (vEntry != null) {
			for (const [surface, vCount] of Object.entries(vEntry)) {
				vMap.set(surface, (vMap.get(surface) ?? 0) + vCount);
			}
		} else {
			vMap.set(rawKey, (vMap.get(rawKey) ?? 0) + count);
		}
		mergedVariants.set(key, vMap);
	}

	const ranked: TrendEntry[] = [];
	for (const [key, count] of mergedCounts.entries()) {
		if (count < minCount) continue;
		const vMap = mergedVariants.get(key);
		let keyword = key;
		if (vMap != null && vMap.size > 0) {
			let bestCount = -1;
			for (const [surface, vCount] of vMap.entries()) {
				if (vCount > bestCount || (vCount === bestCount && compareKeywordTieBreak(surface, keyword) < 0)) {
					keyword = surface;
					bestCount = vCount;
				}
			}
		}
		ranked.push({ keyword, count });
	}

	return ranked
		.sort((a, b) => b.count - a.count || compareKeywordTieBreak(a.keyword, b.keyword))
		.slice(0, limit);
}

/**
 * タイムラインの投稿に出てきた語句を数える(1つの投稿に何回出ても1回)。
 * 日次・週次・月次の各バケットに同時に加算する。
 * userId が付いている場合は、1回の呼び出し(1収集周期)につき同一ユーザー・同一語句を1回までしか数えない。
 * 全角・半角や英字の大文字・小文字は区別せずまとめて数え、すでに数えた投稿IDは飛ばす。
 */
export function countKeywords(ai: 藍, notes: TrendNoteInput[]) {
	if (notes.length === 0) return;

	const { doc, save } = loadOrCreateDoc(ai);
	const seen = new Set(doc.seenNoteIds);
	const seenUserKeyword = new Set<string>();
	const buckets: TrendBucket[] = [
		getBucket(doc, 'daily'),
		getBucket(doc, 'weekly'),
		getBucket(doc, 'monthly'),
	];
	let added = false;

	for (const note of notes) {
		if (seen.has(note.id)) continue;
		seen.add(note.id);
		doc.seenNoteIds.push(note.id);
		added = true;

		const noteKeySurfaces = new Map<string, string[]>();
		for (const surface of new Set(note.keywords)) {
			const key = normalizeKeyword(surface);
			const list = noteKeySurfaces.get(key);
			if (list != null) {
				list.push(surface);
			} else {
				noteKeySurfaces.set(key, [surface]);
			}
		}

		if (note.userId) {
			for (const key of Array.from(noteKeySurfaces.keys())) {
				const userKey = `${note.userId}\0${key}`;
				if (seenUserKeyword.has(userKey)) {
					noteKeySurfaces.delete(key);
				} else {
					seenUserKeyword.add(userKey);
				}
			}
		}

		if (noteKeySurfaces.size === 0) continue;

		for (const bucket of buckets) {
			addNoteSurfacesToBucket(bucket, noteKeySurfaces);
		}
	}

	if (!added) return;
	doc.seenNoteIds = doc.seenNoteIds.slice(-SEEN_NOTES_LIMIT);
	save();
}

/** 前回収集した最新の投稿IDを取得する */
export function getLastTrendNoteId(ai: 藍): string | null {
	const { doc } = loadOrCreateDoc(ai);
	return doc.lastNoteId ?? null;
}

/** 次回収集の基準となる最新の投稿IDを保存する */
export function setLastTrendNoteId(ai: 藍, noteId: string) {
	const { doc, save } = loadOrCreateDoc(ai);
	if (doc.lastNoteId === noteId) return;
	doc.lastNoteId = noteId;
	save();
}

export type TrendEntry = {
	keyword: string;
	count: number;
};

export type TrendSnapshot = {
	period: TrendPeriod;
	bucket: TrendBucket;
};

/**
 * よく見かけた語句を多い順に件数付きで取得する(カウントはリセットしない)。
 * @param limit 取り出す数
 * @param minCount これより少ない投稿にしか出ていない語句は除く
 * @param period 対象期間('daily' | 'weekly' | 'monthly')
 */
export function peekTrendWithCount(ai: 藍, limit = 10, minCount = 2, period: TrendPeriod = 'daily'): TrendEntry[] {
	const { doc } = loadOrCreateDoc(ai);
	return computeTrend(getBucket(doc, period), limit, minCount);
}

/**
 * よく見かけた語句を取り出して即座にその期間のカウントをリセットし、失敗時の復元用スナップショットも返す。
 * 取り出しとリセットを await を挟まずに行うため、投稿処理中に新しく数えた語句が消えない。
 * 投稿に失敗したときは restoreTrendSnapshot() で取り出した分を書き戻す。
 */
export function takeTrendSnapshot(
	ai: 藍,
	limit = 10,
	minCount = 2,
	period: TrendPeriod = 'daily',
): { trend: TrendEntry[]; snapshot: TrendSnapshot } {
	const { doc, save } = loadOrCreateDoc(ai);
	const current = getBucket(doc, period);
	const snapshot: TrendSnapshot = {
		period,
		bucket: cloneBucket(current),
	};
	const trend = computeTrend(current, limit, minCount);
	resetBucket(doc, period);
	save();
	return { trend, snapshot };
}

/**
 * takeTrendSnapshot() で取り出したスナップショットを現在のバケットへ加算マージして復元する。
 * 投稿処理中に追加された新しいカウントは保ったまま、取り出した分だけを戻す。
 */
export function restoreTrendSnapshot(ai: 藍, snapshot: TrendSnapshot) {
	const { doc, save } = loadOrCreateDoc(ai);
	mergeBucket(getBucket(doc, snapshot.period), snapshot.bucket);
	save();
}

/**
 * よく見かけた語句を多い順に件数付きで取り出して、指定期間の数をリセットする(互換用)。
 * @param limit 取り出す数
 * @param minCount これより少ない投稿にしか出ていない語句は除く
 * @param period 対象期間('daily' | 'weekly' | 'monthly')
 */
export function takeTrendWithCount(ai: 藍, limit = 10, minCount = 2, period: TrendPeriod = 'daily'): TrendEntry[] {
	return takeTrendSnapshot(ai, limit, minCount, period).trend;
}
