import type { AiModule, InstalledHooks } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

const HANDS: readonly (string | readonly [string, string])[] = [
	'👏', '👍', '👎', '👊', '✊',
	['🤛', '🤜'], ['🤜', '🤛'],
	'🤞', '✌', '🤟', '🤘', '👌',
	'👈', '👉', ['👈', '👉'], ['👉', '👈'],
	'👆', '👇', '☝', ['✋', '🤚'],
	'🖐', '🖖', '👋', '🤙', '💪',
	['💪', '✌'], '🖕',
];

const FACES: readonly string[] = [
	'😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '☺️', '😊',
	'😇', '🙂', '🙃', '😉', '😌', '😍', '🥰', '😘', '😗', '😙',
	'😚', '😋', '😛', '😝', '😜', '🤪', '🤨', '🧐', '🤓', '😎',
	'🤩', '🥳', '😏', '😒', '😞', '😔', '😟', '😕', '🙁', '☹️',
	'😣', '😖', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡',
	'🤬', '🤯', '😳', '😱', '😨', '😰', '😥', '😓', '🤗', '🤔',
	'🤭', '🤫', '🤥', '😶', '😐', '😑', '😬', '🙄', '😯', '😦',
	'😧', '😮', '😲', '😴', '🤤', '😪', '😵', '🤐', '🥴', '🤢',
	'🤮', '🤧', '😷', '🤒', '🤕', '🤑', '🤠', '🗿', '🤖', '👽',
];

export interface EmojiModuleOptions {
	readonly rng?: (() => number) | undefined;
}

export function createEmojiModule(options: EmojiModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const rng = options.rng ?? Math.random;
	return {
		name: 'emoji',
		install(ctx): InstalledHooks {
			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (msg.includes(['顔文字', '絵文字', 'emoji', '福笑い'])) {
						const hand = HANDS[Math.floor(rng() * HANDS.length)] ?? '👋';
						const face = FACES[Math.floor(rng() * FACES.length)] ?? '😀';
						const emoji = Array.isArray(hand) ? `${hand[0]}${face}${hand[1]}` : `${hand}${face}${hand}`;
						void msg.reply(ctx.serifs.emoji.suggest(emoji));
						return true;
					}
					return false;
				},
			};
		},
	};
}
