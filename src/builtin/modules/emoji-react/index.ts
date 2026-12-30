import { parse } from 'twemoji-parser';
import type { AiModule, InstalledHooks, Note } from '../../../core/index.js';
import { includes, type BuiltinModuleContext } from '../../runtime/index.js';

export interface EmojiReactModuleOptions {
	readonly reactDelayMs?: number | undefined;
}

export function createEmojiReactModule(options: EmojiReactModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const reactDelayMs = options.reactDelayMs ?? 1_500;

	return {
		name: 'emoji-react',
		install(ctx): InstalledHooks {
			const htl = ctx.useSharedConnection('homeTimeline');
			const policy = ctx.extensions.emojiReactPolicy;
			const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

			const sendReaction = (noteId: string, reaction: string, immediate = false) => {
				const fire = () => {
					void ctx.client
						.api('notes/reactions/create', { noteId, reaction })
						.catch((err) => ctx.log('emoji-react', `Failed to react to ${noteId}: ${String(err)}`));
				};
				if (immediate || reactDelayMs <= 0) {
					fire();
					return;
				}
				const timer = setTimeout(() => {
					pendingTimers.delete(timer);
					fire();
				}, reactDelayMs);
				pendingTimers.add(timer);
			};

			const detectDefaultReaction = (note: Note): { reaction: string; immediate: boolean } | null => {
				const text = note.text;
				if (!text) return null;

				const customEmojis = text.match(/:([^\n:]+?):/g);
				if (customEmojis && customEmojis.length > 0) {
					if (!customEmojis.every((val, _, arr) => val === arr[0])) return null;
					return { reaction: customEmojis[0]!, immediate: false };
				}

				const emojis = parse(text).map((x) => x.text);
				if (emojis.length > 0) {
					if (!emojis.every((val, _, arr) => val === arr[0])) return null;
					const first = emojis[0]!;
					switch (first) {
						case '✊':
							return { reaction: '🖐', immediate: true };
						case '✌':
							return { reaction: '✊', immediate: true };
						case '🖐':
						case '✋':
							return { reaction: '✌', immediate: true };
						default:
							return { reaction: first, immediate: false };
					}
				}

				if (includes(text, ['ぴざ'])) return { reaction: '🍕', immediate: false };
				if (includes(text, ['ぷりん'])) return { reaction: '🍮', immediate: false };
				if (includes(text, ['寿司', 'sushi']) || text === 'すし') return { reaction: '🍣', immediate: false };
				if (includes(text, ['藍'])) return { reaction: '🙌', immediate: false };
				return null;
			};

			htl.on('note', (note: Note) => {
				if (note.reply != null) return;
				if (note.text == null) return;
				if (note.text.includes('@')) return;

				const detected = detectDefaultReaction(note);

				void (async () => {
					try {
						const resolved = policy?.resolveReaction
							? await policy.resolveReaction(note, detected?.reaction ?? null, ctx)
							: (detected?.reaction ?? null);
						if (!resolved) return;
						const reaction = typeof resolved === 'string' ? resolved : resolved.reaction;
						const immediate =
							typeof resolved === 'string'
								? (detected?.immediate ?? false)
								: (resolved.immediate ?? detected?.immediate ?? false);
						if (!reaction) return;
						sendReaction(note.id, reaction, immediate);
					} catch (err) {
						ctx.log('emoji-react', `Failed resolving reaction for ${note.id}: ${String(err)}`);
					}
				})();
			});

			ctx.onStop(() => {
				for (const timer of pendingTimers) clearTimeout(timer);
				pendingTimers.clear();
				htl.dispose();
			});

			return {};
		},
	};
}
