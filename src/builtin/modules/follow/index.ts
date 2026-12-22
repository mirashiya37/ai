import type { AiModule, InstalledHooks, User } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

export function createFollowModule(): AiModule<BuiltinModuleContext> {
	return {
		name: 'follow',
		install(ctx): InstalledHooks {
			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.text || !msg.includes(['フォロー', 'フォロバ', 'follow me'])) {
						return false;
					}

					// upstream 修正取り込み: users/show で最新の isFollowing を再取得する
					const user = await ctx.client.api<User>('users/show', {
						userId: msg.userId,
					});

					if (!user.isFollowing) {
						await ctx.client.api('following/create', {
							userId: msg.userId,
						});
						return {
							reaction: msg.friend.love >= 0 ? 'like' : null,
						};
					}

					return {
						reaction: msg.friend.love >= 0 ? 'hmm' : null,
					};
				},
			};
		},
	};
}
