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
/** カスタム絵文字を除いた本文の許容上限文字数(コードポイント数。プロンプト上は140文字以内を目安とし、少し余裕を持たせる) */
export const MAX_NOTE_LENGTH = 160;
/** カスタム絵文字コードを含めた生文字列の安全上限(UTF-16 コード単位) */
const MAX_RAW_NOTE_LENGTH = 500;
const MAX_OUTPUT_TOKENS = 1024;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_HINT_KEYWORDS = 3;
/** 最近覚えた語句として優先的に選ぶ末尾件数(getLearnedKeywords は古い順) */
const RECENT_KEYWORD_WINDOW = 20;
/** ヒント語句のうち、最近覚えた語句プールから優先して選ぶ件数 */
const RECENT_HINT_COUNT = 2;
/** 過去独り言の記憶件数(重複回避用) */
export const MAX_RECENT_NOTES = 15;
/** 直近トピックの記憶件数(連続回避用) */
export const MAX_RECENT_TOPICS = 3;
const NOTING_MAX_EMOJIS = 30;
const NOTING_MAX_MATCHED_EMOJIS = 15;

export type NotingTopic = {
	id: string;
	instruction: string;
	useHintKeyword?: boolean;
	emojiTerms?: string[];
};

export const NOTING_TOPICS: readonly NotingTopic[] = [
	{
		id: 'keyword',
		instruction: '最近見かけた言葉のヒントから1つ選び、それについての素朴な感想や連想をつぶやいてください。',
		useHintKeyword: true,
	},
	{
		id: 'daily',
		instruction: 'ちょっとした日常の出来事や、少し抜けた・ポンコツな気づきをつぶやいてください。',
		emojiTerms: ['にちじょう', 'ぽんこつ', 'わらう'],
	},
	{
		id: 'food',
		instruction: '食べてみたいもの、飲み物、おやつなど、食べ物や飲み物に関する素朴なつぶやきをしてください。',
		emojiTerms: ['ごはん', 'たべもの', 'おやつ', 'のみもの'],
	},
	{
		id: 'season',
		instruction: '今の時期らしい季節感や空気、ちょっとした風景のイメージを話してください（単なる挨拶だけにはしないでください）。',
		emojiTerms: ['きせつ', 'てんき', 'そら'],
	},
	{
		id: 'timeline',
		instruction: 'タイムラインやみんなの雰囲気を眺めていてふと思ったことをつぶやいてください。',
		emojiTerms: ['みんな', 'たのしい', 'わいわい'],
	},
	{
		id: 'wonder',
		instruction: '日常の中でふと浮かんだ素朴な疑問や、ちょっとした思いつきをつぶやいてください。',
		emojiTerms: ['はてな', 'ふしぎ', 'ひらめき'],
	},
	{
		id: 'hobby',
		instruction: '最近気になっていることや、いつかやってみたい小さなことをつぶやいてください。',
		emojiTerms: ['たのしみ', 'わくわく', 'しゅみ'],
	},
	{
		id: 'care',
		instruction: 'みんながほっとできるような、さりげないひと言をつぶやいてください（定番の時間帯挨拶だけにはしないでください）。',
		emojiTerms: ['おつかれ', 'やすむ', 'ほっと'],
	},
];

