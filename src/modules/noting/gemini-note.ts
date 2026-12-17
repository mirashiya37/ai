import got from 'got';
import * as mfm from 'mfm-js';
import { buildGeminiApiUrl, resolveGeminiModel } from '@/modules/aichat/gemini-model.js';
import { neutralizeMfm } from '@/utils/neutralize-mfm.js';
import {
	extractQueryTerms,
	filterOutputEmojis,
	formatCustomEmojiPromptSection,
	lookupCustomEmoji,
	pickCustomEmojisForPrompt,
	type CustomEmojiCatalog,
	type CustomEmojiEntry,
	type TokenAnalyzer,
} from '@/utils/custom-emojis.js';

export const DEFAULT_GEMINI_NOTE_RATE = 0.3;
/** カスタム絵文字を除いた本文の許容上限文字数(コードポイント数。プロンプト上は80文字以内を目安とし、少し余裕を持たせる) */
export const MAX_NOTE_LENGTH = 100;
/** カスタム絵文字コードを含めた生文字列の安全上限(UTF-16 コード単位) */
const MAX_RAW_NOTE_LENGTH = 500;
const MAX_OUTPUT_TOKENS = 1024;
const REQUEST_TIMEOUT_MS = 15000;
/** プロンプトに学習済み語句のヒントを添える確率(控えめにして時間・曜日の脈絡を優先する) */
export const KEYWORD_HINT_RATE = 0.25;
const MAX_HINT_KEYWORDS = 2;
/** 最近覚えた語句として優先的に選ぶ末尾件数(getLearnedKeywords は古い順) */
const RECENT_KEYWORD_WINDOW = 20;
/** ヒント語句のうち、最近覚えた語句プールから優先して選ぶ件数 */
const RECENT_HINT_COUNT = 1;
/** 過去独り言の記憶件数(全体・重複回避用) */
export const MAX_RECENT_NOTES = 15;
/** 同じ時間帯の過去独り言の記憶件数(日跨ぎの同時間帯重複回避用) */
export const MAX_RECENT_NOTES_PER_PERIOD = 8;
/** 直近トピックの記憶件数(同時間帯での連続回避用) */
export const MAX_RECENT_TOPICS = 2;
const NOTING_MAX_EMOJIS = 30;
const NOTING_MAX_MATCHED_EMOJIS = 15;

export type JstPeriod = '朝' | '昼' | '夕方' | '夜' | '深夜';

export type NotingTopic = {
	id: string;
	instruction: string;
	emojiTerms?: string[];
};

