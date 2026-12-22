import type { AiModule, InstalledHooks, Note } from '../../../core/index.js';
import type { BuiltinModuleContext } from '../../runtime/index.js';

export interface WelcomeModuleOptions {
	readonly renoteDelayMs?: number | undefined;
	readonly reactDelayMs?: number | undefined;
}

export function createWelcomeModule(options: WelcomeModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const renoteDelayMs = options.renoteDelayMs ?? 3_000;
	const reactDelayMs = options.reactDelayMs ?? 5_000;

	return {
		name: 'welcome',
		install(ctx): InstalledHooks {
			const tl = ctx.useSharedConnection('localTimeline');
			const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

			const schedule = (delayMs: number, fn: () => Promise<void>) => {
				const timer = setTimeout(() => {
					pendingTimers.delete(timer);
					void fn().catch((err) => ctx.log('welcome', `Failed welcome action: ${String(err)}`));
				}, delayMs);
				pendingTimers.add(timer);
			};

			tl.on('note', (note: Note & { isFirstNote?: boolean }) => {
				if (!note.isFirstNote) return;

				schedule(renoteDelayMs, async () => {
					await ctx.client.api('notes/create', { renoteId: note.id });
				});

				schedule(reactDelayMs, async () => {
					await ctx.client.api('notes/reactions/create', {
						noteId: note.id,
						reaction: 'congrats',
					});
				});
			});

			ctx.onStop(() => {
				for (const timer of pendingTimers) {
					clearTimeout(timer);
				}
				pendingTimers.clear();
				tl.dispose();
			});

			return {};
		},
	};
}
