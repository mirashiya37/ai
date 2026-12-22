import type { AiModule, InstalledHooks } from '../../../core/index.js';
import { genItem } from '../../vocabulary.js';
import type { BuiltinModuleContext } from '../../runtime/index.js';

export interface NotingModuleOptions {
	readonly intervalMs?: number | undefined;
	readonly rng?: (() => number) | undefined;
}

export function createNotingModule(options: NotingModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const intervalMs = options.intervalMs ?? 10 * 60 * 1000;
	const rng = options.rng ?? Math.random;

	return {
		name: 'noting',
		install(ctx): InstalledHooks {
			if (!ctx.config.notingEnabled) return {};

			const policy = ctx.extensions.notingPolicy;
			const probability = policy?.probability ?? 0.04;
			const itemProvider = ctx.extensions.itemProvider ?? ((r: () => number) => genItem(r));

			const post = async () => {
				if (policy?.buildNote) {
					const customText = await policy.buildNote(ctx, rng);
					if (customText !== null) {
						await ctx.post({ text: customText });
						return;
					}
				}

				const notes: readonly (string | (() => string))[] = [
					...ctx.serifs.noting.notes,
					() => ctx.serifs.noting.want(itemProvider(rng, { source: 'noting' })),
					() => ctx.serifs.noting.see(itemProvider(rng, { source: 'noting' })),
					() => ctx.serifs.noting.expire(itemProvider(rng, { source: 'noting' })),
				];

				const chosen = notes[Math.floor(rng() * notes.length)];
				if (!chosen) return;
				const text = typeof chosen === 'function' ? chosen() : chosen;
				await ctx.post({ text });
			};

			ctx.scheduler.registerIntervalJob('noting.periodic', {
				minMs: intervalMs,
				maxMs: intervalMs,
				onRun: async () => {
					if (rng() < probability) {
						await post();
					}
				},
			});

			return {};
		},
	};
}
