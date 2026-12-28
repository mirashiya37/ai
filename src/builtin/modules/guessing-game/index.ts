import { randomUUID } from 'node:crypto';
import type { AiModule, InstalledHooks, Note } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

interface GuessingSessionData extends Record<string, unknown> {
	userId: string;
	secret: number;
	tries: number[];
	isEnded: boolean;
	startedAt: number;
	endedAt: number | null;
}

interface GuessingContextData {
	readonly sessionId?: string | undefined;
}

export interface GuessingGameModuleOptions {
	readonly rng?: (() => number) | undefined;
}

export function createGuessingGameModule(
	options: GuessingGameModuleOptions = {},
): AiModule<BuiltinModuleContext> {
	const rng = options.rng ?? Math.random;

	return {
		name: 'guessing-game',
		install(ctx): InstalledHooks {
			const findActiveSession = (userId: string, sessionId?: string) => {
				const active = ctx.repos.gameSessions.listByType('guessing', 'active');
				if (sessionId) {
					const byId = active.find((s) => s.id === sessionId);
					if (byId) return byId;
				}
				return active.find((s) => (s.data as Partial<GuessingSessionData>).userId === userId);
			};

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.includes(['数当て', '数あて'])) return false;

					const now = ctx.clock.nowMs();
					const secret = Math.floor(rng() * 100);
					const sessionId = randomUUID();
					const sessionData: GuessingSessionData = {
						userId: msg.userId,
						secret,
						tries: [],
						isEnded: false,
						startedAt: now,
						endedAt: null,
					};

					ctx.repos.gameSessions.upsert({
						id: sessionId,
						gameType: 'guessing',
						status: 'active',
						data: sessionData,
						createdAt: now,
						updatedAt: now,
					});

					const reply = await msg.reply(ctx.serifs.guessingGame.started);
					const targetId = msg.isChat ? msg.userId : (reply as Note | undefined)?.id;
					if (targetId) {
						ctx.subscribeReply('guessing-game', msg.userId, msg.isChat, targetId, {
							sessionId,
						} satisfies GuessingContextData);
					}

					return true;
				},

				contextHook: async (key, rawMsg, rawData) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.text) return undefined;

					const ctxData = rawData as GuessingContextData | undefined;
					if (typeof key === 'string' && key !== msg.userId && !ctxData?.sessionId) {
						return false;
					}
					const record = findActiveSession(msg.userId, ctxData?.sessionId);
					if (!record) {
						ctx.unsubscribeReply('guessing-game', key);
						return undefined;
					}

					const exist = record.data as GuessingSessionData;
					if (exist.userId !== msg.userId) return false;
					const now = ctx.clock.nowMs();

					if (msg.text.includes('やめ')) {
						void msg.reply(ctx.serifs.guessingGame.cancel);
						exist.isEnded = true;
						exist.endedAt = now;
						ctx.repos.gameSessions.upsert({
							...record,
							status: 'ended',
							data: exist,
							updatedAt: now,
						});
						ctx.unsubscribeReply('guessing-game', key);
						return undefined;
					}

					const guess = msg.extractedText.match(/[0-9]+/);
					if (!guess?.[0]) {
						const reply = await msg.reply(ctx.serifs.guessingGame.nan);
						const targetId = msg.isChat ? msg.userId : (reply as Note | undefined)?.id;
						if (targetId) {
							ctx.unsubscribeReply('guessing-game', key);
							ctx.subscribeReply('guessing-game', msg.userId, msg.isChat, targetId, {
								sessionId: record.id,
							} satisfies GuessingContextData);
						}
						return undefined;
					}

					if (guess[0].length > 3) return undefined;

					const g = parseInt(guess[0], 10);
					const firstTime = !exist.tries.includes(g);
					exist.tries.push(g);

					let text: string;
					let end = false;

					if (exist.secret < g) {
						text = firstTime
							? ctx.serifs.guessingGame.less(g)
							: ctx.serifs.guessingGame.lessAgain(g);
					} else if (exist.secret > g) {
						text = firstTime
							? ctx.serifs.guessingGame.grater(g)
							: ctx.serifs.guessingGame.graterAgain(g);
					} else {
						end = true;
						text = ctx.serifs.guessingGame.congrats(exist.tries.length);
					}

					if (end) {
						exist.isEnded = true;
						exist.endedAt = now;
						ctx.unsubscribeReply('guessing-game', key);
					}

					ctx.repos.gameSessions.upsert({
						...record,
						status: end ? 'ended' : 'active',
						data: exist,
						updatedAt: now,
					});

					const reply = await msg.reply(text);
					if (!end) {
						const targetId = msg.isChat ? msg.userId : (reply as Note | undefined)?.id;
						if (targetId) {
							ctx.unsubscribeReply('guessing-game', key);
							ctx.subscribeReply('guessing-game', msg.userId, msg.isChat, targetId, {
								sessionId: record.id,
							} satisfies GuessingContextData);
						}
					} else if (ctx.extensions.onGameWin) {
						try {
							await ctx.extensions.onGameWin(
								{ game: 'guessing-game', userId: msg.userId, friend: msg.friend },
								ctx,
							);
						} catch (err) {
							ctx.log('guessing-game', `onGameWin hook failed: ${String(err)}`);
						}
					}
					return undefined;
				},
			};
		},
	};
}
