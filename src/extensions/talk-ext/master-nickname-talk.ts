import { neutralizeMfm } from '../../core/index.js';

export type MasterNicknameNotify = 'off' | 'mention' | 'chat';
export type MasterNicknameMentionVisibility = 'public' | 'home' | 'specified';

export interface MasterNicknameSettings {
	readonly username: string;
	readonly names: readonly string[];
	readonly notify: MasterNicknameNotify;
	readonly mentionVisibility: MasterNicknameMentionVisibility;
	readonly updateName: boolean;
	readonly perUserDaily: number;
	readonly interval: number;
}

export const DEFAULT_LABEL = 'ご主人様';

export function masterLabel(settings: Pick<MasterNicknameSettings, 'names'>): string {
	return settings.names[0] ?? DEFAULT_LABEL;
}

const DEFAULT_MENTION_VISIBILITY: MasterNicknameMentionVisibility = 'public';
const DEFAULT_PER_USER_DAILY = 1;
const DEFAULT_INTERVAL_MINUTES = 180;

function toNumber(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export interface MasterNicknameOverrides {
	readonly enabled?: boolean | undefined;
	readonly notify?: MasterNicknameNotify | undefined;
	readonly mentionVisibility?: MasterNicknameMentionVisibility | undefined;
	readonly updateName?: boolean | undefined;
	readonly perUserDaily?: number | undefined;
	readonly intervalMinutes?: number | undefined;
}

export function masterNames(config: { readonly masterNicknameNames?: unknown }): string[] {
	return Array.isArray(config.masterNicknameNames)
		? config.masterNicknameNames.filter((name): name is string => typeof name === 'string' && name.length > 0)
		: [];
}

export function resolveMasterNicknameSettings(
	config: {
		readonly master?: string | undefined;
		readonly masterNicknameNames?: unknown;
		readonly masterNicknameNotify?: unknown;
		readonly masterNicknameMentionVisibility?: unknown;
		readonly masterNicknameUpdateName?: unknown;
		readonly masterNicknamePerUserDaily?: unknown;
		readonly masterNicknameIntervalMinutes?: unknown;
	},
	overrides: MasterNicknameOverrides = {},
	renameActive = false,
): MasterNicknameSettings | null {
	if (!config.master) return null;
	if (overrides.enabled === false) return null;

	const notify: MasterNicknameNotify =
		overrides.notify ??
		(config.masterNicknameNotify === 'mention' || config.masterNicknameNotify === 'chat'
			? config.masterNicknameNotify
			: 'off');
	const updateName = overrides.updateName ?? config.masterNicknameUpdateName === true;
	if (!updateName && !renameActive) return null;

	const names = masterNames(config);

	return {
		username: config.master,
		names,
		notify,
		mentionVisibility:
			overrides.mentionVisibility ??
			(config.masterNicknameMentionVisibility === 'public' ||
			config.masterNicknameMentionVisibility === 'home' ||
			config.masterNicknameMentionVisibility === 'specified'
				? config.masterNicknameMentionVisibility
				: DEFAULT_MENTION_VISIBILITY),
		updateName,
		perUserDaily: overrides.perUserDaily ?? toNumber(config.masterNicknamePerUserDaily, DEFAULT_PER_USER_DAILY),
		interval:
			(overrides.intervalMinutes ?? toNumber(config.masterNicknameIntervalMinutes, DEFAULT_INTERVAL_MINUTES)) *
			1000 *
			60,
	};
}

export interface MasterNicknameUserRecord {
	readonly date?: string | undefined;
	readonly count?: number | undefined;
}

export type MasterNicknameLimit =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: 'daily' }
	| { readonly ok: false; readonly reason: 'interval'; readonly nextAt: number };

export function checkMasterNicknameLimit(
	settings: Pick<MasterNicknameSettings, 'perUserDaily' | 'interval'>,
	user: MasterNicknameUserRecord,
	lastNotifiedAt: number | undefined,
	today: string,
	now: number,
): MasterNicknameLimit {
	const count = user.date === today ? (user.count ?? 0) : 0;
	if (settings.perUserDaily > 0 && count >= settings.perUserDaily) return { ok: false, reason: 'daily' };

	if (lastNotifiedAt != null && now - lastNotifiedAt < settings.interval) {
		return { ok: false, reason: 'interval', nextAt: lastNotifiedAt + settings.interval };
	}

	return { ok: true };
}

export function nextMasterNicknameUserRecord(
	user: MasterNicknameUserRecord,
	today: string,
): MasterNicknameUserRecord {
	return { date: today, count: (user.date === today ? (user.count ?? 0) : 0) + 1 };
}

const MAX_DISPLAY_NAME_LENGTH = 20;

export function describeRequester(user: {
	readonly username: string;
	readonly host?: string | null | undefined;
	readonly name?: string | null | undefined;
}): string {
	const acct = user.host ? `@${user.username}@${user.host}` : `@${user.username}`;

	const chars = [
		...neutralizeMfm((user.name ?? '').replace(/:[\w@.-]+:/g, ''))
			.replace(/\s+/g, ' ')
			.trim(),
	];
	if (chars.length === 0 || chars.join('').toLowerCase() === user.username.toLowerCase()) return acct;

	const display =
		chars.length > MAX_DISPLAY_NAME_LENGTH ? chars.slice(0, MAX_DISPLAY_NAME_LENGTH).join('') + '…' : chars.join('');
	return `${display}(${acct})`;
}

const VISIBILITY_RANK: Readonly<Record<string, number>> = { public: 0, home: 1, followers: 2, specified: 3 };

export function masterMentionVisibility(
	requested: string,
	max: MasterNicknameMentionVisibility,
): 'public' | 'home' | 'specified' {
	const wanted = requested === 'followers' ? 'specified' : requested;
	return (VISIBILITY_RANK[wanted] ?? 0) >= (VISIBILITY_RANK[max] ?? 0)
		? (wanted as 'public' | 'home' | 'specified')
		: max;
}
