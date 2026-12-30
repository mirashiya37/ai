import {
	resolveReplyVisibility,
	type ChatMessage,
	type IncomingMessage,
	type Note,
	type ReplyOptions,
	type User,
	type Visibility,
} from '../../core/index.js';
import type { FriendHandle } from './friend-handle.js';
import { includes, or } from './helpers.js';

export interface BuiltinMessageDeps {
	readonly host: string;
	readonly accountUsername: string;
	readonly post: (params: Record<string, unknown>) => Promise<unknown>;
	readonly sendChat: (userId: string, params: Record<string, unknown>) => Promise<unknown>;
	readonly sleepFn?: ((ms: number) => Promise<void>) | undefined;
	readonly logger?: ((msg: string) => void) | undefined;
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeRegExp(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractHostPattern(hostUrl: string): string {
	try {
		return escapeRegExp(new URL(hostUrl).host);
	} catch {
		return escapeRegExp(hostUrl);
	}
}

function buildLeadingMentionRegExp(username: string, hostUrl: string): RegExp {
	const escapedUser = escapeRegExp(username);
	const hostPattern = extractHostPattern(hostUrl);
	return new RegExp(`^@${escapedUser}(?:@${hostPattern})?(?![A-Za-z0-9_-]|[@.][A-Za-z0-9])`, 'i');
}

export function isLeadingMentionTo(text: string, username: string, hostUrl: string): boolean {
	return buildLeadingMentionRegExp(username, hostUrl).test(text);
}

export function stripLeadingMention(text: string, username: string, hostUrl: string): string {
	const re = buildLeadingMentionRegExp(username, hostUrl);
	if (!re.test(text)) return text.trim();
	return text.replace(re, '').replace(/^[、，,\s]+/, '').trim();
}

/**
 * Core の IncomingMessage 実装。
 * FriendHandle・公開範囲解決・メンション除去済み extractedText・includes/or を提供する。
 */
export class BuiltinMessage implements IncomingMessage {
	public readonly isChat: boolean;
	public readonly note: Note | null;
	public readonly chatMessage: ChatMessage | null;
	public readonly friend: FriendHandle;
	private readonly deps: BuiltinMessageDeps;
	private readonly sleepFn: (ms: number) => Promise<void>;

	constructor(
		payload: Note | ChatMessage,
		isChat: boolean,
		friend: FriendHandle,
		deps: BuiltinMessageDeps,
	) {
		this.isChat = isChat;
		this.note = isChat ? null : (payload as Note);
		this.chatMessage = isChat ? (payload as ChatMessage) : null;
		this.friend = friend;
		this.deps = deps;
		this.sleepFn = deps.sleepFn ?? defaultSleep;
	}

	get id(): string {
		return this.chatMessage ? this.chatMessage.id : this.note!.id;
	}

	get user(): User {
		if (this.chatMessage) {
			return (
				this.chatMessage.fromUser ?? {
					id: this.chatMessage.fromUserId,
					name: null,
					username: this.chatMessage.fromUserId,
					host: null,
				}
			);
		}
		return this.note!.user;
	}

	get userId(): string {
		return this.chatMessage ? this.chatMessage.fromUserId : this.note!.userId;
	}

	get text(): string {
		const raw = this.chatMessage ? this.chatMessage.text : this.note!.text;
		return raw ?? '';
	}

	get quoteId(): string | null {
		return this.chatMessage ? null : this.note!.renoteId;
	}

	get replyId(): string | null {
		return this.chatMessage ? null : this.note!.replyId;
	}

	get visibility(): Visibility {
		return this.chatMessage ? 'specified' : this.note!.visibility;
	}

	get extractedText(): string {
		return stripLeadingMention(this.text, this.deps.accountUsername, this.deps.host);
	}

	includes(words: readonly string[]): boolean {
		return includes(this.extractedText, words);
	}

	or(words: readonly (string | RegExp)[]): boolean {
		return or(this.extractedText, words);
	}

	async reply(text: string | null, opts?: ReplyOptions): Promise<unknown> {
		if (text == null) return undefined;

		this.deps.logger?.(`>>> Sending reply to ${this.id}`);

		if (!opts?.immediate) {
			await this.sleepFn(2000);
		}

		if (this.chatMessage) {
			try {
				return await this.deps.sendChat(this.chatMessage.fromUserId, {
					text,
					...(opts?.file ? { fileId: opts.file.id } : {}),
				});
			} catch (err) {
				this.deps.logger?.(`[message] Failed to send chat reply to ${this.id}: ${String(err)}`);
				return undefined;
			}
		}

		const resolved = resolveReplyVisibility(this.note!.visibility, this.note!.userId);
		const visibility = opts?.visibility ?? resolved.visibility;
		const visibleUserIds =
			opts?.visibleUserIds ?? (visibility === 'specified' ? [this.note!.userId] : undefined);

		try {
			return await this.deps.post({
				replyId: this.note!.id,
				text,
				visibility,
				...(visibleUserIds ? { visibleUserIds } : {}),
				...(opts?.file ? { fileIds: [opts.file.id] } : {}),
				...(opts?.cw !== undefined ? { cw: opts.cw } : {}),
				...(opts?.renote !== undefined ? { renoteId: opts.renote } : {}),
			});
		} catch (err) {
			this.deps.logger?.(`[message] Failed to post reply to ${this.id}: ${String(err)}`);
			return undefined;
		}
	}
}
