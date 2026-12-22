import type { AiModule, InstalledHooks } from '../../../core/index.js';
import type { BuiltinModuleContext } from '../../runtime/index.js';

export interface BirthdayModuleOptions {
	readonly crawlIntervalMs?: number | undefined;
}

export function createBirthdayModule(options: BirthdayModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const crawlIntervalMs = options.crawlIntervalMs ?? 3 * 60 * 1000;

	return {
		name: 'birthday',
		install(ctx): InstalledHooks {
			const crawlBirthday = async () => {
				const parts = ctx.clock.jstParts();
				const monthDay = `${String(parts.month1).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
				const todayIso = ctx.clock.jstDateKey();
				const suffix = `-${monthDay}`;

				for (const record of ctx.repos.friends.listAll()) {
					const birthday = record.userCache.birthday;
					if (typeof birthday !== 'string' || !birthday.endsWith(suffix)) continue;

					const friend = ctx.lookupFriend(record.userId);
					if (!friend || friend.love < 3) continue;

					const data = friend.getPerModulesData<{ lastBirthdayChecked?: string }>('birthday');
					// upstream 不具合修正: 年付きの YYYY-MM-DD で比較し、翌年以降も祝えるようにする
					if (data.lastBirthdayChecked === todayIso) continue;

					data.lastBirthdayChecked = todayIso;
					friend.setPerModulesData('birthday', data);

					const text = ctx.serifs.birthday.happyBirthday(friend.name);
					await ctx.sendChat(friend.userId, { text }).catch((err) => {
						ctx.log('birthday', `Failed to send birthday chat to ${friend.userId}: ${String(err)}`);
					});
				}
			};

			ctx.scheduler.registerIntervalJob('birthday.crawl', {
				minMs: crawlIntervalMs,
				maxMs: crawlIntervalMs,
				runImmediately: true,
				onRun: crawlBirthday,
			});

			return {};
		},
	};
}
