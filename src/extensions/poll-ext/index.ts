import type { PollPolicy } from '../../builtin/runtime/index.js';
import { extSerifs } from '../serifs-ext.js';
import { getLearnedKeywords, KEYWORD_MAX_LENGTH } from '../vocabulary-ext/gen-item-with-keyword.js';

export const LEARNED_POLL_RATE = 0.2;

interface PollReminderPayload {
	readonly kind?: 'remind5m' | 'remind1m' | undefined;
	readonly noteId?: string | undefined;
	readonly endsAt?: number | undefined;
}

export function createPollExtension(): { readonly pollPolicy: PollPolicy } {
	const pollPolicy: PollPolicy = {
		probability: 0.1,

		buildExtraPoll: async (ctx, rng) => {
			const recentKeywords = getLearnedKeywords(ctx.repos.keywords)
				.filter((keyword) => keyword.length <= KEYWORD_MAX_LENGTH)
				.slice(-20);

			if (recentKeywords.length < 4 || rng() >= LEARNED_POLL_RATE) {
				return null;
			}

			const pool = [...recentKeywords];
			const choices: string[] = [];
			for (let i = 0; i < 4 && pool.length > 0; i++) {
				const idx = Math.floor(rng() * pool.length);
				choices.push(pool.splice(idx, 1)[0]!);
			}
			return {
				title: '最近覚えた言葉',
				noteText: 'みなさんは、私が最近覚えた言葉の中で、どれがいちばん気になりますか？',
				choices,
			};
		},

		onPollPosted: (noteId, durationMs, ctx) => {
			const endsAt = ctx.clock.nowMs() + durationMs;
			const delay5m = durationMs - 5 * 60 * 1000;
			const delay1m = durationMs - 1 * 60 * 1000;
			if (delay5m > 0) {
				ctx.scheduleTimer('poll', delay5m, { kind: 'remind5m', noteId, endsAt });
			}
			if (delay1m > 0) {
				ctx.scheduleTimer('poll', delay1m, { kind: 'remind1m', noteId, endsAt });
			}
		},

		onTimeout: async (rawData, ctx) => {
			const data = rawData as PollReminderPayload | undefined;
			if (!data || (data.kind !== 'remind5m' && data.kind !== 'remind1m') || !data.noteId) {
				return false;
			}

			const now = ctx.clock.nowMs();
			if (data.kind === 'remind5m') {
				if (typeof data.endsAt === 'number' && now >= data.endsAt - 60 * 1000) return true;
				try {
					await ctx.post({ renoteId: data.noteId });
				} catch (err) {
					ctx.log('poll', `Failed to post 5m poll reminder: ${String(err)}`);
				}
				return true;
			}

			if (typeof data.endsAt === 'number' && now >= data.endsAt) return true;
			try {
				await ctx.post({ text: extSerifs.poll.remind1m, renoteId: data.noteId });
			} catch (err) {
				ctx.log('poll', `Failed to post 1m poll reminder: ${String(err)}`);
			}
			return true;
		},
	};

	return { pollPolicy };
}
