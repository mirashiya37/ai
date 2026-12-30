import type {
	BuiltinModuleContext,
	GameWinEvent,
	KazutoriPolicy,
	ReversiPolicy,
} from '../../builtin/runtime/index.js';
import { startKazutoriGame } from '../../builtin/index.js';
import { extSerifs } from '../serifs-ext.js';

export const KAZUTORI_EXT_LIMIT_MINUTES = 15;
export const KAZUTORI_AUTO_START_INTERVAL_MS = 60 * 60 * 1000;
export const KAZUTORI_AUTO_START_RATE = 0.05;
export const KAZUTORI_AUTO_START_HOUR_MIN = 8;
export const KAZUTORI_AUTO_START_HOUR_MAX = 23;

interface KazutoriExtData {
	postId: string;
	limitMinutes?: number | undefined;
	reminded5m?: boolean | undefined;
	reminded1m?: boolean | undefined;
	[key: string]: unknown;
}

export interface GameExtensionOptions {
	readonly rng?: (() => number) | undefined;
	readonly autoStartIntervalMs?: number | undefined;
}

export interface GameExtensionResult {
	readonly kazutoriPolicy: KazutoriPolicy;
	readonly reversiPolicy: ReversiPolicy;
	readonly onGameWin: (event: GameWinEvent, ctx: BuiltinModuleContext) => void;
	readonly registerExtraJobs: (ctx: BuiltinModuleContext) => void;
	readonly tryAutoStartKazutori: (ctx: BuiltinModuleContext, rng?: () => number) => Promise<boolean>;
}

export function createGameExtension(options: GameExtensionOptions = {}): GameExtensionResult {
	const defaultRng = options.rng ?? Math.random;
	const autoStartIntervalMs = options.autoStartIntervalMs ?? KAZUTORI_AUTO_START_INTERVAL_MS;

	const kazutoriPolicy: KazutoriPolicy = {
		limitMinutes: KAZUTORI_EXT_LIMIT_MINUTES,
		onCrawlTick: async (record, elapsedMs, ctx) => {
			// 最新のレコードを読み直してフラグを先に永続化し、await 中の並行投票を消さないようにする
			const fresh = ctx.repos.gameSessions
				.listByType('kazutori', 'active')
				.find((r) => r.id === record.id);
			if (!fresh) return;
			const data = fresh.data as KazutoriExtData;
			const limit = typeof data.limitMinutes === 'number' ? data.limitMinutes : KAZUTORI_EXT_LIMIT_MINUTES;

			if (elapsedMs >= (limit - 1) * 60 * 1000 && !data.reminded1m) {
				ctx.repos.gameSessions.upsert({
					...fresh,
					data: { ...data, reminded1m: true, reminded5m: true },
				});
				try {
					await ctx.post({
						text: extSerifs.kazutori.remind1m,
						renoteId: data.postId,
					});
				} catch (err) {
					ctx.log('kazutori', `Failed to post 1m kazutori reminder: ${String(err)}`);
				}
				return;
			}

			if (elapsedMs >= (limit - 5) * 60 * 1000 && !data.reminded5m) {
				ctx.repos.gameSessions.upsert({
					...fresh,
					data: { ...data, reminded5m: true },
				});
				try {
					await ctx.post({ renoteId: data.postId });
				} catch (err) {
					ctx.log('kazutori', `Failed to post 5m kazutori reminder: ${String(err)}`);
				}
			}
		},
	};

	const reversiPolicy: ReversiPolicy = {
		defaultStrength: 3,
		parseStrength: (msg) => {
			let strength: number | undefined = undefined;
			if (msg.includes(['接待'])) {
				strength = 0;
			}
			if (msg.includes(['簡単', 'かんたん', '易しい', 'やさしい', '手加減', 'easy', 'やさしく', '優しく'])) {
				strength = 2;
			}
			if (msg.includes(['ふつう', '普通', 'normal'])) {
				strength = 3;
			}
			if (msg.includes(['難しい', 'むずかしい', '死', '鬼', '地獄', 'hard', 'つよい', '強い', '強く', 'つよく'])) {
				strength = 4;
			}
			if (msg.includes(['藍']) && msg.includes(['本気'])) {
				strength = 5;
			}
			return strength;
		},
		formatPostText: (baseText) => (baseText.includes('#aiReversi') ? baseText : `${baseText} #aiReversi`),
	};

	const onGameWin = (event: GameWinEvent): void => {
		if (!event.friend || event.game === 'reversi') return;
		event.friend.incLoveOncePerDay(event.game, 'lastWonAt');
	};

	const tryAutoStartKazutori = async (
		ctx: BuiltinModuleContext,
		rng: () => number = defaultRng,
	): Promise<boolean> => {
		const { hour } = ctx.clock.jstParts();
		if (hour < KAZUTORI_AUTO_START_HOUR_MIN || hour > KAZUTORI_AUTO_START_HOUR_MAX) return false;
		if (rng() >= KAZUTORI_AUTO_START_RATE) return false;

		try {
			const res = await startKazutoriGame(ctx, { limitMinutes: KAZUTORI_EXT_LIMIT_MINUTES });
			return res.started;
		} catch (err) {
			ctx.log('kazutori', `Failed to auto-start kazutori game: ${String(err)}`);
			return false;
		}
	};

	const registerExtraJobs = (ctx: BuiltinModuleContext): void => {
		ctx.scheduler.registerIntervalJob('kazutori.auto-start', {
			minMs: autoStartIntervalMs,
			maxMs: autoStartIntervalMs,
			runImmediately: false,
			onRun: async () => {
				await tryAutoStartKazutori(ctx, defaultRng);
			},
		});
	};

	return {
		kazutoriPolicy,
		reversiPolicy,
		onGameWin,
		registerExtraJobs,
		tryAutoStartKazutori,
	};
}
