import { parse } from 'twemoji-parser';
import {
	lookupCustomEmoji,
	MisskeyApiError,
	resolveReplyVisibility,
	type Note,
} from '../../core/index.js';
import {
	includes,
	notifyMaster,
	type CheckEmojisPolicy,
	type EmojiReactPolicy,
} from '../../builtin/runtime/index.js';
import { extractCustomEmojiCodes } from '../llm-ext/custom-emojis-prompt.js';
import { extSerifs } from '../serifs-ext.js';

export const CHUNK_SIZE = 20;
export const MAX_NOTE_LENGTH = 3000;
export const MAX_CW_LENGTH = 100;
const DEFAULT_POST_INTERVAL_MS = 1000;

export function splitEmojis<T>(
	items: readonly T[],
	chunkSize: number,
	maxLength: number,
	render: (index: number, chunk: readonly T[]) => string,
): T[][] {
	const chunks: T[][] = [];
	let start = 0;
	while (start < items.length) {
		let end = Math.min(start + chunkSize, items.length);
		while (end - start > 1 && render(chunks.length, items.slice(start, end)).length > maxLength) {
			end--;
		}
		chunks.push(items.slice(start, end));
		start = end;
	}
	return chunks;
}

function isPermissionError(err: unknown): boolean {
	if (err instanceof MisskeyApiError) {
		return err.status === 401 || err.status === 403;
	}
	const status = (err as { response?: { statusCode?: unknown } } | null)?.response?.statusCode;
	return status === 401 || status === 403;
}

export interface MiscExtensionOptions {
	readonly postIntervalMs?: number | undefined;
}

export interface MiscExtensionResult {
	readonly checkEmojisPolicy: CheckEmojisPolicy;
	readonly emojiReactPolicy: EmojiReactPolicy;
	readonly scheduleOverrides: Readonly<Record<string, number>>;
}

export function createMiscExtension(options: MiscExtensionOptions = {}): MiscExtensionResult {
	const postIntervalMs = options.postIntervalMs ?? DEFAULT_POST_INTERVAL_MS;

	const checkEmojisPolicy: CheckEmojisPolicy = {
		initialLimit: 5,
		maxFetch: 1000,

		postNewEmojis: async (emojis, ctx, { msg, hasMore }) => {
			const serverName = ctx.config.serverName || 'このサーバー';
			const emojiSize = emojis.length;

			const render = (index: number, chunk: readonly { id: string; name: string }[]) => {
				const body = chunk.map((e) => ctx.serifs.checkCustomEmojis.emojiOnce(e.name)).join('');
				const withContinued = index === 0 && hasMore ? `${extSerifs.checkCustomEmojis.continued}\n${body}` : body;
				return extSerifs.checkCustomEmojis.bodyOnce(withContinued);
			};

			const chunks = splitEmojis(emojis, CHUNK_SIZE, MAX_NOTE_LENGTH, render);
			const summary = ctx.serifs.checkCustomEmojis.post(serverName, emojiSize);
			const baseCw =
				extSerifs.checkCustomEmojis.cwOncePage(summary, chunks.length, chunks.length).length <= MAX_CW_LENGTH
					? summary
					: ctx.serifs.checkCustomEmojis.post('このサーバー', emojiSize);

			let prevNoteId: string | undefined;
			const replyVis = msg && !msg.isChat ? resolveReplyVisibility(msg.visibility, msg.userId) : undefined;

			for (let i = 0; i < chunks.length; i++) {
				if (i > 0 && postIntervalMs > 0) {
					await new Promise<void>((resolve) => setTimeout(resolve, postIntervalMs));
				}
				const text = render(i, chunks[i]!);
				const cw = chunks.length > 1 ? extSerifs.checkCustomEmojis.cwOncePage(baseCw, i + 1, chunks.length) : baseCw;

				let posted: Note | undefined;
				if (i === 0 && msg && !msg.isChat) {
					posted = (await msg.reply(text, { cw })) as Note | undefined;
					if (!posted?.id) {
						throw new Error('Failed to send first custom emoji check reply');
					}
				} else {
					posted = await ctx.post({
						text,
						cw,
						...(prevNoteId ? { replyId: prevNoteId } : {}),
						...(replyVis
							? {
									visibility: replyVis.visibility,
									...(replyVis.visibleUserIds ? { visibleUserIds: [...replyVis.visibleUserIds] } : {}),
								}
							: {}),
					});
				}
				if (posted?.id) prevNoteId = posted.id;
			}
		},

		onPermissionError: async (err, ctx, msg) => {
			const errMessage = isPermissionError(err)
				? extSerifs.checkCustomEmojis.errorPermission
				: extSerifs.checkCustomEmojis.error;
			ctx.log('check-custom-emojis', errMessage);
			if (msg) {
				await msg.reply(errMessage);
			} else {
				await notifyMaster(ctx, ctx.config.master, errMessage, {
					onError: (e) => ctx.log('check-custom-emojis', `Failed to tell the master: ${String(e)}`),
				});
			}
		},
	};

	const emojiReactPolicy: EmojiReactPolicy = {
		resolveReaction: async (note, _defaultReaction, ctx) => {
			if (note.cw !== null) return null;
			if (!note.text || note.text.includes('$[blur')) return null;

			// 1. 30分キャッシュのカスタム絵文字カタログで実在照合(2種以上キャンセル、初回取得失敗時は未確認コードを無視)
			const catalog = await ctx.emojiCatalog.getCatalog();
			if (catalog) {
				const names = extractCustomEmojiCodes(note.text);
				const matched: string[] = [];
				for (const name of names) {
					const entry = lookupCustomEmoji(catalog, name);
					if (entry) matched.push(entry.name);
				}
				if (matched.length > 0) {
					if (!matched.every((v) => v === matched[0])) return null;
					return `:${matched[0]}:`;
				}
			}

			// 2. Unicode 絵文字
			const emojis = parse(note.text).map((x) => x.text);
			if (emojis.length > 0) {
				if (!emojis.every((val, _, arr) => val === arr[0])) return null;
				const first = emojis[0]!;
				switch (first) {
					case '✊':
						return { reaction: '🖐', immediate: true };
					case '✌':
						return { reaction: '✊', immediate: true };
					case '🖐':
					case '✋':
						return { reaction: '✌', immediate: true };
					default:
						return first;
				}
			}

			// 3. 語句リアクション(自サーバカスタム絵文字)
			if (includes(note.text, ['ぴざ'])) return ':meow_pizza:';
			if (includes(note.text, ['ぷりん'])) return '🍮';
			if (includes(note.text, ['寿司', 'sushi']) || note.text === 'すし') return ':meow_sushi:';
			if (includes(note.text, ['藍'])) return '🙌';
			return null;
		},
	};

	const scheduleOverrides: Readonly<Record<string, number>> = {
		'chart.daily-notes': 22,
		'maze.daily': 20,
		'check-custom-emojis.daily': 8,
	};

	return {
		checkEmojisPolicy,
		emojiReactPolicy,
		scheduleOverrides,
	};
}
