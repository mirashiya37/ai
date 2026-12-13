import got from 'got';
import { buildGeminiApiUrl, resolveGeminiModel } from '@/modules/aichat/gemini-model.js';
import { neutralizeMfm } from '@/utils/neutralize-mfm.js';

export const DEFAULT_GEMINI_NOTE_RATE = 0.2;
const MAX_NOTE_LENGTH = 200;
const MAX_OUTPUT_TOKENS = 1024;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_HINT_KEYWORDS = 3;

const DEFAULT_BASE_PROMPT =
	'あなたはMisskeyの看板娘の女の子AI「藍」です。丁寧で親しみやすい口調(「〜ですよ」「〜ですね」「〜かな？」など。堅すぎる「ございます」は使わない)で、一人称は「私」です。';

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
 * 学習済み語句から、プロンプトに渡すヒントを最大 count 件ランダムに選ぶ。
 */
export function pickHintKeywords(keywords: string[], count = MAX_HINT_KEYWORDS, random: () => number = Math.random): string[] {
	if (keywords.length === 0 || count <= 0) return [];
	const pool = [...keywords];
	const picked: string[] = [];
	const limit = Math.min(count, pool.length);
	for (let i = 0; i < limit; i++) {
		const idx = Math.floor(random() * pool.length);
		picked.push(pool.splice(idx, 1)[0]);
	}
	return picked;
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
	const hour = Number(now.toLocaleString('en-US', {
		timeZone: 'Asia/Tokyo',
		hour: '2-digit',
		hour12: false,
	})) % 24;
	let period = '夜';
	if (hour >= 5 && hour < 11) period = '朝';
	else if (hour >= 11 && hour < 16) period = '昼';
	else if (hour >= 16 && hour < 19) period = '夕方';
	else if (hour >= 0 && hour < 5) period = '深夜';
	return `${jstStr}（${period}）`;
}

/**
 * Gemini 独り言用のシステム指示とユーザープロンプトを組み立てる。
 */
export function buildNotingPrompt(opts: {
	basePrompt?: string;
	now?: Date;
	keywords?: string[];
	random?: () => number;
}): { systemInstruction: string; userPrompt: string } {
	const base = opts.basePrompt?.trim() || DEFAULT_BASE_PROMPT;
	const now = opts.now ?? new Date();
	const jstContext = formatJstContext(now);

	const systemInstruction =
		`${base}\n` +
		`現在日時は ${jstContext} です。\n` +
		'これからタイムラインに投稿する、誰にも宛てていない短い独り言を1つだけ書いてください。' +
		'1〜2文、80文字以内の自然なプレーンテキストにし、メンション(@)、ハッシュタグ(#)、URL、Markdown、MFM、箇条書き、前置きや説明は付けないでください。';

	const hints = pickHintKeywords(opts.keywords ?? [], MAX_HINT_KEYWORDS, opts.random);
	const userPrompt = hints.length > 0
		? `今の時間帯や気分に合わせて、藍らしい独り言を1つつぶやいてください。最近見かけた言葉のヒント(使っても使わなくてもよい): ${hints.join('、')}`
		: '今の時間帯や気分に合わせて、藍らしい独り言を1つつぶやいてください。';

	return { systemInstruction, userPrompt };
}

/**
 * Gemini の出力を独り言として安全に投稿できる形に整える。
 * 空文字や長すぎる場合は null を返す。
 */
export function sanitizeGeminiNote(raw: string): string | null {
	if (typeof raw !== 'string') return null;
	const neutralized = neutralizeMfm(raw).replace(/\s+/g, ' ').trim();
	if (neutralized.length === 0 || neutralized.length > MAX_NOTE_LENGTH) return null;
	return neutralized;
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
	now?: Date;
	random?: () => number;
	log?: (msg: string) => void;
	postJson?: GeminiPostJson;
}): Promise<string | null> {
	const model = resolveGeminiModel({
		variant: 'default',
		configModel: opts.model,
	});
	const url = buildGeminiApiUrl(model);
	const { systemInstruction, userPrompt } = buildNotingPrompt({
		basePrompt: opts.basePrompt,
		now: opts.now,
		keywords: opts.keywords,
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
		const sanitized = sanitizeGeminiNote(text);
		if (sanitized == null) {
			const normalized = neutralizeMfm(text).replace(/\s+/g, ' ').trim();
			const reason = normalized.length === 0 ? 'empty' : 'too_long';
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