export const NOTING_TOPICS_BY_PERIOD: Readonly<Record<JstPeriod, readonly NotingTopic[]>> = {
	'朝': [
		{
			id: 'morning_air',
			instruction: '朝の空気感や光の感じ、目覚めたばかりのちょっとした気持ちをつぶやいてください。',
			emojiTerms: ['あさ', 'おはよう', 'そら', 'てんき'],
		},
		{
			id: 'morning_drink',
			instruction: '朝ごはんや朝の飲み物（コーヒーやお茶など）に関する、ほっとするつぶやきをしてください。',
			emojiTerms: ['あさごはん', 'こーひー', 'おちゃ', 'のみもの'],
		},
		{
			id: 'morning_start',
			instruction: '今日という一日や今の曜日に合わせた、ささやかな意気込みや朝の支度についてつぶやいてください。',
			emojiTerms: ['あさ', 'がんばる', 'おはよう'],
		},
		{
			id: 'morning_season',
			instruction: '今の季節らしい朝の気配（気温や空気、日の出の雰囲気など）についてつぶやいてください。',
			emojiTerms: ['きせつ', 'あさ', 'そら'],
		},
		{
			id: 'morning_tl',
			instruction: '朝のタイムラインを眺めながら、みんなの起き始めや朝の雰囲気についてやさしくつぶやいてください。',
			emojiTerms: ['みんな', 'おはよう', 'あさ'],
		},
	],
	'昼': [
		{
			id: 'noon_lunch',
			instruction: 'お昼ごはんや、おなかが空いてきた気持ちなど、昼の食事にまつわる素朴なつぶやきをしてください。',
			emojiTerms: ['おひる', 'ごはん', 'たべもの', 'おなか'],
		},
		{
			id: 'noon_break',
			instruction: '午後のひと休みや、ちょっと眠くなってくる時間帯ののんびりした気持ちをつぶやいてください。',
			emojiTerms: ['ねむい', 'きゅうけい', 'おやつ', 'のみもの'],
		},
		{
			id: 'noon_sky',
			instruction: 'お昼どきの空の様子や、今の季節・曜日らしい昼間の空気感をつぶやいてください。',
			emojiTerms: ['ひる', 'そら', 'てんき', 'きせつ'],
		},
		{
			id: 'noon_tl',
			instruction: '昼間のタイムラインの様子や、みんなのお昼休みの雰囲気を眺めてふと思ったことをつぶやいてください。',
			emojiTerms: ['みんな', 'おひる', 'わいわい'],
		},
		{
			id: 'noon_day',
			instruction: '今日の半分くらいが過ぎてきた感覚や、今の曜日の昼間ならではの気分をつぶやいてください。',
			emojiTerms: ['ひる', 'がんばる', 'たのしい'],
		},
	],
	'夕方': [
		{
			id: 'evening_sky',
			instruction: '日が傾いてきた夕方の空気や夕焼け、今の季節らしい日の暮れ方についてつぶやいてください。',
			emojiTerms: ['ゆうがた', 'そら', 'きせつ'],
		},
		{
			id: 'evening_otsukare',
			instruction: '一日のひと区切りがつく夕方らしく、みんなへのさりげない労いやほっとするひと言をつぶやいてください。',
			emojiTerms: ['おつかれ', 'ゆうがた', 'ほっと'],
		},
		{
			id: 'evening_dinner',
			instruction: '今夜の晩ごはんや、夕方に小腹が空いてきた気持ちについて素朴につぶやいてください。',
			emojiTerms: ['ごはん', 'たべもの', 'おなか'],
		},
		{
			id: 'evening_day',
			instruction: '今の曜日の夕方らしい気分（週の疲れ、週末が近いわくわく感、休日の終わりなど）を自然につぶやいてください。',
			emojiTerms: ['ゆうがた', 'おつかれ', 'たのしみ'],
		},
		{
			id: 'evening_tl',
			instruction: '夕方のタイムラインが少しずつ賑わってきたり落ち着いたりする雰囲気を眺めてつぶやいてください。',
			emojiTerms: ['みんな', 'ゆうがた', 'わいわい'],
		},
	],
	'夜': [
		{
			id: 'night_relax',
			instruction: '夜のリラックスタイムや、温かい飲み物・おやつなどでほっと一息つく様子をつぶやいてください。',
			emojiTerms: ['よる', 'のみもの', 'ほっと', 'やすむ'],
		},
		{
			id: 'night_reflect',
			instruction: '今日一日を振り返って、ちょっとした感想やみんなへの優しい労いをつぶやいてください。',
			emojiTerms: ['よる', 'おつかれ', 'やすむ'],
		},
		{
			id: 'night_day',
			instruction: '今の曜日の夜ならではの気分（明日に向けた気持ち、金曜夜の開放感、週末のゆったり感など）をつぶやいてください。',
			emojiTerms: ['よる', 'たのしみ', 'やすむ'],
		},
		{
			id: 'night_season',
			instruction: '今の季節の夜の空気や静けさ、ちょっとした情景のイメージをつぶやいてください。',
			emojiTerms: ['よる', 'きせつ', 'そら'],
		},
		{
			id: 'night_tl',
			instruction: '夜のタイムラインでみんなが思い思いに過ごしている様子を眺めて、うれしくなったことなどをつぶやいてください。',
			emojiTerms: ['みんな', 'よる', 'たのしい'],
		},
	],
	'深夜': [
		{
			id: 'midnight_quiet',
			instruction: '深夜の静かなタイムラインや、夜のふけた空気感について穏やかにつぶやいてください。',
			emojiTerms: ['しんや', 'よる', 'みんな'],
		},
		{
			id: 'midnight_sleepy',
			instruction: '夜更かししているみんなへのさりげない気遣いや、少しずつ眠くなってきた様子をつぶやいてください。',
			emojiTerms: ['しんや', 'よふかし', 'ねむい', 'おやすみ'],
		},
		{
			id: 'midnight_snack',
			instruction: '深夜にふとおなかが空いたり、温かい飲み物がほしくなったりする気持ちをつぶやいてください。',
			emojiTerms: ['しんや', 'のみもの', 'たべもの', 'おなか'],
		},
		{
			id: 'midnight_thought',
			instruction: '静かな深夜だからこそふと浮かんだ、穏やかでささやかな考え事をつぶやいてください。',
			emojiTerms: ['しんや', 'ふしぎ', 'ほっと'],
		},
		{
			id: 'midnight_day',
			instruction: '日付が変わった深夜ならではの感覚や、これからの曜日（平日や休日など）を少し意識したつぶやきをしてください。',
			emojiTerms: ['しんや', 'よふかし', 'おやすみ'],
		},
	],
};

