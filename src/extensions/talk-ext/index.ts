import type { HandlerResult, Note, User } from '../../core/index.js';
import {
	byLove,
	formatSlashJstDate,
	isMaster,
	replyWithMention,
	safeForInterpolate,
	type BuiltinMessage,
	type BuiltinModuleContext,
	type TalkContextHook,
	type TalkReactionHandler,
} from '../../builtin/runtime/index.js';
import { getSerif } from '../../builtin/serifs.js';
import type { ExtensionsConfig } from '../config.js';
import type { MasterNicknameController } from '../master-nickname/index.js';
import { extSerifs } from '../serifs-ext.js';
import {
	genItemWithKeyword,
	getLearnedAdjectives,
	getLearnedKeywords,
} from '../vocabulary-ext/gen-item-with-keyword.js';
import {
	checkMasterNicknameLimit,
	describeRequester,
	masterLabel,
	masterMentionVisibility,
	masterNames,
	nextMasterNicknameUserRecord,
	resolveMasterNicknameSettings,
	type MasterNicknameSettings,
	type MasterNicknameUserRecord,
} from './master-nickname-talk.js';
import {
	ADANA_REFUSE_WORDS,
	ADANA_WORDS,
	isChatReplyExpired,
	NICKNAME_MAX_LENGTH,
	NO_WORDS,
	parseAdanaTarget,
	pickNickname,
	REROLL_WORDS,
	startsWithReplyWord,
	YES_WORDS,
} from './nickname.js';

interface AdanaContextData {
	readonly name: string;
	readonly seen: readonly string[];
	readonly rerolls: number;
	readonly userId?: string | undefined;
	readonly at?: number | undefined;
	readonly target?: string | undefined;
}

export interface TalkExtensionOptions {
	readonly masterNickname?: MasterNicknameController | undefined;
	readonly rng?: (() => number) | undefined;
}

export interface TalkExtensionResult {
	readonly talkReactions: readonly TalkReactionHandler[];
	readonly talkContextHook: TalkContextHook;
}

function formatAcct(user: Pick<User, 'username' | 'host'>): string {
	return user.host ? `@${user.username}@${user.host}` : `@${user.username}`;
}

