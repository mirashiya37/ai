import type { User, Visibility } from './common.js';

export interface ReplyOptions {
	file?: { id: string } | undefined;
	cw?: string | null | undefined;
	renote?: string | undefined;
	immediate?: boolean | undefined;
	visibility?: Visibility | undefined;
	visibleUserIds?: string[] | undefined;
}

export interface IncomingMessage {
	readonly id: string;
	readonly userId: string;
	readonly user: User;
	readonly text: string;
	readonly extractedText: string;
	readonly isChat: boolean;
	readonly replyId: string | null;
	readonly visibility: Visibility;
	includes(words: readonly string[]): boolean;
	or(words: readonly (string | RegExp)[]): boolean;
	reply(text: string | null, options?: ReplyOptions): Promise<unknown>;
}
