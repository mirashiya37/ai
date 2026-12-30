import { Worker } from 'node:worker_threads';
import type { AiModule, InstalledHooks, Note, User } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';
import type { WorkerRequest, WorkerResponse } from './worker.js';

const TITLES = [
	'さん', 'サン', 'ｻﾝ', '㌠',
	'ちゃん', 'チャン', 'ﾁｬﾝ',
	'君', 'くん', 'クン', 'ｸﾝ',
	'先生', 'せんせい', 'センセイ', 'ｾﾝｾｲ',
] as const;

interface ReversiGamePayload {
	readonly id: string;
	readonly user1Id: string;
	readonly user2Id: string;
	readonly user1: User;
	readonly user2: User;
	readonly black: number;
	readonly map: string[];
	readonly isLlotheo: boolean;
	readonly canPutEverywhere: boolean;
	readonly loopedBoard: boolean;
	readonly surrendered?: string | null | undefined;
	readonly surrenderedUserId?: string | null | undefined;
}

interface ReversiFormItem {
	readonly id: string;
	readonly type: string;
	readonly label: string;
	value: boolean | number;
	readonly items?: readonly { readonly label: string; readonly value: number }[];
}

export interface ReversiModuleOptions {
	readonly thinkTimeoutMs?: number | undefined;
	readonly putDelayMs?: number | undefined;
	readonly readyDelayMs?: number | undefined;
}

function formatOpponentName(user: User, host: string, neutralize: (text: string) => string): string {
	const rawName = user.name || user.username;
	const safeName = neutralize(rawName);
	const suffix = TITLES.some((t) => rawName.endsWith(t)) ? '' : 'さん';
	const acct = user.host ? `@${user.username}@${user.host}` : `@${user.username}`;
	return `?[${safeName}](${host}/${acct})${suffix}`;
}

