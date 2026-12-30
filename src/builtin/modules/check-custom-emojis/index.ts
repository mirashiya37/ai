import { resolveReplyVisibility, type AiModule, type InstalledHooks, type Note } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

interface AdminEmojiItem {
	readonly id: string;
	readonly name: string;
}

const DEFAULT_CHUNK_SIZE = 20;

export interface CheckCustomEmojisModuleOptions {
	readonly sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createCheckCustomEmojisModule(
	options: CheckCustomEmojisModuleOptions = {},
): AiModule<BuiltinModuleContext> {
	const sleepFn = options.sleepFn ?? defaultSleep;

	return {
		name: 'check-custom-emojis',
		install(ctx): InstalledHooks {
			if (!ctx.config.checkEmojisEnabled) return {};

			const policy = ctx.extensions.checkEmojisPolicy;
			const initialLimit = policy?.initialLimit ?? 5;
			const maxFetch = policy?.maxFetch ?? 1000;

			/**
			 * Misskey の admin/emoji/list は sinceId 無しだと新しい順、sinceId 有りだと古い順で返す。
			 * 初回(lastId === null)は直近 initialLimit 件を新しい順で取得して古い順へ reverse する。
			 */
			const fetchNewEmojis = async (
				lastId: string | null,
			): Promise<{ emojis: AdminEmojiItem[]; hasMore: boolean }> => {
				if (lastId === null) {
					const latest = await ctx.client.api<AdminEmojiItem[]>('admin/emoji/list', {
						limit: initialLimit,
					});
					const list = Array.isArray(latest) ? [...latest].reverse() : [];
					return { emojis: list, hasMore: false };
				}

				const collected: AdminEmojiItem[] = [];
				let cursor = lastId;
				let hasMore = false;

				while (collected.length < maxFetch) {
					const remaining = maxFetch - collected.length;
					const reqLimit = Math.min(100, remaining);
					const batch = await ctx.client.api<AdminEmojiItem[]>('admin/emoji/list', {
						sinceId: cursor,
						limit: reqLimit,
					});
					if (!Array.isArray(batch) || batch.length === 0) break;
					collected.push(...batch);
					if (batch.length < reqLimit) break;

					const nextCursor = batch[batch.length - 1]?.id;
					if (!nextCursor || nextCursor === cursor) break;
					cursor = nextCursor;

					if (collected.length >= maxFetch) {
						try {
							const rest = await ctx.client.api<AdminEmojiItem[]>('admin/emoji/list', {
								sinceId: cursor,
								limit: 1,
							});
							hasMore = Array.isArray(rest) && rest.length > 0;
						} catch (err) {
							ctx.log('check-custom-emojis', `Failed to probe remaining emojis: ${String(err)}`);
							hasMore = false;
						}
						break;
					}
					await sleepFn(50);
				}

				return { emojis: collected.slice(0, maxFetch), hasMore };
			};

			const runCheck = async (msg?: BuiltinMessage): Promise<void> => {
				ctx.log('check-custom-emojis', 'Start to Check CustomEmojis.');
				const stored = ctx.repos.kv.get<{ id?: string }>('lastEmoji', 'root');
				const lastId = typeof stored?.id === 'string' ? stored.id : null;

				let result: { emojis: AdminEmojiItem[]; hasMore: boolean };
				try {
					result = await fetchNewEmojis(lastId);
				} catch (err) {
					ctx.log('check-custom-emojis', `Error By API(admin/emoji/list): ${String(err)}`);
					if (policy?.onPermissionError) {
						await policy.onPermissionError(err, ctx, msg);
					} else {
						const errMessage =
							'read:admin:emoji権限がないため、エラーが発生しました。\nカスタム絵文字管理の権限が付与されているか見直しをお願いします。';
						if (msg) {
							await msg.reply(errMessage);
						} else {
							await ctx.post({ text: errMessage });
						}
					}
					return;
				}

				const { emojis, hasMore } = result;
				if (emojis.length === 0) {
					ctx.log('check-custom-emojis', 'No CustomEmojis Added.');
					if (msg) {
						await msg.reply(ctx.serifs.checkCustomEmojis.nothing);
					}
					return;
				}

				if (policy?.postNewEmojis) {
					await policy.postNewEmojis(emojis, ctx, { msg, hasMore });
				} else {
					const serverName = ctx.config.serverName || 'このサーバー';
					const totalPages = Math.ceil(emojis.length / DEFAULT_CHUNK_SIZE);
					let prevNoteId: string | undefined;
					const replyVis =
						msg && !msg.isChat ? resolveReplyVisibility(msg.visibility, msg.userId) : undefined;

					// 文字数上限超過を防ぐため既定でも20件単位で分割し、公開範囲と返信チェーンを引き継ぐ
					for (let page = 0; page < totalPages; page++) {
						const chunk = emojis.slice(page * DEFAULT_CHUNK_SIZE, (page + 1) * DEFAULT_CHUNK_SIZE);
						const body = chunk.map((e) => ctx.serifs.checkCustomEmojis.emojiOnce(e.name)).join('');
						const pageSuffix = totalPages > 1 ? ` (${page + 1}/${totalPages})` : '';
						const text = ctx.serifs.checkCustomEmojis.postOnce(serverName, emojis.length, body) + pageSuffix;

						if (msg?.isChat) {
							const created = (await msg.reply(text)) as Note | undefined;
							if (!created) {
								throw new Error('Failed to send custom emoji check chat reply');
							}
						} else if (msg && page === 0) {
							const created = (await msg.reply(text)) as Note | undefined;
							if (!created?.id) {
								throw new Error('Failed to send first custom emoji check reply');
							}
							prevNoteId = created.id;
						} else {
							const created = await ctx.post({
								text,
								...(prevNoteId ? { replyId: prevNoteId } : {}),
								...(replyVis ? { visibility: replyVis.visibility } : {}),
								...(replyVis?.visibleUserIds ? { visibleUserIds: replyVis.visibleUserIds } : {}),
							});
							prevNoteId = created.id;
						}
					}
				}

				const lastAdded = emojis[emojis.length - 1];
				if (lastAdded) {
					ctx.repos.kv.set(
						'lastEmoji',
						'root',
						{ id: lastAdded.id, updatedAt: ctx.clock.nowMs() },
						ctx.clock.nowMs(),
					);
				}
			};

			const hour = ctx.extensions.scheduleOverrides?.['check-custom-emojis.daily'] ?? 23;
			ctx.scheduler.registerDailyJob('check-custom-emojis.daily', {
				hour,
				retryLimit: 0,
				// 移行互換: 旧 moduleData のモジュール名は checkCustomEmojis
				legacyKey: { module: 'checkCustomEmojis', field: 'lastPosted' },
				onRun: () => runCheck(undefined),
			});

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (
						!msg.includes([
							'カスタム絵文字チェック',
							'カスタムえもじチェック',
							'カスタムえもじを調べて',
							'カスタムえもじを確認',
						])
					) {
						return false;
					}
					ctx.log('check-custom-emojis', 'Check CustomEmojis requested');
					await runCheck(msg);
					return { reaction: 'like' };
				},
			};
		},
	};
}
