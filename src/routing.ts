import type { RoutingStage } from './core/router/event-router.js';

export interface RoutingManifest {
	readonly stages: Readonly<Record<RoutingStage, readonly string[]>>;
	readonly passiveOnly: readonly string[];
}

/**
 * 全28モジュールの宣言的ルーティング優先順位表(docs/v2-architecture.md §5 と完全一致)。
 * Milestone 2〜3 で各モジュールを実装した際、この定義順どおりに EventRouter へ登録する。
 */
export const V2_ROUTING_MANIFEST: RoutingManifest = {
	stages: {
		SYSTEM_MASTER: ['core', 'keyword', 'master-nickname'],
		PRE_TALK_FEATURE: ['aichat', 'reminder', 'know'],
		NATURAL_TALK: ['talk'],
		POST_TALK_FEATURE: [
			'check-custom-emojis',
			'emoji',
			'fortune',
			'guessing-game',
			'kazutori',
			'reversi',
			'timer',
			'dice',
			'ping',
			'follow',
			'maze',
			'chart',
			'poll',
		],
	},
	passiveOnly: [
		'emoji-react',
		'welcome',
		'server',
		'birthday',
		'valentine',
		'trend',
		'sleep-report',
		'noting',
	],
};

/**
 * ベース層(v2-base: core + builtin 25モジュール)のルーティング表。
 * extensions/ を外しても順序不変条件を保ったまま動作する。
 */
export const V2_BASE_ROUTING_MANIFEST: RoutingManifest = {
	stages: {
		SYSTEM_MASTER: ['core', 'keyword'],
		PRE_TALK_FEATURE: ['aichat', 'reminder'],
		NATURAL_TALK: ['talk'],
		POST_TALK_FEATURE: V2_ROUTING_MANIFEST.stages.POST_TALK_FEATURE,
	},
	passiveOnly: V2_ROUTING_MANIFEST.passiveOnly.filter((name) => name !== 'trend'),
};
