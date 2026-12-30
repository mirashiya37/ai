import * as mfm from 'mfm-js';
import {
	filterOutputEmojis,
	lookupCustomEmoji,
	neutralizeMfm,
	type CustomEmojiCatalog,
	type CustomEmojiEntry,
	type LlmService,
} from '../../core/index.js';
import { choosePool } from '../../builtin/runtime/index.js';
import {
	extractQueryTerms,
	filterCatalogForOutput,
	formatCustomEmojiPromptSection,
	pickCustomEmojisForPrompt,
	type TokenizeLike,
} from './custom-emojis-prompt.js';
import { resolveGeminiModel } from './gemini-model.js';

export const DEFAULT_GEMINI_NOTE_RATE = 0.3;
export const MAX_NOTE_LENGTH = 100;
const MAX_RAW_NOTE_LENGTH = 500;
const MAX_OUTPUT_TOKENS = 1024;
const REQUEST_TIMEOUT_MS = 15000;
export const KEYWORD_HINT_RATE = 0.25;
const MAX_HINT_KEYWORDS = 2;
const RECENT_KEYWORD_WINDOW = 20;
const RECENT_HINT_COUNT = 1;
export const MAX_RECENT_NOTES = 15;
export const MAX_RECENT_NOTES_PER_PERIOD = 8;
export const MAX_RECENT_TOPICS = 2;
const NOTING_MAX_EMOJIS = 30;
const NOTING_MAX_MATCHED_EMOJIS = 15;

export type JstPeriod = '朝' | '昼' | '夕方' | '夜' | '深夜';

export interface NotingTopic {
	readonly id: string;
	readonly instruction: string;
	readonly emojiTerms?: readonly string[] | undefined;
}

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

const PERIOD_EMOJI_TERMS: Readonly<Record<JstPeriod, readonly string[]>> = {
	'朝': ['あさ', 'おはよう'],
	'昼': ['ひる', 'おひる', 'ごはん'],
	'夕方': ['ゆうがた', 'おつかれ'],
	'夜': ['よる', 'こんばんは'],
	'深夜': ['しんや', 'よふかし', 'ねむい', 'おやすみ'],
};

const DEFAULT_BASE_PROMPT =
	'あなたはMisskeyの看板娘の女の子AI「藍」です。丁寧で親しみやすい口調(「〜ですよ」「〜ですね」「〜かな？」など。堅すぎる「ございます」は使わない)で、一人称は「私」です。';

/** 独り言テンプレートを学習語句枠の確率で選ぶ */
export function pickNote<T>(
	fixedNotes: readonly T[],
	keywordNotes: readonly T[],
	keywordRate: number,
	random: () => number = Math.random,
): T {
	const pool = choosePool(keywordNotes, fixedNotes, keywordRate, random);
	return pool[Math.floor(random() * pool.length)]!;
}

export function appendRecentHistory(history: readonly string[], item: string, limit: number): string[] {
	if (limit <= 0) return [];
	const trimmed = item.trim();
	if (trimmed.length === 0) return history.slice(-limit);
	return [...history, trimmed].slice(-limit);
}

export function pickNotingTopic(opts: {
	readonly period?: JstPeriod | undefined;
	readonly now?: Date | undefined;
	readonly recentTopicIds?: readonly string[] | undefined;
	readonly random?: (() => number) | undefined;
} = {}): NotingTopic {
	const random = opts.random ?? Math.random;
	const period = opts.period ?? getJstPeriod(opts.now ?? new Date());
	const basePool = [...NOTING_TOPICS_BY_PERIOD[period], ...NOTING_COMMON_TOPICS];
	const recentSet = new Set((opts.recentTopicIds ?? []).slice(-MAX_RECENT_TOPICS));
	const filtered = basePool.filter((t) => !recentSet.has(t.id));
	const pool = filtered.length > 0 ? filtered : basePool;
	return pool[Math.floor(random() * pool.length)]!;
}

export function normalizeGeminiNoteRate(rate: unknown): number {
	if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1) {
		return DEFAULT_GEMINI_NOTE_RATE;
	}
	return rate;
}

export function pickHintKeywords(
	keywords: readonly string[],
	count: number = MAX_HINT_KEYWORDS,
	random: () => number = Math.random,
): string[] {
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
			picked.push(recentPool.splice(idx, 1)[0]!);
		}

		const restPool = [...olderPool, ...recentPool];
		while (picked.length < limit && restPool.length > 0) {
			const idx = Math.floor(random() * restPool.length);
			picked.push(restPool.splice(idx, 1)[0]!);
		}
		return picked;
	}

	const pool = [...keywords];
	for (let i = 0; i < limit; i++) {
		const idx = Math.floor(random() * pool.length);
		picked.push(pool.splice(idx, 1)[0]!);
	}
	return picked;
}

export function getJstPeriod(now: Date): JstPeriod {
	const hour =
		Number(
			now.toLocaleString('en-US', {
				timeZone: 'Asia/Tokyo',
				hour: '2-digit',
				hour12: false,
			}),
		) % 24;
	if (hour >= 5 && hour < 11) return '朝';
	if (hour >= 11 && hour < 16) return '昼';
	if (hour >= 16 && hour < 19) return '夕方';
	if (hour >= 0 && hour < 5) return '深夜';
	return '夜';
}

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
		.replace(/[<>]/g, (c) => (c === '<' ? '＜' : '＞'))
		.replace(/\s+/g, ' ')
		.trim();
}

