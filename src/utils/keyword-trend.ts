import type 藍 from '@/ai.js';

/** 同じ投稿を2回数えないために覚えておく投稿IDの数(学習で1回に読む100件より十分多ければよい) */
const SEEN_NOTES_LIMIT = 1000;

export type TrendPeriod = 'daily' | 'weekly' | 'monthly';

type TrendBucket = {
	counts: Record<string, number>;
	/** 正規化キー(小文字)ごとの、元の表記別の出現投稿数(発表時の代表表記を選ぶため) */
	variants: Record<string, Record<string, number>>;
};

type TrendDoc = {
	counts: Record<string, number>;
	/** 正規化キー(小文字)ごとの、元の表記別の出現投稿数(発表時の代表表記を選ぶため) */
	variants?: Record<string, Record<string, number>>;
	weekly?: TrendBucket;
	monthly?: TrendBucket;
	seenNoteIds: string[];
};

function emptyBucket(): TrendBucket {
	return { counts: {}, variants: {} };
}

function getDoc(ai: 藍): { collection: any; doc: TrendDoc } {
	const collection = ai.getCollection('_keyword_trend');
	const doc = collection.findOne({}) ?? collection.insertOne({
		counts: {},
		variants: {},
		weekly: emptyBucket(),
		monthly: emptyBucket(),
		seenNoteIds: [],
	});
	if (doc.variants == null) doc.variants = {};
	if (doc.weekly == null) doc.weekly = emptyBucket();
	if (doc.weekly.counts == null) doc.weekly.counts = {};
	if (doc.weekly.variants == null) doc.weekly.variants = {};
	if (doc.monthly == null) doc.monthly = emptyBucket();
	if (doc.monthly.counts == null) doc.monthly.counts = {};
	if (doc.monthly.variants == null) doc.monthly.variants = {};
	return { collection, doc };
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

function addToBucket(bucket: TrendBucket, uniqueKeys: Set<string>, surfaceKeys: [string, string][]) {
	for (const [surface, key] of surfaceKeys) {
		let variantBucket: Record<string, number>;
		if (hasOwn(bucket.variants, key)) {
			variantBucket = bucket.variants[key];
		} else {
			variantBucket = {};
			setOwn(bucket.variants, key, variantBucket);
		}
		setOwn(variantBucket, surface, (hasOwn(variantBucket, surface) ? variantBucket[surface] : 0) + 1);
	}

	for (const key of uniqueKeys) {
		setOwn(bucket.counts, key, (hasOwn(bucket.counts, key) ? bucket.counts[key] : 0) + 1);
	}
}

/**
 * タイムラインの投稿に出てきた語句を数える(1つの投稿に何回出ても1回)。
 * 日次・週次・月次の各バケットに同時に加算する。
 * 英字の大文字・小文字は区別せずまとめて数え、同じ投稿が次の学習でも読まれることがあるので数えた投稿は飛ばす。
 */
export function countKeywords(ai: 藍, notes: { id: string; keywords: string[] }[]) {
	if (notes.length === 0) return;

	const { collection, doc } = getDoc(ai);
	const seen = new Set(doc.seenNoteIds);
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

		const uniqueKeys = new Set<string>();
		const surfaceKeys: [string, string][] = [];

		for (const surface of new Set(note.keywords)) {
			const key = surface.toLowerCase();
			uniqueKeys.add(key);
			surfaceKeys.push([surface, key]);
		}

		for (const bucket of buckets) {
			addToBucket(bucket, uniqueKeys, surfaceKeys);
		}
	}

	if (!added) return;
	doc.seenNoteIds = doc.seenNoteIds.slice(-SEEN_NOTES_LIMIT);
	collection.update(doc);
}

export type TrendEntry = {
	keyword: string;
	count: number;
};

/**
 * よく見かけた語句を多い順に件数付きで取り出して、指定期間の数をリセットする。
 * 大文字・小文字違いの表記は合算し、最も多く出た表記(同数なら文字コード順)を代表として返す。
 * @param limit 取り出す数
 * @param minCount これより少ない投稿にしか出ていない語句は除く
 * @param period 対象期間('daily' | 'weekly' | 'monthly')
 */
export function takeTrendWithCount(ai: 藍, limit = 10, minCount = 2, period: TrendPeriod = 'daily'): TrendEntry[] {
	const { collection, doc } = getDoc(ai);
	const { counts, variants } = getBucket(doc, period);

	// 旧形式(大文字を含むキーで直接 counts に保存されていたデータ)が残っていても合算できるようにマージする
	const mergedCounts = new Map<string, number>();
	const mergedVariants = new Map<string, Map<string, number>>();

	for (const [rawKey, count] of Object.entries(counts)) {
		const key = rawKey.toLowerCase();
		mergedCounts.set(key, (mergedCounts.get(key) ?? 0) + count);

		const vMap = mergedVariants.get(key) ?? new Map<string, number>();
		const bucket = hasOwn(variants, rawKey) ? variants[rawKey] : null;
		if (bucket != null) {
			for (const [surface, vCount] of Object.entries(bucket)) {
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
				if (vCount > bestCount || (vCount === bestCount && surface < keyword)) {
					keyword = surface;
					bestCount = vCount;
				}
			}
		}
		ranked.push({ keyword, count });
	}

	const trend = ranked
		.sort((a, b) => b.count - a.count || (a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0))
		.slice(0, limit);

	// 投稿IDと他の期間は残す(次の集計で、すでに数えた投稿をまた数えないように)
	resetBucket(doc, period);
	collection.update(doc);

	return trend;
}