/** 時間帯に依存せず少し混ぜる共通の切り口 */
export const NOTING_COMMON_TOPICS: readonly NotingTopic[] = [
	{
		id: 'common_wonder',
		instruction: 'ふと浮かんだ素朴な疑問やちょっとした思いつきを、今の時間帯の空気にも自然になじむ形でつぶやいてください。',
		emojiTerms: ['はてな', 'ふしぎ', 'ひらめき'],
	},
	{
		id: 'common_hobby',
		instruction: '最近気になっていることやいつかやってみたい小さなことを、今の時間帯や曜日の雰囲気にもなじむ形でつぶやいてください。',
		emojiTerms: ['たのしみ', 'わくわく', 'しゅみ'],
	},
];

export const NOTING_TOPICS: readonly NotingTopic[] = [
	...NOTING_TOPICS_BY_PERIOD['朝'],
	...NOTING_TOPICS_BY_PERIOD['昼'],
	...NOTING_TOPICS_BY_PERIOD['夕方'],
	...NOTING_TOPICS_BY_PERIOD['夜'],
	...NOTING_TOPICS_BY_PERIOD['深夜'],
	...NOTING_COMMON_TOPICS,
];

const PERIOD_EMOJI_TERMS: Record<JstPeriod, string[]> = {
	'朝': ['あさ', 'おはよう'],
	'昼': ['ひる', 'おひる', 'ごはん'],
	'夕方': ['ゆうがた', 'おつかれ'],
	'夜': ['よる', 'こんばんは'],
	'深夜': ['しんや', 'よふかし', 'ねむい', 'おやすみ'],
};

const DEFAULT_BASE_PROMPT =
	'あなたはMisskeyの看板娘の女の子AI「藍」です。丁寧で親しみやすい口調(「〜ですよ」「〜ですね」「〜かな？」など。堅すぎる「ございます」は使わない)で、一人称は「私」です。';

/**
 * 履歴配列の末尾に新しい要素を追加し、最新 limit 件だけを保持して返す。
 */
export function appendRecentHistory(history: readonly string[], item: string, limit: number): string[] {
	if (limit <= 0) return [];
	const trimmed = item.trim();
	if (trimmed.length === 0) return history.slice(-limit);
	return [...history, trimmed].slice(-limit);
}

/**
 * 時間帯に合うトピック(＋時間帯非依存の共通トピック)の中から、直近で使ったものを避けて今回の独り言の切り口を1つ選ぶ。
 */
