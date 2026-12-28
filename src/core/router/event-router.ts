import type { ContextsRepository } from '../db/repositories/contexts-repository.js';
import type { LogFn, Visibility } from '../types/common.js';
import type { IncomingMessage } from '../types/message.js';
import type { ContextHook, HandlerResult, MentionHook } from '../types/module.js';

export type RoutingStage =
	| 'SYSTEM_MASTER'
	| 'PRE_TALK_FEATURE'
	| 'NATURAL_TALK'
	| 'POST_TALK_FEATURE';

export const ROUTING_STAGE_ORDER: readonly RoutingStage[] = [
	'SYSTEM_MASTER',
	'PRE_TALK_FEATURE',
	'NATURAL_TALK',
	'POST_TALK_FEATURE',
];

export interface ReplyVisibilityResult {
	visibility: Visibility;
	visibleUserIds?: string[] | undefined;
}

/**
 * 話しかけた投稿の公開範囲に応じて返信の公開範囲を決める。
 * フォロワー限定は藍がフォローされているとは限らないため、ダイレクト(specified)にする。
 */
export function resolveReplyVisibility(
	incomingVisibility: Visibility,
	userId: string,
): ReplyVisibilityResult {
	const visibility: Visibility = incomingVisibility === 'followers' ? 'specified' : incomingVisibility;
	return {
		visibility,
		visibleUserIds: visibility === 'specified' ? [userId] : undefined,
	};
}

export interface EventRouterOptions {
	contexts: ContextsRepository;
	selfUserId?: string | undefined;
	clock?: { nowMs(): number } | undefined;
	onReact?: ((noteId: string, reaction: string) => Promise<void> | void) | undefined;
	sleepFn?: ((ms: number) => Promise<void>) | undefined;
	logger?: LogFn | undefined;
}

interface RegisteredMentionHook {
	moduleName: string;
	hook: MentionHook;
}

export interface DispatchOutcome {
	ignored: boolean;
	handledBy: string | null;
	usedContext: boolean;
	reaction: string | null;
	immediate: boolean;
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isHandlerObject(val: unknown): val is HandlerResult {
	return val !== null && typeof val === 'object';
}

/**
 * 優先度ステージ型のイベントルーター。
 * PRE_FILTER -> STAGE 0(ACTIVE_CONTEXT) -> STAGE 1..4(mentionHooks) の順で評価する。
 */
export class EventRouter {
	private readonly contexts: ContextsRepository;
	private readonly selfUserId: string | undefined;
	private readonly nowMs: () => number;
	private readonly onReact: ((noteId: string, reaction: string) => Promise<void> | void) | undefined;
	private readonly sleepFn: (ms: number) => Promise<void>;
	private readonly logger: LogFn;

	private readonly contextHooks = new Map<string, ContextHook>();
	private readonly mentionHooksByStage = new Map<RoutingStage, RegisteredMentionHook[]>();

	constructor(options: EventRouterOptions) {
		this.contexts = options.contexts;
		this.selfUserId = options.selfUserId;
		this.nowMs = options.clock ? () => options.clock!.nowMs() : () => Date.now();
		this.onReact = options.onReact;
		this.sleepFn = options.sleepFn ?? defaultSleep;
		this.logger = options.logger ?? (() => {});
		for (const stage of ROUTING_STAGE_ORDER) {
			this.mentionHooksByStage.set(stage, []);
		}
	}

	registerContextHook(moduleName: string, hook: ContextHook): void {
		this.contextHooks.set(moduleName, hook);
	}

	registerMentionHook(stage: RoutingStage, moduleName: string, hook: MentionHook): void {
		const list = this.mentionHooksByStage.get(stage);
		if (!list) {
			throw new Error(`Unknown routing stage: ${stage}`);
		}
		list.push({ moduleName, hook });
	}

	async handleMessage(msg: IncomingMessage): Promise<DispatchOutcome> {
		// PRE_FILTER: 自分自身・Bot 除外
		if (this.selfUserId !== undefined && msg.userId === this.selfUserId) {
			return { ignored: true, handledBy: null, usedContext: false, reaction: null, immediate: false };
		}
		if (msg.user.isBot) {
			return { ignored: true, handledBy: null, usedContext: false, reaction: null, immediate: false };
		}

		let reaction: string | null = 'love';
		let immediate = false;
		let handledBy: string | null = null;
		let usedContext = false;

		const applyResult = (res: unknown): void => {
			if (isHandlerObject(res)) {
				if (res.reaction !== undefined) reaction = res.reaction;
				if (res.immediate !== undefined) immediate = res.immediate;
			}
		};

		const invokeMentionHooks = async (): Promise<void> => {
			for (const stage of ROUTING_STAGE_ORDER) {
				const entries = this.mentionHooksByStage.get(stage) ?? [];
				for (const entry of entries) {
					const res = await entry.hook(msg);
					// 現行 src/ai.ts 互換: true またはオブジェクト(実行時 null 含む)で停止。false / undefined なら次へ進む
					if (res === true || typeof res === 'object') {
						handledBy = entry.moduleName;
						applyResult(res);
						return;
					}
				}
			}
		};

		// STAGE 0: ACTIVE_CONTEXT(全 mentionHook より最優先)
		this.contexts.purgeExpired(this.nowMs());
		const isNoContext = !msg.isChat && msg.replyId === null;
		const context = isNoContext
			? undefined
			: msg.isChat
				? this.contexts.findByChatUser(msg.userId)
				: this.contexts.findByNoteId(msg.replyId!);

		if (context !== undefined) {
			const hook = this.contextHooks.get(context.module);
			if (!hook) {
				// 未登録モジュールの孤立コンテキストは例外にせず削除して STAGE 1 へフォールバック
				this.logger(`[router] Removing orphan context for unregistered module "${context.module}" (id=${context.id})`);
				this.contexts.deleteById(context.id);
				await invokeMentionHooks();
			} else {
				const res = await hook(context.key, msg, context.data);
				applyResult(res);
				if (res === false) {
					await invokeMentionHooks();
				} else {
					handledBy = context.module;
					usedContext = true;
				}
			}
		} else {
			await invokeMentionHooks();
		}

		if (!immediate) {
			await this.sleepFn(1000);
		}

		if (!msg.isChat && reaction && this.onReact) {
			try {
				await this.onReact(msg.id, reaction);
			} catch (err) {
				this.logger(`[router] Failed to react (${reaction}) to note ${msg.id}: ${String(err)}`);
			}
		}

		return {
			ignored: false,
			handledBy,
			usedContext,
			reaction: msg.isChat ? null : reaction,
			immediate,
		};
	}
}
