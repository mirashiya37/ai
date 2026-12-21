import type { IncomingMessage } from './message.js';

export interface HandlerResult {
	reaction?: string | null | undefined;
	immediate?: boolean | undefined;
}

export type MentionHook = (msg: IncomingMessage) => Promise<boolean | HandlerResult | undefined>;
export type ContextHook = (
	key: string | null,
	msg: IncomingMessage,
	data?: unknown,
) => Promise<void | boolean | HandlerResult>;
export type TimeoutCallback = (data?: unknown) => void | Promise<void>;

export interface InstalledHooks {
	mentionHook?: MentionHook | undefined;
	contextHook?: ContextHook | undefined;
	timeoutCallback?: TimeoutCallback | undefined;
}

export interface AiModule<TContext = unknown> {
	readonly name: string;
	install(ctx: TContext): InstalledHooks | void;
}

export interface AiExtension<TContext = unknown> {
	readonly name: string;
	register(ctx: TContext): void;
}