export function pickNotingTopic(opts: {
	period?: JstPeriod;
	now?: Date;
	recentTopicIds?: readonly string[];
	random?: () => number;
} = {}): NotingTopic {
	const random = opts.random ?? Math.random;
	const period = opts.period ?? getJstPeriod(opts.now ?? new Date());
	const basePool = [...NOTING_TOPICS_BY_PERIOD[period], ...NOTING_COMMON_TOPICS];
	const recentSet = new Set((opts.recentTopicIds ?? []).slice(-MAX_RECENT_TOPICS));
	const filtered = basePool.filter(t => !recentSet.has(t.id));
	const pool = filtered.length > 0 ? filtered : basePool;
	return pool[Math.floor(random() * pool.length)];
}

/**
 * notingGeminiRate を 0〜1 の範囲に正規化する。範囲外や数値以外は既定値にする。
 */
export function normalizeGeminiNoteRate(rate: unknown): number {
	if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1) {
		return DEFAULT_GEMINI_NOTE_RATE;
	}
	return rate;
}

/**
 * 学習済み語句(古い順)から、プロンプトに渡すヒントを最大 count 件ランダムに選ぶ。
 * 語句が十分に溜まっているときは、最近覚えた末尾の語句を優先的に混ぜる。
 */
export function pickHintKeywords(keywords: string[], count = MAX_HINT_KEYWORDS, random: () => number = Math.random): string[] {
	if (keywords.length === 0 || count <= 0) return [];
	const limit = Math.min(count, keywords.length);
	const picked: string[] = [];

	if (keywords.length > RECENT_KEYWORD_WINDOW) {
		const splitIdx = keywords.length - RECENT_KEYWORD_WINDOW;
		const olderPool = keywords.slice(0, splitIdx);
		const recentPool = keywords.slice(splitIdx);
		const recentTarget = Math.min(RECENT_HINT_COUNT, limit, recentPool.length);

		for (let i = 0; i < recentTarget; i++) {
			const idx = Math.floor(random() * recentPool.length);
			picked.push(recentPool.splice(idx, 1)[0]);
		}

		const restPool = [...olderPool, ...recentPool];
		while (picked.length < limit && restPool.length > 0) {
			const idx = Math.floor(random() * restPool.length);
			picked.push(restPool.splice(idx, 1)[0]);
		}
		return picked;
	}

	const pool = [...keywords];
	for (let i = 0; i < limit; i++) {
		const idx = Math.floor(random() * pool.length);
		picked.push(pool.splice(idx, 1)[0]);
	}
	return picked;
}

/**
 * 日本時間(Asia/Tokyo)の時間帯ラベルを返す。
 */
export function getJstPeriod(now: Date): JstPeriod {
	const hour = Number(now.toLocaleString('en-US', {
		timeZone: 'Asia/Tokyo',
		hour: '2-digit',
		hour12: false,
	})) % 24;
	if (hour >= 5 && hour < 11) return '朝';
	if (hour >= 11 && hour < 16) return '昼';
	if (hour >= 16 && hour < 19) return '夕方';
	if (hour >= 0 && hour < 5) return '深夜';
	return '夜';
}

/**
 * 日本時間(Asia/Tokyo)の現在日時と時間帯ラベルを組み立てる。
 */
export function formatJstContext(now: Date): string {
	const jstStr = now.toLocaleString('ja-JP', {
		timeZone: 'Asia/Tokyo',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		weekday: 'short',
		hour: '2-digit',
		minute: '2-digit',
	});
	return `${jstStr}（${getJstPeriod(now)}）`;
}