export function createTalkExtension(
	extConfig: Pick<
		ExtensionsConfig,
		| 'masterNicknameNames'
		| 'masterNicknameNotify'
		| 'masterNicknameMentionVisibility'
		| 'masterNicknameUpdateName'
		| 'masterNicknamePerUserDaily'
		| 'masterNicknameIntervalMinutes'
	>,
	options: TalkExtensionOptions = {},
): TalkExtensionResult {
	const rng = options.rng ?? Math.random;
	const masterController = options.masterNickname;

	const getTalkModuleData = (ctx: BuiltinModuleContext): Record<string, unknown> => {
		const doc = ctx.repos.kv.get<{ module?: string; data?: Record<string, unknown> }>('moduleData', 'talk');
		return doc?.data ?? {};
	};

	const setTalkModuleData = (ctx: BuiltinModuleContext, data: Record<string, unknown>): void => {
		ctx.repos.kv.set('moduleData', 'talk', { module: 'talk', data }, ctx.clock.nowMs());
	};

	const getMasterNicknameSettings = (ctx: BuiltinModuleContext): MasterNicknameSettings | null => {
		if (masterController) return masterController.settings();
		return resolveMasterNicknameSettings({
			master: ctx.config.master,
			...extConfig,
		});
	};

	const thinkNickname = (
		msg: BuiltinMessage,
		ctx: BuiltinModuleContext,
		exclude: readonly string[] = [],
	): string | null => {
		const keywords = getLearnedKeywords(ctx.repos.keywords);
		const adjectives = getLearnedAdjectives(ctx.repos.keywords);
		const item = pickNickname(
			() =>
				genItemWithKeyword(keywords, rng, adjectives, {
					maxLength: NICKNAME_MAX_LENGTH,
					filter: safeForInterpolate,
				}),
			exclude,
		);
		if (item == null) {
			void replyWithMention(msg, extSerifs.core.adana('', msg.friend.name));
		}
		return item;
	};

	const proposeNickname = (
		msg: BuiltinMessage,
		ctx: BuiltinModuleContext,
		text: string,
		data: { name: string; seen: string[]; rerolls: number; target?: string | undefined },
	): void => {
		void replyWithMention(msg, text)
			.then((reply) => {
				if (reply === undefined) return;
				const note = reply as Note | undefined;
				const targetId = msg.isChat ? msg.userId : note?.id;
				if (!targetId) return;
				const key = msg.isChat ? `chat:${msg.userId}` : `note:${targetId}`;
				ctx.subscribeReply(
					'talk',
					key,
					msg.isChat,
					targetId,
					{
						...data,
						userId: msg.userId,
						at: ctx.clock.nowMs(),
					},
					msg.isChat ? { ttlMs: 10 * 60 * 1000 } : undefined,
				);
			})
			.catch((err) => ctx.log('talk', `Failed to propose a nickname: ${String(err)}`));
	};

	const adanaForAi = (msg: BuiltinMessage): HandlerResult => {
		void replyWithMention(msg, getSerif(byLove(msg.friend, extSerifs.core.adanaForAi)));
		return { reaction: 'confused' };
	};

	const adanaForOther = (msg: BuiltinMessage, ctx: BuiltinModuleContext, targetName: string): HandlerResult => {
		const item = thinkNickname(msg, ctx);
		if (item != null) {
			proposeNickname(msg, ctx, extSerifs.core.adanaOther(targetName, item), {
				name: item,
				seen: [item],
				rerolls: 0,
				target: targetName,
			});
		}
		return { reaction: '🙌' };
	};

	const adanaForSelf = (msg: BuiltinMessage, ctx: BuiltinModuleContext): HandlerResult => {
		const item = thinkNickname(msg, ctx);
		if (item != null) {
			proposeNickname(msg, ctx, extSerifs.core.adanaAsk(item, msg.friend.name), {
				name: item,
				seen: [item],
				rerolls: 0,
			});
		}
		return { reaction: '🙌' };
	};

	const masterMentionParams = (
		msg: BuiltinMessage,
		master: User,
		text: string,
		max: MasterNicknameSettings['mentionVisibility'],
	): Record<string, unknown> => {
		const mentioned = `${formatAcct(msg.user)} ${text}`;
		if (msg.isChat) {
			return { text: mentioned, visibility: 'specified', visibleUserIds: [msg.userId, master.id] };
		}
		const visibility = masterMentionVisibility(msg.visibility ?? 'public', max);
		return {
			replyId: msg.id,
			text: mentioned,
			visibility,
			...(visibility === 'specified' ? { visibleUserIds: [msg.userId, master.id] } : {}),
		};
	};

	const tellMasterNickname = async (
		msg: BuiltinMessage,
		ctx: BuiltinModuleContext,
		settings: MasterNicknameSettings,
		item: string,
	): Promise<void> => {
		const from = describeRequester(msg.user);
		const label = masterLabel(settings);

		if (masterController?.renameActive()) {
			const mention =
				settings.notify === 'mention'
					? async (text: string) => {
							const master = await ctx.client.api<User>('users/show', { username: settings.username });
							await ctx.post(masterMentionParams(msg, master, `@${master.username} ${text}`, settings.mentionVisibility));
						}
					: undefined;
			const result = await masterController.requestRename(msg, item, from, label, mention);
			if (result !== 'busy') return;
		}

		const master = await ctx.client.api<User>('users/show', { username: settings.username });
		if (settings.notify === 'mention') {
			const mention = `@${master.username}`;
			await ctx.post(
				masterMentionParams(
					msg,
					master,
					extSerifs.core.adanaMasterRenamedMention(mention, from, item, label),
					settings.mentionVisibility,
				),
			);
		} else {
			await ctx.sendChat(master.id, {
				text: extSerifs.core.adanaMasterRenamedToMaster(from, item, label),
			});
		}

		try {
			const friend = ctx.lookupFriend(master.id) ?? ctx.getOrCreateFriend(master);
			friend.updateName(item);
		} catch (err) {
			ctx.log('talk', `Failed to rename the master: ${String(err)}`);
		}

		if (settings.notify !== 'mention' || msg.isChat) {
			await replyWithMention(msg, extSerifs.core.adanaMasterRenamedToSender(item, label)).catch((err) =>
				ctx.log('talk', `Failed to reply to the requester: ${String(err)}`),
			);
		}
	};

	const adanaForMaster = (
		msg: BuiltinMessage,
		ctx: BuiltinModuleContext,
		settings: MasterNicknameSettings,
	): HandlerResult => {
		if (isMaster(msg.user, ctx.config.master)) return adanaForSelf(msg, ctx);

		if (!settings.updateName && masterController?.renameBusy()) {
			return adanaForOther(msg, ctx, masterLabel(settings));
		}

		const item = thinkNickname(msg, ctx);
		if (item == null) return { reaction: '🙌' };

		const today = formatSlashJstDate(ctx.clock);
		const now = ctx.clock.nowMs();
		const userData = msg.friend.getPerModulesData('talk');
		const moduleData = getTalkModuleData(ctx);
		const prevUser = userData.masterNickname as MasterNicknameUserRecord | undefined;
		const prevNotifiedAt = typeof moduleData.masterNicknameNotifiedAt === 'number'
			? moduleData.masterNicknameNotifiedAt
			: undefined;

		const limit = checkMasterNicknameLimit(settings, prevUser ?? {}, prevNotifiedAt, today, now);
		if (!limit.ok) {
			void replyWithMention(
				msg,
				limit.reason === 'daily'
					? extSerifs.core.adanaMasterLimitDaily(item, masterLabel(settings))
					: extSerifs.core.adanaMasterLimitInterval(item, Math.ceil(limit.nextAt / 1000), masterLabel(settings)),
			);
			return { reaction: '🙌' };
		}

		msg.friend.setPerModulesData('talk', {
			...userData,
			masterNickname: nextMasterNicknameUserRecord(prevUser ?? {}, today),
		});
		setTalkModuleData(ctx, { ...moduleData, masterNicknameNotifiedAt: now });

		void tellMasterNickname(msg, ctx, settings, item).catch((err) => {
			ctx.log('talk', `Failed to tell the master a nickname: ${String(err)}`);
			msg.friend.setPerModulesData('talk', {
				...msg.friend.getPerModulesData('talk'),
				masterNickname: prevUser,
			});
			setTalkModuleData(ctx, { ...getTalkModuleData(ctx), masterNicknameNotifiedAt: prevNotifiedAt });
			void replyWithMention(msg, extSerifs.core.adanaMasterFailed(item, masterLabel(settings))).catch((e) =>
				ctx.log('talk', `Failed to reply to the requester: ${String(e)}`),
			);
		});

		return { reaction: '🙌' };
	};

	// 追加 18 反応(現行 src/modules/talk/index.ts の評価順序を厳守)
	const talkReactions: TalkReactionHandler[] = [
		// 1. mom
		(msg) => {
			if (!msg.includes(['ママ', 'まま', 'マンマ', 'ばぶ', 'バブ', '母上', 'お母さん'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.mom)));
			return true;
		},
		// 2. baby
		(msg) => {
			if (!msg.includes(['よちよち', 'よしよし'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.baby)));
			return true;
		},
		// 3. diet
		(msg) => {
			if (!msg.includes(['ご飯', 'ごはん'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.diet, { love: 10, hate: -10 })));
			return true;
		},
		// 4. nade
		(msg) => {
			if (!msg.includes(['慰めて', 'なぐさめて'])) return false;
			void msg.reply(extSerifs.core.nade);
			return { reaction: ':petthex:' };
		},
		// 5. sleep
		(msg) => {
			if (!msg.includes(['眠い', 'ねむい', '寝たい', 'ねたい'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.sleep, { love: 15, hate: -6 })));
			return true;
		},
		// 6. otukare
		(msg) => {
			if (!msg.includes(['疲れた', 'つかれた'])) return false;
			void msg.reply(extSerifs.core.otukare(msg.friend.name));
			return { reaction: ':petthex:' };
		},
		// 7. hightouch
		(msg) => {
			if (!msg.includes(['ハイタッチ', 'はいたっち'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.hightouch)));
			return { reaction: '🙌' };
		},
		// 8. adana
		(msg, ctx) => {
			if (!msg.includes(ADANA_WORDS)) return false;

			if (msg.includes(ADANA_REFUSE_WORDS)) {
				void replyWithMention(msg, extSerifs.core.adanaStop(msg.friend.name));
				return { reaction: '🙌' };
			}

			const master = getMasterNicknameSettings(ctx);
			let localHost: string | undefined;
			try {
				localHost = new URL(ctx.config.host).host;
			} catch {
				localHost = undefined;
			}
			const target = parseAdanaTarget(msg.extractedText, {
				master: master != null ? { username: master.username, names: master.names, localHost } : undefined,
				otherNames:
					master == null && ctx.config.master && !isMaster(msg.user, ctx.config.master)
						? masterNames(extConfig)
						: [],
				sender: { username: msg.user.username, host: msg.user.host, localHost },
				ai: ctx.account.username ? { username: ctx.account.username, localHost } : undefined,
			});

			switch (target.kind) {
				case 'ai':
					return adanaForAi(msg);
				case 'master':
					return adanaForMaster(msg, ctx, master!);
				case 'other':
					return adanaForOther(msg, ctx, target.name);
				default:
					return adanaForSelf(msg, ctx);
			}
		},
		// 9. learned (「何覚えた？」)
		(msg, ctx) => {
			if (
				!msg.includes([
					'何覚えた',
					'なに覚えた',
					'何を覚えた',
					'なにを覚えた',
					'なにおぼえた',
					'覚えた言葉',
					'おぼえた言葉',
				])
			) {
				return false;
			}
			const keywords = getLearnedKeywords(ctx.repos.keywords)
				.slice(-3)
				.reverse()
				.map((k) => ctx.mfm.neutralize(k));
			void msg.reply(extSerifs.core.learnedKeywords(keywords));
			return { reaction: '💡' };
		},
		// 10. otukaresama
		(msg) => {
			if (!msg.includes(['おつかれ', 'お疲れ'])) return false;
			void msg.reply(
				getSerif(
					msg.friend.love >= 5
						? extSerifs.core.otukaresama.love(msg.friend.name)
						: msg.friend.love <= -20
							? extSerifs.core.otukaresama.hate2
							: msg.friend.love <= -3
								? extSerifs.core.otukaresama.hate1
								: extSerifs.core.otukaresama.normal(msg.friend.name),
				),
			);
			return true;
		},
		// 11. height
		(msg) => {
			if (!msg.includes(['身長', '背の高さ'])) return false;
			void msg.reply(extSerifs.core.height);
			return { reaction: ':neko_tere_nya:' };
		},
		// 12. weight
		(msg) => {
			if (!msg.includes(['体重'])) return false;
			void msg.reply(extSerifs.core.weight);
			msg.friend.decLove();
			return { reaction: 'confused' };
		},
		// 13. thanks
		(msg) => {
			if (!msg.includes(['ありがとう', 'ありがたい'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.thanks)));
			return true;
		},
		// 14. sugoi
		(msg) => {
			if (!msg.includes(['えらい', 'すごい'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.sugoi)));
			return true;
		},
		// 15. sorry
		(msg) => {
			if (!msg.includes(['ごめん', 'ゴメン', 'sorry'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.sorry)));
			return { reaction: 'confused' };
		},
		// 16. hold
		(msg) => {
			if (!msg.includes(['だっこ', '抱っこ'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.hold)));
			return true;
		},
		// 17. nuge
		(msg) => {
			if (!msg.includes(['脱げ', '脱いで', 'ぬげ', 'ぬいで'])) return false;
			void msg.reply(getSerif(byLove(msg.friend, extSerifs.core.nuge)));
			return { reaction: 'confused' };
		},
		// 18. can
		(msg) => {
			if (!msg.includes(['できる', '出来る'])) return false;
			void msg.reply(extSerifs.core.can);
			return { reaction: '🙌' };
		},
	];

	const talkContextHook: TalkContextHook = async (key, msg, rawData, ctx) => {
		const data = rawData as AdanaContextData | undefined;
		if (msg.text == null || data == null) return false;

		const ownerId = data.userId ?? (typeof key === 'string' && !key.includes(':') ? key : undefined);
		if (ownerId && msg.userId !== ownerId) return false;

		if (
			msg.isChat &&
			(isChatReplyExpired(data.at, ctx.clock.nowMs()) ||
				!startsWithReplyWord(msg.text) ||
				(isMaster(msg.user, ctx.config.master) && masterController?.awaitingApproval() === true))
		) {
			ctx.unsubscribeReply('talk', key);
			return false;
		}

		if (msg.includes(REROLL_WORDS)) {
			const seen = [...(data.seen ?? [data.name])];
			ctx.unsubscribeReply('talk', key);
			const item = thinkNickname(msg, ctx, seen);
			if (item == null) return { reaction: 'confused' };
			const target = data.target;
			const text =
				target != null
					? extSerifs.core.adanaOtherAgain(target, item)
					: extSerifs.core.adanaAgain(item, msg.friend.name);
			proposeNickname(msg, ctx, text, {
				name: item,
				seen: [...seen, item],
				rerolls: (data.rerolls ?? 0) + 1,
				...(target != null ? { target } : {}),
			});
			return { reaction: '🙌' };
		}

		const target = data.target;
		if (msg.includes(NO_WORDS)) {
			void replyWithMention(
				msg,
				target != null ? extSerifs.core.adanaOtherNo(target) : extSerifs.core.adanaNo(msg.friend.name),
			);
		} else if (msg.includes(YES_WORDS)) {
			if (target != null) {
				void replyWithMention(msg, extSerifs.core.adanaOtherOk(target));
			} else {
				msg.friend.updateName(data.name);
				void replyWithMention(msg, ctx.serifs.core.setNameOk(data.name));
			}
		} else {
			ctx.unsubscribeReply('talk', key);
			return false;
		}

		ctx.unsubscribeReply('talk', key);
		return { reaction: '🙌' };
	};

	return {
		talkReactions,
		talkContextHook,
	};
}

export * from './nickname.js';
export * from './master-nickname-talk.js';
