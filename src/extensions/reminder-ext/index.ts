import { MisskeyApiError, type Note, type Visibility } from '../../core/index.js';
import type { ReminderPolicy } from '../../builtin/runtime/index.js';
import { extSerifs } from '../serifs-ext.js';
import { checkWhen, parseWhen } from './parse-when.js';

export const EXT_REMINDER_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SCHEDULED_RETRY_INTERVAL_MS = 5 * 60 * 1000;
const SCHEDULED_MAX_RETRIES = 3;

function formatAcct(user: { username: string; host?: string | null | undefined }): string {
	return user.host ? `@${user.username}@${user.host}` : `@${user.username}`;
}

export interface ReminderExtensionOptions {
	readonly rng?: (() => number) | undefined;
}

export function createReminderExtension(options: ReminderExtensionOptions = {}): {
	readonly reminderPolicy: ReminderPolicy;
} {
	const rng = options.rng ?? Math.random;

	const reminderPolicy: ReminderPolicy = {
		notifyIntervalMs: EXT_REMINDER_INTERVAL_MS,

		handleCustomCommand: async (msg, ctx) => {
			const rawExtracted = msg.extractedText;
			const lower = rawExtracted.toLowerCase();
			if (!lower.startsWith('remind') && !lower.startsWith('todo')) return false;

			// 一覧コマンド(日時指定があるものは予定時刻付き)
			if (lower.startsWith('reminds') || lower.startsWith('todos')) {
				const reminds = ctx.repos.reminders.listByUser(msg.userId);
				const getQuoteLink = (id: string | null) => (id ? `[${id}](${ctx.config.host}/notes/${id})` : '');
				const getSchedule = (r: { notifyAt: number | null; extra: Record<string, unknown> }) =>
					r.extra?.scheduled === true && r.notifyAt != null
						? `(予定: $[unixtime ${Math.floor(r.notifyAt / 1000)}])`
						: '';

				const lines = reminds.map(
					(r) => `・${r.thing ? ctx.mfm.neutralize(r.thing) : getQuoteLink(r.quoteId)}${getSchedule(r)}`,
				);
				await msg.reply(`${ctx.serifs.reminder.reminds}\n${lines.join('\n')}`);
				return true;
			}

			const bodyMatch = rawExtracted.match(/^\S+\s+([\s\S]+)/);
			const body = (bodyMatch?.[1] ?? '').trim();
			const now = new Date(ctx.clock.nowMs());
			const when = parseWhen(body, now);
			if (!when) return false; // 日時指定が無い通常登録は builtin 側へ委譲

			const thing = when.rest;
			if ((thing === '' && msg.quoteId == null) || (!msg.isChat && msg.visibility === 'followers')) {
				await msg.reply(ctx.serifs.reminder.invalid);
				return { reaction: '🆖', immediate: true };
			}

			const range = checkWhen(when.at, now);
			if (range !== 'ok') {
				await msg.reply(range === 'past' ? extSerifs.reminder.past : extSerifs.reminder.tooFar);
				return { reaction: '🆖', immediate: true };
			}

			const remindId = msg.id;
			const notifyAtMs = when.at.getTime();
			ctx.repos.reminders.upsert({
				id: remindId,
				userId: msg.userId,
				noteId: msg.isChat ? null : msg.id,
				isChat: msg.isChat,
				thing: thing === '' ? null : thing,
				quoteId: msg.quoteId,
				notifyAt: notifyAtMs,
				times: 0,
				createdAt: ctx.clock.nowMs(),
				extra: msg.isChat ? { scheduled: true } : { scheduled: true, visibility: msg.visibility },
			});

			ctx.subscribeReply('reminder', remindId, msg.isChat, msg.isChat ? msg.userId : msg.id, { id: remindId });
			if (msg.quoteId) {
				ctx.subscribeReply('reminder', remindId, false, msg.quoteId, { id: remindId });
			}

			ctx.scheduleTimer('reminder', Math.max(0, notifyAtMs - ctx.clock.nowMs()), { id: remindId });
			await msg.reply(extSerifs.reminder.set(Math.floor(notifyAtMs / 1000)));
			return { reaction: '🆗', immediate: true };
		},

		onRemindTick: async (remindId, ctx) => {
			const remind = ctx.repos.reminders.getById(remindId);
			if (!remind) return true;

			remind.times += 1;
			const isScheduled = remind.extra?.scheduled === true;
			if (!isScheduled) {
				remind.notifyAt = ctx.clock.nowMs() + EXT_REMINDER_INTERVAL_MS;
			}
			ctx.repos.reminders.upsert(remind);

			const friend = ctx.lookupFriend(remind.userId);
			if (!friend) {
				ctx.log('reminder', `Friend ${remind.userId} not found for reminder ${remind.id}; removing orphan reminder`);
				ctx.unsubscribeReply('reminder', remind.id);
				ctx.repos.reminders.delete(remind.id);
				return true;
			}

			const handleScheduledTransientFailure = (): void => {
				const prevRetries = typeof remind.extra?.retryCount === 'number' ? remind.extra.retryCount : 0;
				const nextRetries = prevRetries + 1;
				if (nextRetries <= SCHEDULED_MAX_RETRIES) {
					remind.extra = { ...remind.extra, retryCount: nextRetries };
					ctx.repos.reminders.upsert(remind);
					ctx.scheduleTimer('reminder', SCHEDULED_RETRY_INTERVAL_MS, { id: remind.id });
				} else {
					ctx.log('reminder', `Scheduled reminder ${remind.id} exceeded retry limit; removing`);
					ctx.unsubscribeReply('reminder', remind.id);
					ctx.repos.reminders.delete(remind.id);
				}
			};

			let replyNote: Note | undefined;
			if (remind.isChat) {
				const safeThing = remind.thing ? ctx.mfm.neutralize(remind.thing) : '';
				const text = isScheduled
					? extSerifs.reminder.timeWithThing(safeThing, friend.name)
					: extSerifs.reminder.notifyWithThing(safeThing, friend.name);
				try {
					await ctx.sendChat(friend.userId, { text });
				} catch (err) {
					ctx.log('reminder', `Failed to send reminder chat ${remind.id}: ${String(err)}`);
					if (isScheduled) {
						handleScheduledTransientFailure();
					} else {
						ctx.scheduleTimer('reminder', EXT_REMINDER_INTERVAL_MS, { id: remind.id });
					}
					return true;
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
							return true;
						}
						ctx.log('reminder', `Failed to fetch original note ${remind.noteId ?? remind.id} for visibility: ${String(err)}`);
						// 公開範囲不明のまま公開投稿しないよう一時エラー処理へ回す
						if (isScheduled) {
							handleScheduledTransientFailure();
						} else {
							ctx.scheduleTimer('reminder', EXT_REMINDER_INTERVAL_MS, { id: remind.id });
						}
						return true;
					}
				}

				const renoteId = remind.thing == null && remind.quoteId ? remind.quoteId : remind.id;
				const postWithVisibility = (text: string): Promise<Note> => {
					if (visibility === 'specified') {
						return ctx.post({
							replyId: remind.noteId ?? remind.id,
							text,
							visibility: 'specified',
							visibleUserIds: [remind.userId],
						});
					}
					if (visibility === 'home') {
						return ctx.post({
							renoteId,
							text,
							visibility: 'home',
						});
					}
					return ctx.post({
						renoteId,
						text,
					});
				};
				try {
					// 61回目(2ヶ月超)以降は 10% の確率で忘れて終了
					if (!isScheduled && remind.times > 60 && Math.floor(rng() * 10) === 1) {
						await postWithVisibility(`${formatAcct(friend.user)} ${extSerifs.reminder.forget}`);
						ctx.unsubscribeReply('reminder', remind.id);
						ctx.repos.reminders.delete(remind.id);
						return true;
					}

					const notifyFn = isScheduled
						? extSerifs.reminder.time
						: remind.times > 30
							? extSerifs.reminder.month
							: remind.times > 7
								? extSerifs.reminder.week
								: extSerifs.reminder.notify;

					replyNote = await postWithVisibility(`${formatAcct(friend.user)} ${notifyFn(friend.name)}`);
				} catch (err) {
					if (err instanceof MisskeyApiError && err.status === 400) {
						ctx.unsubscribeReply('reminder', remind.id);
						ctx.repos.reminders.delete(remind.id);
						return true;
					}
					ctx.log('reminder', `Failed to post reminder ${remind.id}: ${String(err)}`);
					if (isScheduled) {
						handleScheduledTransientFailure();
					} else {
						ctx.scheduleTimer('reminder', EXT_REMINDER_INTERVAL_MS, { id: remind.id });
					}
					return true;
				}
			}

			if (isScheduled) {
				ctx.unsubscribeReply('reminder', remind.id);
				ctx.repos.reminders.delete(remind.id);
				return true;
			}

			const replyTargetId = remind.isChat ? remind.userId : replyNote?.id;
			if (replyTargetId) {
				ctx.subscribeReply('reminder', remind.id, remind.isChat, replyTargetId, { id: remind.id });
			}
			ctx.scheduleTimer('reminder', EXT_REMINDER_INTERVAL_MS, { id: remind.id });
			return true;
		},
	};

	return { reminderPolicy };
}

export * from './parse-when.js';