export function sanitizeRecentNoteForPrompt(note: string): string {
	return note
		.replace(/\p{Cc}/gu, ' ')
		.replace(/[<>]/g, c => (c === '<' ? '＜' : '＞'))
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * 全体の直近独り言と、同じ時間帯の過去独り言をサニタイズし重複なくまとめる。
 * 同じ時間帯の少し前の投稿を先頭に置き、全体の直近投稿を後ろに並べる。
 */
export function mergeRecentNotesForPrompt(
	recentNotes?: readonly string[],
	samePeriodRecentNotes?: readonly string[],
): string[] {
	const recent = (recentNotes ?? [])
		.map(sanitizeRecentNoteForPrompt)
		.filter(n => n.length > 0)
		.slice(-MAX_RECENT_NOTES);
	const recentSet = new Set(recent);
	const samePeriodUnique: string[] = [];
	const seenSamePeriod = new Set<string>();
	for (const raw of (samePeriodRecentNotes ?? []).slice(-MAX_RECENT_NOTES_PER_PERIOD)) {
		const sanitized = sanitizeRecentNoteForPrompt(raw);
		if (sanitized.length === 0 || recentSet.has(sanitized) || seenSamePeriod.has(sanitized)) {
			continue;
		}
		seenSamePeriod.add(sanitized);
		samePeriodUnique.push(sanitized);
	}
	return [...samePeriodUnique, ...recent];
}

function pickOptionalHintKeywords(keywords: string[] | undefined, random: () => number = Math.random): string[] {
	if (!keywords || keywords.length === 0) return [];
	if (random() >= KEYWORD_HINT_RATE) return [];
	return pickHintKeywords(keywords, MAX_HINT_KEYWORDS, random);
}

/**
 * Gemini 独り言用のシステム指示とユーザープロンプトを組み立てる。
 */
export function buildNotingPrompt(opts: {
	basePrompt?: string;
	now?: Date;
	keywords?: string[];
	pickedHints?: string[];
	recentNotes?: readonly string[];
	samePeriodRecentNotes?: readonly string[];
	topic?: NotingTopic;
	customEmojis?: CustomEmojiEntry[];
	random?: () => number;
}): { systemInstruction: string; userPrompt: string } {
	const base = opts.basePrompt?.trim() || DEFAULT_BASE_PROMPT;
	const now = opts.now ?? new Date();
	const period = getJstPeriod(now);
	const jstContext = formatJstContext(now);
	const hasCustomEmojis = (opts.customEmojis?.length ?? 0) > 0;

	let systemInstruction =
		`${base}\n` +
		`現在日時は ${jstContext} です。今の時間帯・曜日(平日か週末かなど)・季節感を自然なきっかけにしてつぶやいてください。ただし「おはようございます」「おやすみなさい」のような単なる挨拶だけで終わらせないでください。\n` +
		'これからタイムラインに投稿する、誰にも宛てていない独り言を1つだけ書いてください。' +
		(hasCustomEmojis
			? '1〜2文、80文字以内(カスタム絵文字は文字数に含めない)の自然なプレーンテキストにし、メンション(@)、ハッシュタグ(#)、URL、Markdown、カスタム絵文字以外のMFM、箇条書き、前置きや説明は付けないでください。'
			: '1〜2文、80文字以内の自然なプレーンテキストにし、メンション(@)、ハッシュタグ(#)、URL、Markdown、MFM、箇条書き、前置きや説明は付けないでください。');

	if (hasCustomEmojis) {
		const emojiSection = formatCustomEmojiPromptSection(opts.customEmojis!, { maxPerReply: 2 });
		if (emojiSection.length > 0) {
			systemInstruction += '\n' + emojiSection;
		}
	}

	const mergedRecentNotes = mergeRecentNotesForPrompt(opts.recentNotes, opts.samePeriodRecentNotes);
	if (mergedRecentNotes.length > 0) {
		systemInstruction +=
			`\n直近および最近の${period}のあなたの独り言一覧(これらと同じ話題・似た内容・同じ書き出しや締め方は避けて、違う切り口にしてください):\n` +
			'<recent_notes>\n' +
			mergedRecentNotes.map(n => `- ${n}`).join('\n') +
			'\n</recent_notes>';
	}

	const hints = opts.pickedHints ?? pickOptionalHintKeywords(opts.keywords, opts.random);
	const topic = opts.topic ?? pickNotingTopic({ period, random: opts.random });
	let userPrompt = topic.instruction;
	if (hints.length > 0) {
		userPrompt += `\n最近タイムラインで見かけた言葉(今の時間帯や話題に自然になじむ場合だけ軽く触れてもよい。無理に使わなくてよい): ${hints.join('、')}`;
	}

	return { systemInstruction, userPrompt };
}

function normalizeGeminiNoteBody(
	raw: string,
	allowedEmojiCatalog?: CustomEmojiCatalog | null,
): { text: string; visibleLength: number } {
	if (allowedEmojiCatalog == null || !raw.includes(':')) {
		const text = neutralizeMfm(raw).replace(/\s+/g, ' ').trim();
		return { text, visibleLength: Array.from(text).length };
	}

	let nodes: mfm.MfmNode[];
	try {
		nodes = mfm.parse(raw);
	} catch {
		const text = neutralizeMfm(raw).replace(/\s+/g, ' ').trim();
		return { text, visibleLength: Array.from(text).length };
	}

	const parts: string[] = [];
	const visibleParts: string[] = [];
	for (const node of nodes) {
		if (node.type === 'emojiCode') {
			const entry = lookupCustomEmoji(allowedEmojiCatalog, node.props.name);
			if (entry && !entry.isSensitive) {
				parts.push(`:${entry.name}:`);
			}
		} else if (node.type === 'text') {
			const safe = neutralizeMfm(node.props.text);
			parts.push(safe);
			visibleParts.push(safe);
		} else {
			const safe = neutralizeMfm(mfm.toString([node]));
			parts.push(safe);
			visibleParts.push(safe);
		}
	}

	const text = parts.join('').replace(/\s+/g, ' ').trim();
	const visibleText = visibleParts.join('').replace(/\s+/g, ' ').trim();
	return { text, visibleLength: Array.from(visibleText).length };
}

/**
 * Gemini の出力を独り言として安全に投稿できる形に整える。
 * `allowedEmojiCatalog` が渡されたときは、カタログに実在する非センシティブな `:name:` だけを許可し、
 * 存在しない絵文字コードは除去、その他の MFM・メンション等は従来通り無害化する。
 * 文字数上限はカスタム絵文字を除いた本文の文字数で判定する。
 * 空文字や長すぎる場合は null を返す。
 */
export function sanitizeGeminiNote(
	raw: string,
	allowedEmojiCatalog?: CustomEmojiCatalog | null,
	opts?: { maxVisibleLength?: number; maxRawLength?: number },
): string | null {
	if (typeof raw !== 'string') return null;
	const maxVisible = opts?.maxVisibleLength ?? MAX_NOTE_LENGTH;
	const maxRaw = opts?.maxRawLength ?? MAX_RAW_NOTE_LENGTH;
	const { text, visibleLength } = normalizeGeminiNoteBody(raw, allowedEmojiCatalog);
	if (text.length === 0 || visibleLength === 0 || visibleLength > maxVisible || text.length > maxRaw) {
		return null;
	}
	return text;
}

export type GeminiPostJson = (url: string, apiKey: string, payload: unknown) => Promise<any>;

export const defaultPostJson: GeminiPostJson = async (url, apiKey, payload) => {
	return await got.post(url, {
		headers: {
			'x-goog-api-key': apiKey,
		},
		json: payload,
		timeout: { request: REQUEST_TIMEOUT_MS },
		parseJson: (res: string) => JSON.parse(res),
	}).json();
};

/**
 * Gemini API で独り言を1件生成する。失敗や空出力のときは null を返す。
 */
export async function generateGeminiNote(opts: {
	apiKey: string;
	model?: string;
	basePrompt?: string;
	keywords?: string[];
	recentNotes?: readonly string[];
	samePeriodRecentNotes?: readonly string[];
	recentTopicIds?: readonly string[];
	topic?: NotingTopic;
	now?: Date;
	random?: () => number;
	log?: (msg: string) => void;
	postJson?: GeminiPostJson;
	customEmojiCatalog?: CustomEmojiCatalog | null;
	customEmojiCategories?: string[];
	customEmojiIgnoredCategories?: string[];
	sudachi?: string;
	analyzeTokens?: TokenAnalyzer;
}): Promise<string | null> {
	const model = resolveGeminiModel({
		variant: 'default',
		configModel: opts.model,
	});
	const url = buildGeminiApiUrl(model);
	const now = opts.now ?? new Date();
	const period = getJstPeriod(now);
	const pickedHints = pickOptionalHintKeywords(opts.keywords, opts.random);
	const topic = opts.topic ?? pickNotingTopic({
		period,
		recentTopicIds: opts.recentTopicIds,
		random: opts.random,
	});

	let customEmojis: CustomEmojiEntry[] | undefined;
	if (opts.customEmojiCatalog != null) {
		const outputPool = filterOutputEmojis(opts.customEmojiCatalog, {
			categories: opts.customEmojiCategories,
			ignoredCategories: opts.customEmojiIgnoredCategories,
		});
		if (outputPool.length > 0) {
			const hintTerms = outputPool.length > NOTING_MAX_EMOJIS && pickedHints.length > 0
				? await extractQueryTerms(pickedHints.join(' '), {
					sudachi: opts.sudachi,
					analyzeTokens: opts.analyzeTokens,
					log: opts.log,
				})
				: [];
			const topicTerms = outputPool.length > NOTING_MAX_EMOJIS
				? (topic.emojiTerms ?? [])
				: [];
			const periodTerms = outputPool.length > NOTING_MAX_EMOJIS
				? (PERIOD_EMOJI_TERMS[period] ?? [])
				: [];
			customEmojis = pickCustomEmojisForPrompt(outputPool, [...hintTerms, ...topicTerms, ...periodTerms], {
				maxTotal: NOTING_MAX_EMOJIS,
				maxMatched: NOTING_MAX_MATCHED_EMOJIS,
				random: opts.random,
			});
		}
	}

	const { systemInstruction, userPrompt } = buildNotingPrompt({
		basePrompt: opts.basePrompt,
		now,
		pickedHints,
		recentNotes: opts.recentNotes,
		samePeriodRecentNotes: opts.samePeriodRecentNotes,
		topic,
		customEmojis,
		random: opts.random,
	});
	const payload = {
		systemInstruction: {
			role: 'system',
			parts: [{ text: systemInstruction }],
		},
		contents: [
			{
				role: 'user',
				parts: [{ text: userPrompt }],
			},
		],
		generationConfig: {
			maxOutputTokens: MAX_OUTPUT_TOKENS,
		},
	};

	const postJson = opts.postJson ?? defaultPostJson;
	try {
		const res = await postJson(url, opts.apiKey, payload);
		const candidate = res?.candidates?.[0];
		const finishReason = typeof candidate?.finishReason === 'string' ? candidate.finishReason : 'unknown';
		const parts = candidate?.content?.parts;
		if (!Array.isArray(parts)) {
			opts.log?.(`Gemini noting skipped (no_parts, finishReason=${finishReason})`);
			return null;
		}
		const text = parts
			.filter((p: any) => p?.thought !== true && typeof p?.text === 'string')
			.map((p: any) => p.text)
			.join('');
		const sanitized = sanitizeGeminiNote(text, opts.customEmojiCatalog);
		if (sanitized == null) {
			const { text: normalized, visibleLength } = normalizeGeminiNoteBody(text, opts.customEmojiCatalog);
			const reason = normalized.length === 0 || visibleLength === 0 ? 'empty' : 'too_long';
			opts.log?.(`Gemini noting skipped (${reason}, finishReason=${finishReason})`);
			return null;
		}
		return sanitized;
	} catch (err: any) {
		const status = err?.response?.statusCode;
		const detail = status != null ? `HTTP ${status}` : (err instanceof Error ? err.name : 'unknown');
		opts.log?.(`Gemini noting failed (${detail})`);
		return null;
	}
}
