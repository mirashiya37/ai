import type { AiModule, InstalledHooks } from '../../../core/index.js';
import { isSameJstDay, type BuiltinModuleContext } from '../../runtime/index.js';

export interface ValentineModuleOptions {
	readonly crawlIntervalMs?: number | undefined;
}

export function createValentineModule(options: ValentineModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const crawlIntervalMs = options.crawlIntervalMs ?? 3 * 60 * 1000;

	return {
		name: 'valentine',
		install(ctx): InstalledHooks {
			const crawlValentine = async () => {
				const parts = ctx.clock.jstParts();
				if (parts.month1 !== 2 || parts.day !== 14) return;

				const todayIso = ctx.clock.jstDateKey();

				for (const record of ctx.repos.friends.listAll()) {
					const friend = ctx.lookupFriend(record.userId);
					if (!friend || friend.love < 5) continue;

					const data = friend.getPerModulesData<{ lastChocolated?: string }>('valentine');
					if (isSameJstDay(data.lastChocolated, ctx.clock, { legacyFormat: 'hyphen0' })) continue;

					data.lastChocolated = todayIso;
					friend.setPerModulesData('valentine', data);

					const text = ctx.serifs.valentine.chocolateForYou(friend.name);
					await ctx.sendChat(friend.userId, { text }).catch((err) => {
						ctx.log('valentine', `Failed to send chocolate chat to ${friend.userId}: ${String(err)}`);
					});
				}
			};

			ctx.scheduler.registerIntervalJob('valentine.crawl', {
				minMs: crawlIntervalMs,
				maxMs: crawlIntervalMs,
				runImmediately: true,
				onRun: crawlValentine,
			});

			return {};
		},
	};
}
