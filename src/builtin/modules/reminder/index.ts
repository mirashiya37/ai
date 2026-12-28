import {
	MisskeyApiError,
	type AiModule,
	type InstalledHooks,
	type Note,
	type Visibility,
} from '../../../core/index.js';
import { getSerif } from '../../serifs.js';
import { startsWithReplyWord, type BuiltinMessage, type BuiltinModuleContext } from '../../runtime/index.js';

const DEFAULT_NOTIFY_INTERVAL_MS = 12 * 60 * 60 * 1000;

interface RemindContextData {
	readonly id: string;
}

function formatAcct(user: { username: string; host?: string | null }): string {
	return user.host ? `@${user.username}@${user.host}` : `@${user.username}`;
}

export function createReminderModule(): AiModule<BuiltinModuleContext> {
	return {
		name: 'reminder',
		install(ctx): InstalledHooks {
			const policy = ctx.extensions.reminderPolicy;
			const notifyIntervalMs = policy?.notifyIntervalMs ?? DEFAULT_NOTIFY_INTERVAL_MS;

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;

					if (policy?.handleCustomCommand) {
						const customRes = await policy.handleCustomCommand(msg, ctx);
						if (customRes === true || (customRes != null && typeof customRes === 'object')) {
							return customRes;
						}
					}

					const rawExtracted = msg.extractedText;
					const lower = rawExtracted.toLowerCase();
					if (!lower.startsWith('remind') && !lower.startsWith('todo')) return false;

					if (lower.startsWith('reminds') || lower.startsWith('todos')) {
						const reminds = ctx.repos.reminders.listByUser(msg.userId);
						const getQuoteLink = (id: string | null) =>
							id ? `[${id}](${ctx.config.host}/notes/${id})` : '';

						const lines = reminds.map(
							(r) => `・${r.thing ? ctx.mfm.neutralize(r.thing) : getQuoteLink(r.quoteId)}`,
						);
						void msg.reply(`${ctx.serifs.reminder.reminds}\n${lines.join('\n')}`);
						return true;
					}

					// upstream 不具合修正: 先頭のコマンド語のみを1回除去し、本文内の空白を保持する
					const bodyMatch = rawExtracted.match(/^\S+\s+([\s\S]+)/);
					const thing = (bodyMatch?.[1] ?? '').trim();

					if ((thing === '' && msg.quoteId == null) || (!msg.isChat && msg.visibility === 'followers')) {
						void msg.reply(ctx.serifs.reminder.invalid);
						return {
							reaction: '🆖',
							immediate: true,
						};
					}

					const remindId = msg.id;
					ctx.repos.reminders.upsert({
						id: remindId,
						userId: msg.userId,
						noteId: msg.isChat ? null : msg.id,
						isChat: msg.isChat,
						thing: thing === '' ? null : thing,
						quoteId: msg.quoteId,
						notifyAt: ctx.clock.nowMs() + notifyIntervalMs,
						times: 0,
						createdAt: ctx.clock.nowMs(),
						extra: msg.isChat ? {} : { visibility: msg.visibility },
					});

					// メンションを subscribe
					ctx.subscribeReply('reminder', remindId, msg.isChat, msg.isChat ? msg.userId : msg.id, {
						id: remindId,
					} satisfies RemindContextData);

					if (msg.quoteId) {
						ctx.subscribeReply('reminder', remindId, false, msg.quoteId, {
							id: remindId,
						} satisfies RemindContextData);
					}

					ctx.scheduleTimer('reminder', notifyIntervalMs, { id: remindId });

					return {
						reaction: '🆗',
						immediate: true,
					};
				},

				contextHook: async (key, rawMsg, rawData) => {
					const msg = rawMsg as BuiltinMessage;
					const data = rawData as RemindContextData | undefined;
					if (!msg.text || !data) return;

					const remind = ctx.repos.reminders.getById(data.id);
					if (!remind) {
						ctx.unsubscribeReply('reminder', key);
						return;
					}

					const done =
						msg.includes(['done', 'やった', 'やりました']) ||
						startsWithReplyWord(msg.extractedText, ['はい']);
					const cancel = msg.includes(['やめる', 'やめた', 'キャンセル']);
					const isOneself = msg.userId === remind.userId;

					if ((done || cancel) && isOneself) {
						ctx.unsubscribeReply('reminder', key);
						ctx.repos.reminders.delete(remind.id);
						void msg.reply(
							done ? getSerif(ctx.serifs.reminder.done(msg.friend.name)) : ctx.serifs.reminder.cancel,
						);
						return;
					}

					if (!isOneself) {
						void msg.reply(ctx.serifs.reminder.doneFromInvalidUser);
						return;
					}

					if (msg.isChat) {
						ctx.unsubscribeReply('reminder', key);
					}
					return false;
				},

				timeoutCallback: async (rawData) => {
					const data = rawData as RemindContextData | undefined;
					if (!data) return;

					if (policy?.onRemindTick) {
						const handled = await policy.onRemindTick(data.id, ctx);
						if (handled) return;
					}

					const remind = ctx.repos.reminders.getById(data.id);
					if (!remind) return;

					remind.times++;
					remind.notifyAt = ctx.clock.nowMs() + notifyIntervalMs;
					ctx.repos.reminders.upsert(remind);

					const friend = ctx.lookupFriend(remind.userId);
					if (!friend) {
						ctx.log('reminder', `Friend ${remind.userId} not found for reminder ${remind.id}; removing orphan reminder`);
						ctx.unsubscribeReply('reminder', remind.id);
						ctx.repos.reminders.delete(remind.id);
						return;
					}

					let replyNote: Note | undefined;
					if (remind.isChat) {
						const safeThing = remind.thing ? ctx.mfm.neutralize(remind.thing) : '';
						try {
							await ctx.sendChat(friend.userId, {
								text: ctx.serifs.reminder.notifyWithThing(safeThing, friend.name),
							});
						} catch (err) {
							ctx.log('reminder', `Failed to send reminder chat ${remind.id}: ${String(err)}`);
							// 一時的エラー時は次回催促タイマーを再スケジュールして通知漏れを防ぐ
							ctx.scheduleTimer('reminder', notifyIntervalMs, { id: remind.id });
							return;
						}
					} else {
						let visibility = remind.extra?.visibility as Visibility | undefined;
						if (visibility === undefined) {
							try {
								const orig = await ctx.client.api<Note>('notes/show', {
									noteId: remind.noteId ?? remind.id,
								});
								if (orig?.visibility) {
									visibility = orig.visibility;
									remind.extra = { ...remind.extra, visibility };
									ctx.repos.reminders.upsert(remind);
								}
							} catch (err) {
								if (err instanceof MisskeyApiError && (err.status === 400 || err.status === 404)) {
									ctx.unsubscribeReply('reminder', remind.id);
									ctx.repos.reminders.delete(remind.id);
									return;
								}
								ctx.log('reminder', `Failed to fetch original note ${remind.noteId ?? remind.id} for visibility: ${String(err)}`);
								// 公開範囲不明のまま公開投稿しないよう次回催促へ回す
								ctx.scheduleTimer('reminder', notifyIntervalMs, { id: remind.id });
								return;
							}
						}

						const targetId = remind.thing == null && remind.quoteId ? remind.quoteId : remind.id;
						const text = `${formatAcct(friend.user)} ${ctx.serifs.reminder.notify(friend.name)}`;
						try {
							if (visibility === 'specified') {
								replyNote = await ctx.post({
									replyId: remind.noteId ?? remind.id,
									text,
									visibility: 'specified',
									visibleUserIds: [remind.userId],
								});
							} else if (visibility === 'home') {
								replyNote = await ctx.post({
									renoteId: targetId,
									text,
									visibility: 'home',
								});
							} else {
								replyNote = await ctx.post({
									renoteId: targetId,
									text,
								});
							}
						} catch (err) {
							if (err instanceof MisskeyApiError && err.status === 400) {
								ctx.unsubscribeReply('reminder', remind.id);
								ctx.repos.reminders.delete(remind.id);
								return;
							}
							ctx.log('reminder', `Failed to post reminder ${remind.id}: ${String(err)}`);
							// 一時的エラー(5xx/ネットワーク等)時は次回催促タイマーを再スケジュールする
							ctx.scheduleTimer('reminder', notifyIntervalMs, { id: remind.id });
							return;
						}
					}

					const replyTargetId = remind.isChat ? remind.userId : replyNote?.id;
					if (replyTargetId) {
						ctx.subscribeReply('reminder', remind.id, remind.isChat, replyTargetId, {
							id: remind.id,
						} satisfies RemindContextData);
					}

					ctx.scheduleTimer('reminder', notifyIntervalMs, { id: remind.id });
				},
			};
		},
	};
}
