import { ALLOWED_PERMISSIONS } from './token-check.js';

export const MIAUTH_APP_NAME = '藍(マスターの表示名の変更)';
export const MIAUTH_TIMEOUT = 10 * 60 * 1000;
export const MIAUTH_POLL_INTERVAL = 5 * 1000;

export function miauthUrl(host: string, session: string): string {
	const params = new URLSearchParams({ name: MIAUTH_APP_NAME, permission: ALLOWED_PERMISSIONS.join(',') });
	return `${host.replace(/\/$/, '')}/miauth/${session}?${params.toString()}`;
}

export interface MiAuthResult {
	readonly token: string;
	readonly user: { readonly id: string; readonly username: string; readonly host?: string | null | undefined };
}

export async function checkMiAuth(
	post: (endpoint: string) => Promise<unknown>,
	session: string,
): Promise<MiAuthResult | null> {
	const res = (await post(`miauth/${session}/check`)) as {
		ok?: unknown;
		token?: unknown;
		user?: { id: string; username: string; host?: string | null } | null;
	} | null;
	if (res?.ok !== true || typeof res.token !== 'string' || res.user == null) return null;
	return { token: res.token, user: res.user };
}
