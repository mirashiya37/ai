export class LlmApiError extends Error {
	public readonly status: number;
	public readonly model: string;

	constructor(status: number, model: string, detail?: string) {
		super(`Gemini API error (model=${model}, status=${status})${detail ? `: ${detail}` : ''}`);
		this.name = 'LlmApiError';
		this.status = status;
		this.model = model;
	}
}

export interface GeminiPart {
	text?: string | undefined;
	thought?: boolean | undefined;
	inlineData?: { mimeType: string; data: string } | undefined;
	fileData?: { mimeType: string; fileUri: string } | undefined;
}

export interface GeminiContent {
	role: 'user' | 'model';
	parts: GeminiPart[];
}

export interface GeminiGenerateRequest {
	apiKey: string;
	model: string;
	contents: GeminiContent[];
	systemInstruction?: { role?: string; parts: Array<{ text: string }> } | undefined;
	tools?: unknown[] | undefined;
	generationConfig?: Record<string, unknown> | undefined;
	timeoutMs?: number | undefined;
}

export interface GeminiGenerateResponse {
	text: string;
	finishReason?: string | undefined;
	raw: unknown;
}

export interface LlmServiceOptions {
	baseUrl?: string | undefined;
	defaultTimeoutMs?: number | undefined;
	fetchFn?: typeof fetch | undefined;
}

const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Gemini API 共通クライアント。
 * - API キーは x-goog-api-key ヘッダーで送信し、URL やエラーメッセージには一切出力しない。
 * - thought パートを除外してテキストを結合して返す。
 */
export class LlmService {
	private readonly baseUrl: string;
	private readonly defaultTimeoutMs: number;
	private readonly fetchFn: typeof fetch;

	constructor(options: LlmServiceOptions = {}) {
		this.baseUrl = (options.baseUrl ?? DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, '');
		this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000;
		this.fetchFn = options.fetchFn ?? fetch;
	}

	async generateContent(req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> {
		const url = `${this.baseUrl}/${encodeURIComponent(req.model)}:generateContent`;
		const body: Record<string, unknown> = {
			contents: req.contents,
		};
		if (req.systemInstruction) body.systemInstruction = req.systemInstruction;
		if (req.tools) body.tools = req.tools;
		if (req.generationConfig) body.generationConfig = req.generationConfig;

		const res = await this.fetchFn(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-goog-api-key': req.apiKey,
			},
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(req.timeoutMs ?? this.defaultTimeoutMs),
		});

		const rawText = await res.text();
		let parsed: unknown = undefined;
		if (rawText.length > 0) {
			try {
				parsed = JSON.parse(rawText);
			} catch {
				parsed = undefined;
			}
		}

		if (!res.ok) {
			// API キーを含む可能性のあるレスポンス生文は出さず、ステータスとコードのみ
			const apiMessage =
				parsed &&
				typeof parsed === 'object' &&
				'error' in parsed &&
				parsed.error &&
				typeof parsed.error === 'object' &&
				'status' in parsed.error &&
				typeof parsed.error.status === 'string'
					? parsed.error.status
					: undefined;
			throw new LlmApiError(res.status, req.model, apiMessage);
		}

		const text = extractGeminiText(parsed);
		const finishReason = extractGeminiFinishReason(parsed);
		return { text, finishReason, raw: parsed };
	}
}

export function extractGeminiFinishReason(response: unknown): string | undefined {
	if (!response || typeof response !== 'object') return undefined;
	const candidates = (response as { candidates?: unknown }).candidates;
	if (!Array.isArray(candidates) || candidates.length === 0) return undefined;
	const first = candidates[0] as { finishReason?: unknown } | undefined;
	return typeof first?.finishReason === 'string' ? first.finishReason : undefined;
}

export function extractGeminiText(response: unknown): string {
	if (!response || typeof response !== 'object') return '';
	const candidates = (response as { candidates?: unknown }).candidates;
	if (!Array.isArray(candidates) || candidates.length === 0) return '';
	const first = candidates[0] as { content?: { parts?: unknown } } | undefined;
	const parts = first?.content?.parts;
	if (!Array.isArray(parts)) return '';

	return parts
		.filter((p): p is { text: string; thought?: boolean } => {
			return (
				p !== null &&
				typeof p === 'object' &&
				typeof (p as { text?: unknown }).text === 'string' &&
				(p as { thought?: unknown }).thought !== true
			);
		})
		.map((p) => p.text)
		.join('');
}
