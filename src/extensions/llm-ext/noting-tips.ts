import type { BuiltinConfig } from '../../builtin/runtime/index.js';
import { extSerifs } from '../serifs-ext.js';

export const DEFAULT_NOTING_TIPS_RATE = 0.15;

export type NotingTipId = keyof typeof extSerifs.notingTips;

export interface NotingTipCandidate {
	readonly id: NotingTipId;
	readonly text: string;
}

interface NotingTipDefinition {
	readonly id: NotingTipId;
	readonly isEnabled: (config: Pick<BuiltinConfig, 'keywordEnabled' | 'chartEnabled'>) => boolean;
}

const NOTING_TIP_DEFINITIONS: readonly NotingTipDefinition[] = [
	{ id: 'fortune', isEnabled: () => true },
	{ id: 'adana', isEnabled: () => true },
	{ id: 'callName', isEnabled: () => true },
	{ id: 'reminderSchedule', isEnabled: () => true },
	{ id: 'reminderDaily', isEnabled: () => true },
	{ id: 'timer', isEnabled: () => true },
	{ id: 'dice', isEnabled: () => true },
	{ id: 'guessingGame', isEnabled: () => true },
	{ id: 'kazutori', isEnabled: () => true },
	{ id: 'maze', isEnabled: () => true },
	{ id: 'talkComfort', isEnabled: () => true },
	{ id: 'learnedKeywords', isEnabled: (config) => config.keywordEnabled },
	{ id: 'know', isEnabled: (config) => config.keywordEnabled },
	{ id: 'chart', isEnabled: (config) => config.chartEnabled },
];

export function normalizeNotingTipsRate(rate: number | undefined): number {
	if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1) {
		return DEFAULT_NOTING_TIPS_RATE;
	}
	return rate;
}

/**
 * 機能紹介を投稿するアクティブ時間帯(JST)かを判定する。
 * ユーザーの多い昼休み(12〜13時台)と夕方〜夜(18〜23時台)を対象とする。
 */
export function isNotingTipsActiveHour(hour: number): boolean {
	return (hour >= 12 && hour <= 13) || (hour >= 18 && hour <= 23);
}

/**
 * 現在の設定で有効な機能紹介候補一覧を返す。
 */
export function getAvailableNotingTips(
	config: Pick<BuiltinConfig, 'keywordEnabled' | 'chartEnabled'>,
): NotingTipCandidate[] {
	const out: NotingTipCandidate[] = [];
	for (const def of NOTING_TIP_DEFINITIONS) {
		if (!def.isEnabled(config)) continue;
		out.push({
			id: def.id,
			text: extSerifs.notingTips[def.id],
		});
	}
	return out;
}

export interface PickNotingTipResult {
	readonly tip: NotingTipCandidate;
	readonly nextRecentTipIds: string[];
}

/**
 * 直近に投稿した機能紹介を避けつつ、候補からランダムに1件選ぶ。
 * 履歴は候補数に応じて上限を設け(候補3件以上なら N-2 件)、長期間の重複を防ぎつつ順序の固定化も避ける。
 */
export function pickNotingTip(
	candidates: readonly NotingTipCandidate[],
	recentTipIds: readonly string[],
	rng: () => number = Math.random,
): PickNotingTipResult | null {
	if (candidates.length === 0) return null;

	const maxHistory =
		candidates.length <= 1 ? 0 : candidates.length === 2 ? 1 : candidates.length - 2;
	const validIds = new Set<string>(candidates.map((c) => c.id));
	const trimmedRecent =
		maxHistory === 0 ? [] : recentTipIds.filter((id) => validIds.has(id)).slice(-maxHistory);
	const recentSet = new Set(trimmedRecent);

	const pool = candidates.filter((c) => !recentSet.has(c.id));
	const source = pool.length > 0 ? pool : candidates;
	const index = Math.floor(rng() * source.length);
	const tip = source[Math.min(index, source.length - 1)]!;

	const nextRecentTipIds =
		maxHistory === 0 ? [] : [...trimmedRecent.filter((id) => id !== tip.id), tip.id].slice(-maxHistory);

	return { tip, nextRecentTipIds };
}
