import {
	resolveReplyVisibility,
	type AiModule,
	type InstalledHooks,
	type Note,
	type Visibility,
} from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

interface TimerPayload {
	readonly isChat: boolean;
	readonly msgId: string;
	readonly userId: string;
	readonly time: string;
	readonly visibility?: Visibility | undefined;
	readonly visibleUserIds?: readonly string[] | undefined;
}

export function createTimerModule(): AiModule<BuiltinModuleContext> {
	return {
		name: 'timer',
		install(ctx): InstalledHooks {
			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					const text = msg.text || '';
					const secondsQuery = text.match(/([0-9]+)秒/);
					const minutesQuery = text.match(/([0-9]+)分/);
					const hoursQuery = text.match(/([0-9]+)時間/);

					if (!secondsQuery && !minutesQuery && !hoursQuery) return false;

					const seconds = secondsQuery?.[1] ? parseInt(secondsQuery[1], 10) : 0;
					const minutes = minutesQuery?.[1] ? parseInt(minutesQuery[1], 10) : 0;
					const hours = hoursQuery?.[1] ? parseInt(hoursQuery[1], 10) : 0;

					if (seconds + minutes + hours === 0) {
						void msg.reply(ctx.serifs.timer.invalid);
						return true;
					}

					const time = 1000 * seconds + 1000 * 60 * minutes + 1000 * 60 * 60 * hours;
					if (time > 86_400_000) {
						void msg.reply(ctx.serifs.timer.tooLong);
						return true;
					}

					// upstream 修正取り込み: 通知予定時刻の UNIX 秒を serifs.timer.set(noticeDate) へ渡す
					const noticeDate = Math.floor((ctx.clock.nowMs() + time) / 1000);
					void msg.reply(ctx.serifs.timer.set(noticeDate));

					const str = `${hours && hoursQuery ? hoursQuery[0] : ''}${minutes && minutesQuery ? minutesQuery[0] : ''}${seconds && secondsQuery ? secondsQuery[0] : ''}`;

					const resolvedVis = msg.isChat
						? undefined
						: resolveReplyVisibility(msg.visibility, msg.userId);
					ctx.scheduleTimer('timer', time, {
						isChat: msg.isChat,
						msgId: msg.id,
						userId: msg.friend.userId,
						time: str,
						...(resolvedVis ? { visibility: resolvedVis.visibility } : {}),
						...(resolvedVis?.visibleUserIds ? { visibleUserIds: resolvedVis.visibleUserIds } : {}),
					} satisfies TimerPayload);

					return true;
				},
				timeoutCallback: async (rawData) => {
					const data = rawData as TimerPayload | undefined;
					if (!data) return;

					const friend = ctx.lookupFriend(data.userId);
					if (!friend) return;

					const text = ctx.serifs.timer.notify(data.time, friend.name);
					if (data.isChat) {
						await ctx.sendChat(friend.userId, { text });
					} else {
						let visibility = data.visibility;
						let visibleUserIds = data.visibleUserIds;
						if (visibility === undefined) {
							try {
								const orig = await ctx.client.api<Note>('notes/show', { noteId: data.msgId });
								if (orig?.visibility) {
									const resolved = resolveReplyVisibility(orig.visibility, data.userId);
									visibility = resolved.visibility;
									visibleUserIds = resolved.visibleUserIds;
								}
							} catch (err) {
								ctx.log('timer', `Failed to fetch original note ${data.msgId} for visibility: ${String(err)}`);
								// 公開範囲が不明な場合は公開漏洩を避けて指定返信(本人宛)へ倒す
								visibility = 'specified';
								visibleUserIds = [data.userId];
							}
						}
						if (visibility === undefined) {
							visibility = 'specified';
							visibleUserIds = [data.userId];
						}
						try {
							await ctx.post({
								replyId: data.msgId,
								text,
								...(visibility ? { visibility } : {}),
								...(visibleUserIds ? { visibleUserIds } : {}),
							});
						} catch (err) {
							ctx.log('timer', `Failed to post timer notification ${data.msgId}: ${String(err)}`);
						}
					}
				},
			};
		},
	};
}
