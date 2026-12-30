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

const CHAT_GUESSING_TTL_MS = 30 * 60 * 1000;

function makeGuessingContextKey(isChat: boolean, userId: string, sessionId: string, targetId: string): string {
	return isChat ? `chat:${userId}:${sessionId}` : `note:${targetId}`;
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
					return active.find((s) => s.id === sessionId);
				}
				return active.find((s) => (s.data as Partial<GuessingSessionData>).userId === userId);
			};

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.includes(['数当て', '数あて'])) return false;

					const now = ctx.clock.nowMs();
					const activeForUser = ctx.repos.gameSessions
						.listByType('guessing', 'active')
						.filter((s) => (s.data as Partial<GuessingSessionData>).userId === msg.userId);
					const liveSession = activeForUser.find((s) => {
						return now - s.updatedAt < CHAT_GUESSING_TTL_MS;
					});
					if (liveSession) {
						void msg.reply(ctx.serifs.guessingGame.alreadyStarted);
						return true;
					}
					for (const stale of activeForUser) {
						const staleData = stale.data as GuessingSessionData;
						staleData.isEnded = true;
						staleData.endedAt = now;
						ctx.repos.gameSessions.upsert({
							...stale,
							status: 'ended',
							data: staleData,
							updatedAt: now,
						});
					}

					const secret = Math.floor(rng() * 101);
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
					const targetId =
						reply !== undefined ? (msg.isChat ? msg.userId : (reply as Note | undefined)?.id) : undefined;
					if (targetId) {
						const key = makeGuessingContextKey(msg.isChat, msg.userId, sessionId, targetId);
						ctx.subscribeReply(
							'guessing-game',
							key,
							msg.isChat,
							targetId,
							{ sessionId } satisfies GuessingContextData,
							msg.isChat ? { ttlMs: CHAT_GUESSING_TTL_MS } : undefined,
						);
					} else {
						sessionData.isEnded = true;
						sessionData.endedAt = now;
						ctx.repos.gameSessions.upsert({
							id: sessionId,
							gameType: 'guessing',
							status: 'ended',
							data: sessionData,
							createdAt: now,
							updatedAt: now,
						});
					}

					return true;
				},

				contextHook: async (key, rawMsg, rawData) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.text) return undefined;

					const ctxData = rawData as GuessingContextData | undefined;
					if (typeof key === 'string' && !key.includes(':') && key !== msg.userId && !ctxData?.sessionId) {
						return false;
					}
					const record = findActiveSession(msg.userId, ctxData?.sessionId);
					if (!record) {
						ctx.unsubscribeReply('guessing-game', key);
						return msg.isChat ? false : undefined;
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
						if (reply !== undefined) {
							const targetId = msg.isChat ? msg.userId : (reply as Note | undefined)?.id;
							if (targetId) {
								ctx.unsubscribeReply('guessing-game', key);
								const nextKey = makeGuessingContextKey(msg.isChat, msg.userId, record.id, targetId);
								ctx.subscribeReply(
									'guessing-game',
									nextKey,
									msg.isChat,
									targetId,
									{ sessionId: record.id } satisfies GuessingContextData,
									msg.isChat ? { ttlMs: CHAT_GUESSING_TTL_MS } : undefined,
								);
							}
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
						if (reply !== undefined) {
							const targetId = msg.isChat ? msg.userId : (reply as Note | undefined)?.id;
							if (targetId) {
								ctx.unsubscribeReply('guessing-game', key);
								const nextKey = makeGuessingContextKey(msg.isChat, msg.userId, record.id, targetId);
								ctx.subscribeReply(
									'guessing-game',
									nextKey,
									msg.isChat,
									targetId,
									{ sessionId: record.id } satisfies GuessingContextData,
									msg.isChat ? { ttlMs: CHAT_GUESSING_TTL_MS } : undefined,
								);
							}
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
