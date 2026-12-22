import type { AiModule, InstalledHooks } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

export interface DiceModuleOptions {
	readonly rng?: (() => number) | undefined;
}

export function createDiceModule(options: DiceModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const rng = options.rng ?? Math.random;
	return {
		name: 'dice',
		install(ctx): InstalledHooks {
			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.text) return false;

					const query = msg.text.match(/([0-9]+)[dD]([0-9]+)/);
					if (!query || !query[1] || !query[2]) return false;

					const times = parseInt(query[1], 10);
					const dice = parseInt(query[2], 10);

					if (times < 1 || times > 10) return false;
					if (dice < 2 || dice > 1000) return false;

					const results: number[] = [];
					for (let i = 0; i < times; i++) {
						results.push(Math.floor(rng() * dice) + 1);
					}

					void msg.reply(ctx.serifs.dice.done(results.join(' ')));
					return true;
				},
			};
		},
	};
}
