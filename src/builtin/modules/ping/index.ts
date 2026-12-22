import type { AiModule, InstalledHooks } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

export function createPingModule(): AiModule<BuiltinModuleContext> {
	return {
		name: 'ping',
		install(): InstalledHooks {
			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (msg.text && msg.text.includes('ping')) {
						void msg.reply('PONG!', { immediate: true });
						return true;
					}
					return false;
				},
			};
		},
	};
}
