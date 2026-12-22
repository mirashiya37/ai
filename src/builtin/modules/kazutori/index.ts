import type { AiModule, GameSessionRecord, InstalledHooks } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

interface KazutoriVote {
	readonly user: {
		readonly id: string;
		readonly username: string;
		readonly host: string | null;
	};
	readonly number: number;
}

interface KazutoriGameData extends Record<string, unknown> {
	votes: KazutoriVote[];
	isEnded: boolean;
	startedAt: number;
	postId: string;
}

export interface KazutoriModuleOptions {
	readonly crawlIntervalMs?: number | undefined;
}

function formatAcct(user: { username: string; host?: string | null }): string {
	return user.host ? `@${user.username}@${user.host}` : `@${user.username}`;
}

export function createKazutoriModule(options: KazutoriModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const crawlIntervalMs = options.crawlIntervalMs ?? 1_000;

	return {
		name: 'kazutori',
		install(ctx): InstalledHooks {
			const policy = ctx.extensions.kazutoriPolicy;
			const limitMinutes = policy?.limitMinutes ?? 10;
			let starting = false;

			const finishGame = async (record: GameSessionRecord) => {
				const game = record.data as KazutoriGameData;
				game.isEnded = true;
				ctx.repos.gameSessions.upsert({
					...record,
					status: 'ended',
					data: game,
					updatedAt: ctx.clock.nowMs(),
				});

				ctx.unsubscribeReply('kazutori', null);
				ctx.log('kazutori', 'Kazutori game finished');

				if (game.votes.length <= 1) {
					await ctx.post({
						text: ctx.serifs.kazutori.onagare,
						renoteId: game.postId,
					});
					return;
				}

				const results: string[] = [];
				let winner: KazutoriVote['user'] | null = null;

				for (let i = 100; i >= 0; i--) {
					const users = game.votes.filter((v) => v.number === i).map((v) => v.user);
					if (users.length === 1) {
						const onlyUser = users[0]!;
						if (winner === null) {
							winner = onlyUser;
							const icon = i === 100 ? '💯' : '🎉';
							results.push(`${icon} **${i}**: $[jelly ${formatAcct(onlyUser)}]`);
						} else {
							results.push(`➖ ${i}: ${formatAcct(onlyUser)}`);
						}
					} else if (users.length > 1) {
						results.push(`❌ ${i}: ${users.map((u) => formatAcct(u)).join(' ')}`);
					}
				}

				const winnerFriend = winner ? ctx.lookupFriend(winner.id) : null;
				const name = winnerFriend ? winnerFriend.name : null;

				const text =
					`${results.join('\n')}\n\n` +
					(winner
						? ctx.serifs.kazutori.finishWithWinner(formatAcct(winner), name)
						: ctx.serifs.kazutori.finishWithNoWinner);

				await ctx.post({
					text,
					cw: ctx.serifs.kazutori.finish,
					renoteId: game.postId,
				});

				if (winner && ctx.extensions.onGameWin) {
					try {
						await ctx.extensions.onGameWin(
							{ game: 'kazutori', userId: winner.id, friend: winnerFriend },
							ctx,
						);
					} catch (err) {
						ctx.log('kazutori', `onGameWin hook failed: ${String(err)}`);
					}
				}
			};

			const crawlGameEnd = async () => {
				const active = ctx.repos.gameSessions.listByType('kazutori', 'active');
				const record = active[0];
				if (!record) return;

				const game = record.data as KazutoriGameData;
				if (ctx.clock.nowMs() - game.startedAt >= limitMinutes * 60 * 1000) {
					await finishGame(record);
				}
			};

			ctx.scheduler.registerIntervalJob('kazutori.crawl', {
				minMs: crawlIntervalMs,
				maxMs: crawlIntervalMs,
				runImmediately: true,
				onRun: crawlGameEnd,
			});

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.includes(['数取り'])) return false;

					const all = ctx.repos.gameSessions.listByType('kazutori');
					const recent = all.length === 0 ? null : all[all.length - 1]!;

					if (recent) {
						const recentData = recent.data as KazutoriGameData;
						if (!recentData.isEnded) {
							void msg.reply(ctx.serifs.kazutori.alreadyStarted, {
								renote: recentData.postId,
							});
							return true;
						}

						if (ctx.clock.nowMs() - recentData.startedAt < 60 * 60 * 1000) {
							void msg.reply(ctx.serifs.kazutori.matakondo);
							return true;
						}
					}

					if (starting) return true;
					starting = true;
					try {
						const post = await ctx.post({
							text: ctx.serifs.kazutori.intro(limitMinutes),
						});

						const now = ctx.clock.nowMs();
						const gameData: KazutoriGameData = {
							votes: [],
							isEnded: false,
							startedAt: now,
							postId: post.id,
						};

						ctx.repos.gameSessions.upsert({
							id: post.id,
							gameType: 'kazutori',
							status: 'active',
							data: gameData,
							createdAt: now,
							updatedAt: now,
						});

						ctx.subscribeReply('kazutori', null, false, post.id);
						ctx.log('kazutori', 'New kazutori game started');
						await policy?.onGameStarted?.(post.id, limitMinutes, ctx);
						return true;
					} finally {
						starting = false;
					}
				},

				contextHook: async (_key, rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.text) {
						return { reaction: 'hmm' };
					}

					const active = ctx.repos.gameSessions.listByType('kazutori', 'active');
					const record = active[0];
					if (!record) return;

					const game = record.data as KazutoriGameData;

					if (game.votes.some((v) => v.user.id === msg.userId)) {
						return { reaction: 'confused' };
					}

					const match = msg.extractedText.match(/[0-9]+/);
					if (!match?.[0]) {
						return { reaction: 'hmm' };
					}

					const num = parseInt(match[0], 10);
					if (!Number.isInteger(num)) {
						return { reaction: 'hmm' };
					}
					if (num < 0 || num > 100) {
						return { reaction: 'confused' };
					}

					ctx.log('kazutori', `Voted ${num} by ${msg.user.id}`);
					game.votes.push({
						user: {
							id: msg.user.id,
							username: msg.user.username,
							host: msg.user.host,
						},
						number: num,
					});

					ctx.repos.gameSessions.upsert({
						...record,
						data: game,
						updatedAt: ctx.clock.nowMs(),
					});

					return { reaction: 'like' };
				},
			};
		},
	};
}
