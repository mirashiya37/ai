export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_PRO_MODEL = 'gemini-3.8-flash';

const MODEL_NAME_RE = /^[a-zA-Z0-9._-]+$/;

/**
 * モデル ID を正規化する。空や不正な文字を含む場合は既定値に戻す。
 */
export function normalizeGeminiModel(model: string | undefined, fallback: string): string {
	if (typeof model !== 'string') return fallback;
	const trimmed = model.trim();
	if (trimmed.length === 0 || !MODEL_NAME_RE.test(trimmed)) return fallback;
	return trimmed;
}

/**
 * 用途(default / flash / pro)と config の上書き設定から Gemini のモデル ID を決める。
 */
export function resolveGeminiModel(opts: {
	readonly variant: 'default' | 'flash' | 'pro';
	readonly configModel?: string | undefined;
	readonly configProModel?: string | undefined;
}): string {
	if (opts.variant === 'pro') {
		return normalizeGeminiModel(opts.configProModel, DEFAULT_GEMINI_PRO_MODEL);
	}
	return normalizeGeminiModel(opts.configModel, DEFAULT_GEMINI_MODEL);
}

/**
 * ローカルサーバーのユーザーかどうかを判定する。
 * Misskey ではローカルユーザーの host は null(または未設定)。
 */
export function isLocalUser(user: { readonly host?: string | null | undefined } | null | undefined): boolean {
	return user != null && user.host == null;
}
