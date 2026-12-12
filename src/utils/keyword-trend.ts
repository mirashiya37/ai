import type 藍 from '@/ai.js';

/** 同じ投稿を2回数えないために覚えておく投稿IDの数(学習で1回に読む100件より十分多ければよい) */
const SEEN_NOTES_LIMIT = 1000;

type TrendDoc = {
	counts: Record<string, number>;
	/** 正規化キー(小文字)ごとの、元の表記別の出現投稿数(発表時の代表表記を選ぶため) */
	variants?: Record<string, Record<string, number>>;
	seenNoteIds: string[];
};

function getDoc(ai: 藍): { collection: any; doc: TrendDoc } {
	const collection = ai.getCollection('_keyword_trend');
	const doc = collection.findOne({}) ?? collection.insertOne({ counts: {}, variants: {}, seenNoteIds: [] });
	if (doc.variants == null) doc.variants = {};
	return { collection, doc };
}

const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

function setOwn<T>(obj: Record<string, T>, key: string, value: T) {
	if (key === '__proto__') {
		Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
	} else {
		obj[key] = value;
	}
}

/**
 * タイムラインの投稿に出てきた語句を数える(1つの投稿に何回出ても1回)。
 * 英字の大文字・小文字は区別せずまとめて数え、同じ投稿が次の学習でも読まれることがあるので数えた投稿は飛ばす。
 */
export function countKeywords(ai: 藍, notes: { id: string; keywords: string[] }[]) {
	const { collection, doc } = getDoc(ai);
	const seen = new Set(doc.seenNoteIds);
	const variants = doc.variants!;

	for (const note of notes) {
		if (seen.has(note.id)) continue;
		seen.add(note.id);
		doc.seenNoteIds.push(note.id);

		const uniqueKeys = new Set<string>();
		const uniqueSurfaces = new Set(note.keywords);

		for (const surface of uniqueSurfaces) {
			const key = surface.toLowerCase();
			uniqueKeys.add(key);
			let bucket: Record<string, number>;
			if (hasOwn(variants, key)) {
				bucket = variants[key];
			} else {
				bucket = {};
				setOwn(variants, key, bucket);
			}
			setOwn(bucket, surface, (hasOwn(bucket, surface) ? bucket[surface] : 0) + 1);
		}

		for (const key of uniqueKeys) {
			setOwn(doc.counts, key, (hasOwn(doc.counts, key) ? doc.counts[key] : 0) + 1);
		}
	}

	doc.seenNoteIds = doc.seenNoteIds.slice(-SEEN_NOTES_LIMIT);
	collection.update(doc);
}

export type TrendEntry = {
	keyword: string;
	count: number;
};

/**
 * よく見かけた語句を多い順に件数付きで取り出して、数をリセットする。
 * 大文字・小文字違いの表記は合算し、最も多く出た表記(同数なら文字コード順)を代表として返す。
 * @param limit 取り出す数
 * @param minCount これより少ない投稿にしか出ていない語句は除く
 */
export function takeTrendWithCount(ai: 藍, limit = 10, minCount = 2): TrendEntry[] {
	const { collection, doc } = getDoc(ai);
	const variants = doc.variants!;

	// 旧形式(大文字を含むキーで直接 counts に保存されていたデータ)が残っていても合算できるようにマージする
	const mergedCounts = new Map<string, number>();
	const mergedVariants = new Map<string, Map<string, number>>();

	for (const [rawKey, count] of Object.entries(doc.counts)) {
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
		const keyword = vMap != null && vMap.size > 0
			? [...vMap.entries()].sort(([a, countA], [b, countB]) => countB - countA || (a < b ? -1 : a > b ? 1 : 0))[0][0]
			: key;
		ranked.push({ keyword, count });
	}

	const trend = ranked
		.sort((a, b) => b.count - a.count || (a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0))
		.slice(0, limit);

	// 投稿IDは残す(次の集計で、すでに数えた投稿をまた数えないように)
	doc.counts = {};
	doc.variants = {};
	collection.update(doc);

	return trend;
}

/**
 * よく見かけた語句を多い順に取り出して、数をリセットする。
 * @param limit 取り出す数
 * @param minCount これより少ない投稿にしか出ていない語句は除く
 */
export function takeTrend(ai: 藍, limit = 5, minCount = 2): string[] {
	return takeTrendWithCount(ai, limit, minCount).map(entry => entry.keyword);
}
