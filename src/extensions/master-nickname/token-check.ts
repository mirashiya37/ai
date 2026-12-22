import { DEFAULT_LABEL } from '../talk-ext/master-nickname-talk.js';

/** 表示名の変更で使う権限。これ以外の権限が1つでもあれば使わない */
export const ALLOWED_PERMISSIONS = ['read:account', 'write:account'] as const;

const DENIED_CODES = [
	'PERMISSION_DENIED',
	'ROLE_PERMISSION_DENIED',
	'ACCESS_DENIED',
	'CREDENTIAL_REQUIRED',
	'YOUR_ACCOUNT_SUSPENDED',
	'YOUR_ACCOUNT_MOVED',
];

const UNKNOWN_CODES = ['RATE_LIMIT_EXCEEDED', 'AUTHENTICATION_FAILED', 'INTERNAL_ERROR'];

export type ApiCall = (endpoint: string, params: Record<string, unknown>) => Promise<unknown>;

export function apiErrorCode(err: unknown): string | null {
	if (err == null || typeof err !== 'object') return null;
	const resp = (err as { response?: { body?: unknown } }).response;
	let body = resp?.body ?? (err as { body?: unknown }).body;
	if (typeof body === 'string') {
		try {
			body = JSON.parse(body);
		} catch {
			return null;
		}
	}
	if (body && typeof body === 'object' && 'error' in body) {
		const code = (body as { error?: { code?: unknown } }).error?.code;
		return typeof code === 'string' ? code : null;
	}
	return null;
}

export interface Probe {
	readonly permission: string;
	readonly endpoint: string;
	readonly params: Record<string, unknown>;
	readonly mode: 'invalid' | 'read';
}

interface Operation {
	description?: string | undefined;
	requestBody?: { content?: { 'application/json'?: { schema?: unknown } } } | undefined;
}

function pickTypedProperty(schema: unknown): string | null {
	if (!schema || typeof schema !== 'object') return null;
	const properties = (schema as { properties?: Record<string, { type?: unknown }> }).properties ?? {};
	for (const [name, property] of Object.entries(properties)) {
		const rawType = property?.type;
		const types = Array.isArray(rawType) ? rawType : [rawType];
		if (types.length > 0 && types.every((t) => typeof t === 'string' && t !== 'object')) {
			return name;
		}
	}
	return null;
}

export function buildProbes(
	spec: unknown,
	allowed: readonly string[] = ALLOWED_PERMISSIONS,
): { probes: Probe[]; unprobeable: string[] } {
	const paths =
		spec && typeof spec === 'object' && 'paths' in spec && spec.paths && typeof spec.paths === 'object'
			? (spec.paths as Record<string, { post?: Operation }>)
			: {};
	const byPermission = new Map<string, Array<{ endpoint: string; operation: Operation }>>();

	for (const [p, item] of Object.entries(paths)) {
		const operation = item?.post;
		const permission = operation?.description?.match(/\*\*Permission\*\*: \*([\w:-]+)\*/)?.[1];
		if (operation == null || permission == null || allowed.includes(permission)) continue;
		const list = byPermission.get(permission) ?? [];
		list.push({ endpoint: p.replace(/^\//, ''), operation });
		byPermission.set(permission, list);
	}

	const probes: Probe[] = [];
	const unprobeable: string[] = [];
	for (const [permission, endpoints] of [...byPermission].sort(([a], [b]) => a.localeCompare(b))) {
		let probe: Probe | null = null;
		for (const { endpoint, operation } of endpoints) {
			const property = pickTypedProperty(operation.requestBody?.content?.['application/json']?.schema);
			if (property != null) {
				probe = { permission, endpoint, params: { [property]: { invalid: true } }, mode: 'invalid' };
				break;
			}
		}
		if (probe == null && permission.startsWith('read:') && endpoints[0]) {
			probe = { permission, endpoint: endpoints[0].endpoint, params: {}, mode: 'read' };
		}
		if (probe != null) probes.push(probe);
		else unprobeable.push(permission);
	}
	return { probes, unprobeable };
}

export async function runProbe(
	call: ApiCall,
	probe: Pick<Probe, 'endpoint' | 'params'>,
): Promise<'granted' | 'denied' | 'unknown'> {
	try {
		await call(probe.endpoint, probe.params);
		return 'granted';
	} catch (err) {
		const code = apiErrorCode(err);
		if (code == null || UNKNOWN_CODES.includes(code)) return 'unknown';
		if (DENIED_CODES.includes(code)) return 'denied';
		return 'granted';
	}
}

function summarize(permissions: readonly string[], max = 5): string {
	return permissions.length <= max
		? permissions.join(', ')
		: `${permissions.slice(0, max).join(', ')} ほか${permissions.length - max}個`;
}

export type TokenCheckResult =
	| {
			readonly ok: true;
			readonly user: { readonly id: string; readonly username: string; readonly name: string | null };
			readonly unprobeable: readonly string[];
	  }
	| { readonly ok: false; readonly problems: readonly string[]; readonly unprobeable: readonly string[] };

export async function checkToken(
	call: ApiCall,
	fetchSpec: () => Promise<unknown>,
	master: string,
	label = DEFAULT_LABEL,
): Promise<TokenCheckResult> {
	const problems: string[] = [];

	let user: { id?: string; username?: string; name?: string | null; host?: string | null } | undefined;
	try {
		user = (await call('i', {})) as typeof user;
	} catch (err) {
		return {
			ok: false,
			problems: [`アカウントを読めません(${apiErrorCode(err) ?? '通信の失敗'})`],
			unprobeable: [],
		};
	}
	if (user?.username?.toLowerCase() !== master.toLowerCase() || user?.host != null) {
		return {
			ok: false,
			problems: [`${label}(@${master})のトークンではありません(@${user?.username})`],
			unprobeable: [],
		};
	}

	if ((await runProbe(call, { endpoint: 'i/apps', params: {} })) !== 'denied') {
		problems.push('ブラウザのログインのトークンです(すべての権限を持っています)');
	}

	if ((await runProbe(call, { endpoint: 'i/update', params: { name: { invalid: true } } })) !== 'granted') {
		problems.push('write:account(アカウントの情報を変える権限)がありません');
	}

	let spec: unknown;
	try {
		spec = await fetchSpec();
	} catch {
		problems.push('権限の一覧(/api.json)が取れません');
		return { ok: false, problems, unprobeable: [] };
	}

	const { probes, unprobeable } = buildProbes(spec);
	if (probes.length === 0) {
		problems.push('権限の一覧(/api.json)から、調べる API が見つかりません');
	}
	const extra: string[] = [];
	const unknown: string[] = [];
	for (const probe of probes) {
		const result = await runProbe(call, probe);
		if (result === 'granted') extra.push(probe.permission);
		if (result === 'unknown') unknown.push(probe.permission);
	}
	if (extra.length > 0) problems.push(`要らない権限があります: ${summarize(extra)}`);
	if (unknown.length > 0) problems.push(`確かめられなかった権限があります: ${unknown.join(', ')}`);

	return problems.length === 0
		? { ok: true, user: { id: user.id ?? '', username: user.username ?? '', name: user.name ?? null }, unprobeable }
		: { ok: false, problems, unprobeable };
}