export function mergeRecentNotesForPrompt(
	recentNotes?: readonly string[],
	samePeriodRecentNotes?: readonly string[],
): string[] {
	const recent = (recentNotes ?? [])
		.map(sanitizeRecentNoteForPrompt)
		.filter((n) => n.length > 0)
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

function pickOptionalHintKeywords(
	keywords: readonly string[] | undefined,
	random: () => number = Math.random,
): string[] {
	if (!keywords || keywords.length === 0) return [];
	if (random() >= KEYWORD_HINT_RATE) return [];
	return pickHintKeywords(keywords, MAX_HINT_KEYWORDS, random);
}

export function buildNotingPrompt(opts: {
	readonly basePrompt?: string | undefined;
	readonly now?: Date | undefined;
	readonly keywords?: readonly string[] | undefined;
	readonly pickedHints?: readonly string[] | undefined;
	readonly recentNotes?: readonly string[] | undefined;
	readonly samePeriodRecentNotes?: readonly string[] | undefined;
	readonly topic?: NotingTopic | undefined;
	readonly customEmojis?: readonly CustomEmojiEntry[] | undefined;
	readonly random?: (() => number) | undefined;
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
			mergedRecentNotes.map((n) => `- ${n}`).join('\n') +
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
	const walk = (list: mfm.MfmNode[]): void => {
		for (const node of list) {
			if (node.type === 'emojiCode') {
				const entry = lookupCustomEmoji(allowedEmojiCatalog, node.props.name);
				if (entry && !entry.isSensitive) {
					parts.push(`:${entry.name}:`);
				}
			} else if (node.type === 'text') {
				const safe = neutralizeMfm(node.props.text);
				parts.push(safe);
				visibleParts.push(safe);
			} else if ('children' in node && Array.isArray(node.children)) {
				walk(node.children);
			} else {
				const safe = neutralizeMfm(mfm.toString([node]));
				parts.push(safe);
				visibleParts.push(safe);
			}
		}
	};
	walk(nodes);

	const text = parts.join('').replace(/\s+/g, ' ').trim();
	const visibleText = visibleParts.join('').replace(/\s+/g, ' ').trim();
	return { text, visibleLength: Array.from(visibleText).length };
}

/**
 * Gemini の出力を独り言として安全に投稿できる形に整える。
 */
export function sanitizeGeminiNote(
	raw: string,
	allowedEmojiCatalog?: CustomEmojiCatalog | null,
	opts?: { readonly maxVisibleLength?: number | undefined; readonly maxRawLength?: number | undefined },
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

/**
 * LlmService を使って Gemini 独り言を1件生成する。失敗や空出力のときは null を返す。
 */
export async function generateGeminiNote(opts: {
	readonly llm: Pick<LlmService, 'generateContent'>;
	readonly apiKey: string;
	readonly model?: string | undefined;
	readonly basePrompt?: string | undefined;
	readonly keywords?: readonly string[] | undefined;
	readonly recentNotes?: readonly string[] | undefined;
	readonly samePeriodRecentNotes?: readonly string[] | undefined;
	readonly recentTopicIds?: readonly string[] | undefined;
	readonly topic?: NotingTopic | undefined;
	readonly now?: Date | undefined;
	readonly random?: (() => number) | undefined;
	readonly log?: ((msg: string) => void) | undefined;
	readonly customEmojiCatalog?: CustomEmojiCatalog | null | undefined;
	readonly customEmojiCategories?: readonly string[] | undefined;
	readonly customEmojiIgnoredCategories?: readonly string[] | undefined;
	readonly morph?: TokenizeLike | undefined;
}): Promise<string | null> {
	const model = resolveGeminiModel({
		variant: 'default',
		configModel: opts.model,
	});
	const now = opts.now ?? new Date();
	const period = getJstPeriod(now);
	const pickedHints = pickOptionalHintKeywords(opts.keywords, opts.random);
	const topic =
		opts.topic ??
		pickNotingTopic({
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
			const hintTerms =
				outputPool.length > NOTING_MAX_EMOJIS && pickedHints.length > 0
					? await extractQueryTerms(pickedHints.join(' '), opts.morph, opts.log)
					: [];
			const topicTerms = outputPool.length > NOTING_MAX_EMOJIS ? (topic.emojiTerms ?? []) : [];
			const periodTerms = outputPool.length > NOTING_MAX_EMOJIS ? (PERIOD_EMOJI_TERMS[period] ?? []) : [];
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

	try {
		const res = await opts.llm.generateContent({
			apiKey: opts.apiKey,
			model,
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
			timeoutMs: REQUEST_TIMEOUT_MS,
		});

		const outputCatalog =
			opts.customEmojiCatalog != null
				? filterCatalogForOutput(opts.customEmojiCatalog, {
						categories: opts.customEmojiCategories,
						ignoredCategories: opts.customEmojiIgnoredCategories,
					})
				: null;
		const sanitized = sanitizeGeminiNote(res.text, outputCatalog);
		if (sanitized == null) {
			const { text: normalized, visibleLength } = normalizeGeminiNoteBody(res.text, outputCatalog);
			const reason = normalized.length === 0 || visibleLength === 0 ? 'empty' : 'too_long';
			opts.log?.(`Gemini noting skipped (${reason}, finishReason=${res.finishReason ?? 'unknown'})`);
			return null;
		}
		return sanitized;
	} catch (err) {
		opts.log?.(`Gemini noting failed (${err instanceof Error ? err.message : 'unknown'})`);
		return null;
	}
}
