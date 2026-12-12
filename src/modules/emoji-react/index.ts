import { bindThis } from '@/decorators.js';
import { parse } from 'twemoji-parser';

import type { Note } from '@/misskey/note.js';
import Module from '@/module.js';
import Stream from '@/stream.js';
import includes from '@/utils/includes.js';
import { sleep } from '@/utils/sleep.js';
import { buildEmojiIndex, pickCustomEmojiReaction, type EmojiIndex } from './custom-emoji.js';

const EMOJI_REFRESH_INTERVAL = 1000 * 60 * 30;
const EMOJI_RETRY_INTERVAL = 1000 * 60;

export default class extends Module {
	public readonly name = 'emoji-react';

	private htl: ReturnType<Stream['useSharedConnection']>;
	private emojiIndex: EmojiIndex | null = null;

	@bindThis
	public install() {
		this.htl = this.ai.connection.useSharedConnection('homeTimeline');
		this.htl.on('note', this.onNote);

		void this.refreshAndSchedule();

		return {};
	}

	@bindThis
	private async refreshAndSchedule() {
		await this.refreshEmojis();
		const delay = this.emojiIndex == null ? EMOJI_RETRY_INTERVAL : EMOJI_REFRESH_INTERVAL;
		const timer = setTimeout(this.refreshAndSchedule, delay);
		timer.unref?.();
	}

	@bindThis
	private async refreshEmojis() {
		try {
			const res = await this.ai.api('emojis') as { emojis?: Array<{ name?: unknown }> } | null;
			if (!Array.isArray(res?.emojis)) {
				this.log('Failed to refresh custom emojis: unexpected response');
				return;
			}
			this.emojiIndex = buildEmojiIndex(res.emojis);
			this.log(`Loaded ${this.emojiIndex.exact.size} custom emojis`);
		} catch (err) {
			this.log(`Failed to refresh custom emojis: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	@bindThis
	private async onNote(note: Note) {
		if (note.userId == "9yk8bsv1ursv0006") return;
		if (note.reply != null) return;
		if (note.cw !== null) return;
		if (note.text == null) return;
		if (note.text.includes('$[blur')) return;
		if (note.text.includes('@')) return; // (自分または他人問わず)メンションっぽかったらreject

		const react = async (reaction: string, immediate = false) => {
			if (!immediate) {
				await sleep(1500);
			}
			this.ai.api('notes/reactions/create', {
				noteId: note.id,
				reaction: reaction
			});
		};

		const customEmoji = pickCustomEmojiReaction(note.text, this.emojiIndex);
		if (customEmoji.kind === 'multiple') return;
		if (customEmoji.kind === 'single') {
			this.log(`Custom emoji detected - ${customEmoji.reaction}`);

			return react(customEmoji.reaction);
		}

		const emojis = parse(note.text).map(x => x.text);
		if (emojis.length > 0) {
			// 絵文字が複数種類ある場合はキャンセル
			if (!emojis.every((val, i, arr) => val === arr[0])) return;

			this.log(`Emoji detected - ${emojis[0]}`);

			let reaction = emojis[0];

			switch (reaction) {
				case '✊': return react('🖐', true);
				case '✌': return react('✊', true);
				case '🖐': case '✋': return react('✌', true);
			}

			return react(reaction);
		}

		if (includes(note.text, ['ぴざ'])) return react(':meow_pizza:');
		if (includes(note.text, ['ぷりん'])) return react('🍮');
		if (includes(note.text, ['寿司', 'sushi']) || note.text === 'すし') return react(':meow_sushi:');
		if (includes(note.text, ['藍'])) return react('🙌');
	}
}
