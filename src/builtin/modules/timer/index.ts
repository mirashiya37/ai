import type { AiModule, InstalledHooks } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

interface TimerPayload {
	readonly isChat: boolean;
	readonly msgId: string;
	readonly userId: string;
	readonly time: string;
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

					ctx.scheduleTimer('timer', time, {
						isChat: msg.isChat,
						msgId: msg.id,
						userId: msg.friend.userId,
						time: str,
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
						await ctx.post({
							replyId: data.msgId,
							text,
						});
					}
				},
			};
		},
	};
}