export function createReversiModule(options: ReversiModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const thinkTimeoutMs = options.thinkTimeoutMs ?? 30_000;
	const putDelayMs = options.putDelayMs ?? 500;
	const readyDelayMs = options.readyDelayMs ?? 1_000;

	return {
		name: 'reversi',
		install(ctx): InstalledHooks {
			const policy = ctx.extensions.reversiPolicy;
			const defaultStrength = policy?.defaultStrength ?? 4;

			const activeCleanups = new Set<() => Promise<void>>();
			const activeGameIds = new Set<string>();

			const startGameSession = (initialGame: ReversiGamePayload) => {
				if (activeGameIds.has(initialGame.id)) return;
				activeGameIds.add(initialGame.id);

				const opponentId = initialGame.user1Id !== ctx.account.id ? initialGame.user1Id : initialGame.user2Id;
				const friend = ctx.lookupFriend(opponentId);
				let strength = defaultStrength;
				if (friend) {
					strength = friend.reversiStrength ?? defaultStrength;
					friend.updateReversiStrength(null);
				}

				ctx.log('reversi', `enter reversi game room: ${initialGame.id}`);

				const gw = ctx.connectToChannel('reversiGame', { gameId: initialGame.id });
				const form: ReversiFormItem[] = [
					{
						id: 'publish',
						type: 'switch',
						label: '藍が対局情報を投稿するのを許可',
						value: true,
					},
					{
						id: 'strength',
						type: 'radio',
						label: '強さ',
						value: strength,
						items: [
							{ label: '接待', value: 0 },
							{ label: 'かんたん', value: 2 },
							{ label: 'ふつう', value: 3 },
							{ label: 'むずかしい', value: 4 },
							{ label: '藍の本気', value: 5 },
						],
					},
				];

				let currentGame = initialGame;
				let startedNote: Note | null = null;
				let worker: Worker | null = null;
				let thinkTimer: ReturnType<typeof setTimeout> | null = null;
				let readyTimer: ReturnType<typeof setTimeout> | null = null;
				const putQueue: number[] = [];
				let putInFlight: ReturnType<typeof setTimeout> | null = null;
				const appliedOps = new Set<string>();
				let disposed = false;

				const getStrength = (): number => Number(form.find((f) => f.id === 'strength')?.value ?? defaultStrength);
				const allowPost = (): boolean => Boolean(form.find((f) => f.id === 'publish')?.value ?? true);
				const isSettai = (): boolean => getStrength() === 0;
				const opponentUser = (): User =>
					currentGame.user1Id === ctx.account.id ? currentGame.user2 : currentGame.user1;

				const postStatus = async (baseText: string, renoteNote?: Note | null): Promise<Note | null> => {
					if (!allowPost()) return null;
					const text = policy?.formatPostText ? policy.formatPostText(baseText) : baseText;
					try {
						return await ctx.post({
							text,
							visibility: 'home',
							...(renoteNote ? { renoteId: renoteNote.id } : {}),
						});
					} catch (err) {
						ctx.log('reversi', `Failed to post game status: ${String(err)}`);
						return null;
					}
				};

				let offReconnect: (() => void) | null = null;

				const cleanup = async (): Promise<void> => {
					if (disposed) return;
					disposed = true;
					activeCleanups.delete(cleanup);
					activeGameIds.delete(initialGame.id);
					offReconnect?.();
					offReconnect = null;

					if (thinkTimer) {
						clearTimeout(thinkTimer);
						thinkTimer = null;
					}
					if (readyTimer) {
						clearTimeout(readyTimer);
						readyTimer = null;
					}
					if (putInFlight) {
						clearTimeout(putInFlight);
						putInFlight = null;
					}
					putQueue.length = 0;

					gw.dispose();

					if (worker) {
						const w = worker;
						worker = null;
						await w.terminate().catch(() => {});
					}
				};

				const surrenderAndCleanup = async (reason: string): Promise<void> => {
					if (disposed) return;
					ctx.log('reversi', `${reason} (game=${currentGame.id}); surrendering and cleaning up.`);
					const gameId = currentGame.id;
					await cleanup();
					try {
						await ctx.client.api('reversi/surrender', { gameId });
					} catch {
						// ignore API errors during abort
					}
				};

				const drainPutQueue = (expectedWorker: Worker) => {
					if (putInFlight || disposed || worker !== expectedWorker) return;
					const nextPos = putQueue.shift();
					if (nextPos === undefined) return;
					putInFlight = setTimeout(() => {
						putInFlight = null;
						if (disposed || worker !== expectedWorker) return;
						const opId = Math.random().toString(36).slice(2);
						appliedOps.add(opId);
						gw.send('putStone', { pos: nextPos, id: opId });
						drainPutQueue(expectedWorker);
					}, putDelayMs);
				};

				// 設計書 §4.1: ストリーム再接続時は盤面不整合を防ぐため安全に Worker を terminate して片付ける
				offReconnect = ctx.onStreamReconnect(() => {
					void cleanup();
				});

				activeCleanups.add(cleanup);

				const clearThinkTimeout = () => {
					if (thinkTimer) {
						clearTimeout(thinkTimer);
						thinkTimer = null;
					}
				};

				const armThinkTimeout = () => {
					clearThinkTimeout();
					thinkTimer = setTimeout(() => {
						void surrenderAndCleanup('Worker think timed out');
					}, thinkTimeoutMs);
				};

				const sendToWorker = (req: WorkerRequest) => {
					if (!worker || disposed) return;
					armThinkTimeout();
					worker.postMessage(req);
				};

				gw.on('*', (message: { type: string; body: Record<string, unknown> }) => {
					if (disposed) return;

					if (message.type === 'updateSettings') {
						if (message.body.key === 'canPutEverywhere') {
							gw.send('ready', message.body.value !== true);
						}
						return;
					}

					if (message.type === 'updateForm') {
						const item = form.find((f) => f.id === message.body.id);
						if (item && (typeof message.body.value === 'boolean' || typeof message.body.value === 'number')) {
							item.value = message.body.value;
						}
						return;
					}

					if (message.type === 'started') {
						const game = message.body.game as ReversiGamePayload;
						currentGame = game;
						if (game.canPutEverywhere) {
							void cleanup();
							return;
						}

						const oppName = formatOpponentName(opponentUser(), ctx.config.host, (s) => ctx.mfm.neutralize(s));
						const startText = isSettai()
							? ctx.serifs.reversi.startedSettai(oppName)
							: ctx.serifs.reversi.started(oppName, getStrength());
						const url = `${ctx.config.host}/reversi/g/${game.id}`;
						void postStatus(`${startText}\n→[観戦する](${url})`).then((note) => {
							startedNote = note;
						});

						const botColor =
							(game.user1Id === ctx.account.id && game.black === 1) ||
							(game.user2Id === ctx.account.id && game.black === 2);

						if (worker) {
							const prevWorker = worker;
							worker = null;
							prevWorker.removeAllListeners();
							void prevWorker.terminate().catch(() => {});
						}
						if (putInFlight) {
							clearTimeout(putInFlight);
							putInFlight = null;
						}
						putQueue.length = 0;

						const currentWorker = new Worker(new URL('./worker.js', import.meta.url));
						worker = currentWorker;
						currentWorker.on('message', (res: WorkerResponse) => {
							if (disposed || worker !== currentWorker) return;
							clearThinkTimeout();
							if (res.type === 'move') {
								putQueue.push(res.pos);
								drainPutQueue(currentWorker);
							}
						});
						currentWorker.on('error', (err) => {
							if (disposed || worker !== currentWorker) return;
							void surrenderAndCleanup(`Worker error: ${String(err)}`);
						});
						currentWorker.on('exit', (code) => {
							if (!disposed && worker === currentWorker && code !== 0) {
								void surrenderAndCleanup(`Worker exited abnormally (${code})`);
							}
						});

						sendToWorker({
							type: 'init',
							map: game.map,
							opts: {
								isLlotheo: game.isLlotheo,
								canPutEverywhere: game.canPutEverywhere,
								loopedBoard: game.loopedBoard,
							},
							botColor,
							strength: getStrength(),
						});
						return;
					}

					if (message.type === 'log') {
						const logId = typeof message.body.id === 'string' ? message.body.id : null;
						if (logId && appliedOps.has(logId)) return;
						if (message.body.operation === 'put' && typeof message.body.pos === 'number') {
							sendToWorker({ type: 'applyMove', pos: message.body.pos });
						}
						return;
					}

					if (message.type === 'ended') {
						const endGame = (message.body.game as ReversiGamePayload | undefined) ?? currentGame;
						const winnerId = (message.body.winnerId as string | null | undefined) ?? null;
						const opp = opponentUser();
						const oppName = formatOpponentName(opp, ctx.config.host, (s) => ctx.mfm.neutralize(s));

						let text: string;
						const surrendered = endGame.surrenderedUserId ?? endGame.surrendered;
						if (surrendered && surrendered !== ctx.account.id) {
							text = isSettai()
								? ctx.serifs.reversi.settaiButYouSurrendered(oppName)
								: ctx.serifs.reversi.youSurrendered(oppName);
						} else if (winnerId) {
							if (winnerId === ctx.account.id) {
								text = isSettai()
									? ctx.serifs.reversi.iWonButSettai(oppName)
									: ctx.serifs.reversi.iWon(oppName);
							} else {
								text = isSettai()
									? ctx.serifs.reversi.iLoseButSettai(oppName)
									: ctx.serifs.reversi.iLose(oppName);
							}
						} else {
							text = isSettai()
								? ctx.serifs.reversi.drawnSettai(oppName)
								: ctx.serifs.reversi.drawn(oppName);
						}

						const oppFriend = ctx.getOrCreateFriend(opp);
						oppFriend.incLoveOncePerDay('reversi', 'lastPlayedAt');

						void (async () => {
							try {
								if (winnerId && winnerId !== ctx.account.id && ctx.extensions.onGameWin) {
									try {
										await ctx.extensions.onGameWin(
											{ game: 'reversi', userId: opp.id, friend: oppFriend },
											ctx,
										);
									} catch (err) {
										ctx.log('reversi', `onGameWin hook failed: ${String(err)}`);
									}
								}
								await postStatus(text, startedNote);
							} finally {
								await cleanup();
							}
						})();
					}
				});

				readyTimer = setTimeout(() => {
					readyTimer = null;
					if (!disposed) {
						gw.send('ready', true);
					}
				}, readyDelayMs);
			};

			if (ctx.config.reversiEnabled) {
				const reversiConn = ctx.useSharedConnection('reversi');

				reversiConn.on('invited', (ev: { user: User }) => {
					ctx.log('reversi', `Someone invited me: @${ev.user.username}`);
					void ctx.client
						.api<ReversiGamePayload | null>('reversi/match', { userId: ev.user.id })
						.then((game) => {
							if (game) startGameSession(game);
						})
						.catch((err) => ctx.log('reversi', `Failed to accept reversi invite: ${String(err)}`));
				});

				reversiConn.on('matched', (ev: { game: ReversiGamePayload }) => {
					startGameSession(ev.game);
				});

				const offPageEvent = ctx.onPageEvent((raw) => {
					const ev = raw as { event?: string; user?: { id?: string } };
					if (ev?.event === 'inviteReversi' && ev.user?.id) {
						void ctx.client
							.api<ReversiGamePayload | null>('reversi/match', { userId: ev.user.id })
							.then((game) => {
								if (game) startGameSession(game);
							})
							.catch((err) => ctx.log('reversi', `Failed pageEvent reversi match: ${String(err)}`));
					}
				});

				ctx.onStop(async () => {
					offPageEvent();
					reversiConn.dispose();
					await Promise.all([...activeCleanups].map((fn) => fn()));
				});
			}

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.includes(['リバーシ', 'オセロ', 'reversi', 'othello'])) {
						return false;
					}

					if (!ctx.config.reversiEnabled) {
						void msg.reply(ctx.serifs.reversi.decline);
						return true;
					}

					void msg.reply(ctx.serifs.reversi.ok);

					const parsedStrength = policy?.parseStrength
						? policy.parseStrength(msg, msg.friend)
						: msg.includes(['接待'])
							? 0
							: undefined;

					if (parsedStrength !== undefined) {
						msg.friend.updateReversiStrength(parsedStrength);
					}

					void ctx.client
						.api<ReversiGamePayload | null>('reversi/match', { userId: msg.userId })
						.then((game) => {
							if (game) startGameSession(game);
						})
						.catch((err) => ctx.log('reversi', `Failed reversi/match: ${String(err)}`));

					return true;
				},
			};
		},
	};
}