const PERIOD_EMOJI_TERMS: Record<string, string[]> = {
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
 * 直近で使ったトピックを避けつつ、今回の独り言の切り口を1つ選ぶ。
 * ヒント語句が無いときは useHintKeyword のトピックを除外する。
 */
export function pickNotingTopic(opts: {
	recentTopicIds?: readonly string[];
	hasHints?: boolean;
	random?: () => number;
} = {}): NotingTopic {
	const random = opts.random ?? Math.random;
	const basePool = opts.hasHints === false
		? NOTING_TOPICS.filter(t => !t.useHintKeyword)
		: [...NOTING_TOPICS];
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
export function getJstPeriod(now: Date): '朝' | '昼' | '夕方' | '夜' | '深夜' {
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

function sanitizeRecentNoteForPrompt(note: string): string {
	return note
		.replace(/\p{Cc}/gu, ' ')
		.replace(/[<>]/g, c => (c === '<' ? '＜' : '＞'))
		.replace(/\s+/g, ' ')
		.trim();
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
	topic?: NotingTopic;
	customEmojis?: CustomEmojiEntry[];
	random?: () => number;
}): { systemInstruction: string; userPrompt: string } {
	const base = opts.basePrompt?.trim() || DEFAULT_BASE_PROMPT;
	const now = opts.now ?? new Date();
	const jstContext = formatJstContext(now);
	const hasCustomEmojis = (opts.customEmojis?.length ?? 0) > 0;

	let systemInstruction =
		`${base}\n` +
		`現在日時は ${jstContext} です。日時は参考情報であり、毎回時間帯の挨拶や時刻に触れる必要はありません。\n` +
		'これからタイムラインに投稿する、誰にも宛てていない独り言を1つだけ書いてください。' +
		(hasCustomEmojis
			? '1〜3文、140文字以内(カスタム絵文字は文字数に含めない)の自然なプレーンテキストにし、メンション(@)、ハッシュタグ(#)、URL、Markdown、カスタム絵文字以外のMFM、箇条書き、前置きや説明は付けないでください。'
			: '1〜3文、140文字以内の自然なプレーンテキストにし、メンション(@)、ハッシュタグ(#)、URL、Markdown、MFM、箇条書き、前置きや説明は付けないでください。');

	if (hasCustomEmojis) {
		const emojiSection = formatCustomEmojiPromptSection(opts.customEmojis!, { maxPerReply: 2 });
		if (emojiSection.length > 0) {
			systemInstruction += '\n' + emojiSection;
		}
	}

	const recentNotes = (opts.recentNotes ?? [])
		.map(sanitizeRecentNoteForPrompt)
		.filter(n => n.length > 0)
		.slice(-MAX_RECENT_NOTES);
	if (recentNotes.length > 0) {
		systemInstruction +=
			'\n直近のあなたの独り言一覧(これらと同じ話題・似た内容・同じ書き出しや締め方は避けて、違う話題にしてください):\n' +
			'<recent_notes>\n' +
			recentNotes.map(n => `- ${n}`).join('\n') +
			'\n</recent_notes>';
	}

	const hints = opts.pickedHints ?? pickHintKeywords(opts.keywords ?? [], MAX_HINT_KEYWORDS, opts.random);
	const requestedTopic = opts.topic;
	const topic = requestedTopic && !(requestedTopic.useHintKeyword && hints.length === 0)
		? requestedTopic
		: pickNotingTopic({ hasHints: hints.length > 0, random: opts.random });
	let userPrompt = topic.instruction;
	if (hints.length > 0) {
		if (topic.useHintKeyword) {
			userPrompt += `\n最近見かけた言葉のヒント(この中から1つ使う): ${hints.join('、')}`;
		} else {
			userPrompt += `\n最近見かけた言葉のヒント(気が向いたら使ってもよい): ${hints.join('、')}`;
		}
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
export function sanitizeGeminiNote(raw: string, allowedEmojiCatalog?: CustomEmojiCatalog | null): string | null {
	if (typeof raw !== 'string') return null;
	const { text, visibleLength } = normalizeGeminiNoteBody(raw, allowedEmojiCatalog);
	if (text.length === 0 || visibleLength === 0 || visibleLength > MAX_NOTE_LENGTH || text.length > MAX_RAW_NOTE_LENGTH) {
		return null;
	}
	return text;
}

export type GeminiPostJson = (url: string, apiKey: string, payload: unknown) => Promise<any>;

const defaultPostJson: GeminiPostJson = async (url, apiKey, payload) => {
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
	const pickedHints = pickHintKeywords(opts.keywords ?? [], MAX_HINT_KEYWORDS, opts.random);
	const topic = opts.topic ?? pickNotingTopic({
		recentTopicIds: opts.recentTopicIds,
		hasHints: pickedHints.length > 0,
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
				? (PERIOD_EMOJI_TERMS[getJstPeriod(now)] ?? [])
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
