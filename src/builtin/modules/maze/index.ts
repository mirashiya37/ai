import type { AiModule, InstalledHooks, NoteFile } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';
import { genMaze } from './gen-maze.js';
import type { MazeComplexity } from './maze.js';
import { renderMazeAsync, type RenderMazeOptions } from './render-maze.js';

export interface MazeModuleOptions {
	readonly replyDelayMs?: number | undefined;
	readonly renderOptions?: RenderMazeOptions | undefined;
}

export function createMazeModule(options: MazeModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const replyDelayMs = options.replyDelayMs ?? 3_000;

	return {
		name: 'maze',
		install(ctx): InstalledHooks {
			const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

			const genMazeFile = async (seed: string | number, size?: MazeComplexity | null): Promise<NoteFile> => {
				ctx.log('maze', 'Maze generating...');
				const maze = genMaze(seed, size);

				ctx.log('maze', 'Maze rendering...');
				const data = await renderMazeAsync(seed, maze, ctx.render, options.renderOptions);

				ctx.log('maze', 'Image uploading...');
				return await ctx.client.upload<NoteFile>(data, {
					filename: 'maze.png',
					contentType: 'image/png',
				});
			};

			const hour = ctx.extensions.scheduleOverrides?.['maze.daily'] ?? 22;
			ctx.scheduler.registerDailyJob('maze.daily', {
				hour,
				legacyKey: { module: 'maze', field: 'lastPosted' },
				onRun: async () => {
					// 不変条件: 定時迷路 seed は legacyJstDateKey (Y-M0-D)
					const dateSeed = ctx.clock.legacyJstDateKey();
					ctx.log('maze', 'Time to maze');
					const file = await genMazeFile(dateSeed);
					ctx.log('maze', 'Posting...');
					await ctx.post({
						text: ctx.serifs.maze.post,
						fileIds: [file.id],
					});
				},
			});

			ctx.onStop(() => {
				for (const timer of pendingTimers) clearTimeout(timer);
				pendingTimers.clear();
			});

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.includes(['迷路'])) return false;

					let size: MazeComplexity | null = null;
					if (msg.includes(['接待'])) size = 'veryEasy';
					if (msg.includes(['簡単', 'かんたん', '易しい', 'やさしい', '小さい', 'ちいさい'])) size = 'easy';
					if (msg.includes(['難しい', 'むずかしい', '複雑な', '大きい', 'おおきい'])) size = 'hard';
					if (msg.includes(['死', '鬼', '地獄'])) size = 'veryHard';
					if (msg.includes(['藍']) && msg.includes(['本気'])) size = 'ai';

					ctx.log('maze', 'Maze requested');
					const seed = ctx.clock.nowMs();
					const timer = setTimeout(() => {
						pendingTimers.delete(timer);
						void (async () => {
							try {
								const file = await genMazeFile(seed, size);
								ctx.log('maze', 'Replying...');
								await msg.reply(ctx.serifs.maze.foryou, { file });
							} catch (err) {
								ctx.log('maze', `Failed to generate/reply maze: ${String(err)}`);
							}
						})();
					}, replyDelayMs);
					pendingTimers.add(timer);

					return { reaction: 'like' };
				},
			};
		},
	};
}
