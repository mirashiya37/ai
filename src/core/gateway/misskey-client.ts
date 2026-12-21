export class MisskeyApiError extends Error {
	public readonly status: number;
	public readonly endpoint: string;
	public readonly responseBody: unknown;

	constructor(status: number, endpoint: string, responseBody: unknown) {
		super(`Misskey API error: ${endpoint} returned HTTP ${status}`);
		this.name = 'MisskeyApiError';
		this.status = status;
		this.endpoint = endpoint;
		this.responseBody = responseBody;
	}
}

export interface UploadFileMeta {
	filename: string;
	contentType: string;
}

export interface MisskeyClientOptions {
	apiUrl: string;
	token: string;
	timeoutMs?: number | undefined;
	fetchFn?: typeof fetch | undefined;
}

export interface RetryOptions {
	retries?: number | undefined;
	baseDelayMs?: number | undefined;
	sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 標準 fetch / FormData ベースの型付き Misskey REST API クライアント。
 * トークンをエラーメッセージへ絶対に含めない。
 */
export class MisskeyClient {
	private readonly apiUrl: string;
	private readonly token: string;
	private readonly timeoutMs: number;
	private readonly fetchFn: typeof fetch;

	constructor(options: MisskeyClientOptions) {
		this.apiUrl = options.apiUrl.replace(/\/+$/, '');
		this.token = options.token;
		this.timeoutMs = options.timeoutMs ?? 30_000;
		this.fetchFn = options.fetchFn ?? fetch;
	}

	async api<T = unknown>(endpoint: string, params: Record<string, unknown> = {}): Promise<T> {
		const cleanEndpoint = endpoint.replace(/^\/+/, '');
		const url = `${this.apiUrl}/${cleanEndpoint}`;
		const res = await this.fetchFn(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ...params, i: this.token }),
			signal: AbortSignal.timeout(this.timeoutMs),
		});

		const text = await res.text();
		let parsed: unknown = undefined;
		if (text.length > 0) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = text;
			}
		}

		if (!res.ok) {
			throw new MisskeyApiError(res.status, cleanEndpoint, parsed);
		}
		return parsed as T;
	}

	async upload<T = unknown>(file: Buffer | Uint8Array, meta: UploadFileMeta): Promise<T> {
		const url = `${this.apiUrl}/drive/files/create`;
		const form = new FormData();
		form.append('i', this.token);
		const bytes = new Uint8Array(file.buffer, file.byteOffset, file.byteLength);
		form.append('file', new Blob([new Uint8Array(bytes)], { type: meta.contentType }), meta.filename);

		const res = await this.fetchFn(url, {
			method: 'POST',
			body: form,
			signal: AbortSignal.timeout(this.timeoutMs),
		});

		const text = await res.text();
		let parsed: unknown = undefined;
		if (text.length > 0) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = text;
			}
		}

		if (!res.ok) {
			throw new MisskeyApiError(res.status, 'drive/files/create', parsed);
		}
		return parsed as T;
	}

	/**
	 * 指数バックオフ付きで API を呼び出す(起動時の /i 取得など冪等なエンドポイント専用)。
	 * 4xx クライアントエラー(429 除く)やタイムアウト時は再試行せず即時エラーにする。
	 */
	async apiWithRetry<T = unknown>(
		endpoint: string,
		params: Record<string, unknown> = {},
		retryOptions: RetryOptions = {},
	): Promise<T> {
		const retries = retryOptions.retries ?? 3;
		const baseDelayMs = retryOptions.baseDelayMs ?? 1_000;
		const sleepFn = retryOptions.sleepFn ?? defaultSleep;

		let lastError: unknown;
		for (let attempt = 0; attempt <= retries; attempt++) {
			try {
				return await this.api<T>(endpoint, params);
			} catch (err) {
				lastError = err;
				const retryable = isRetryableError(err);
				if (!retryable || attempt >= retries) {
					throw err;
				}
				await sleepFn(baseDelayMs * Math.pow(2, attempt));
			}
		}
		throw lastError;
	}
}

function isRetryableError(err: unknown): boolean {
	if (err instanceof MisskeyApiError) {
		return err.status === 429 || err.status >= 500;
	}
	if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
		return false;
	}
	return true;
}
