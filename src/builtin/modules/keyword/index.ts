import type { AiModule, InstalledHooks, Note } from '../../../core/index.js';
import { katakanaToHiragana, type BuiltinMessage, type BuiltinModuleContext } from '../../runtime/index.js';

const DEFAULT_LEARN_INTERVAL_MS = 60 * 60 * 1000;

export interface KeywordModuleOptions {
	readonly rng?: (() => number) | undefined;
}

export function createKeywordModule(options: KeywordModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const rng = options.rng ?? Math.random;

	return {
		name: 'keyword',
		install(ctx): InstalledHooks {
			if (!ctx.config.keywordEnabled) return {};

			const policy = ctx.extensions.keywordPolicy;
			const minMs = policy?.minIntervalMs ?? DEFAULT_LEARN_INTERVAL_MS;
			const maxMs = policy?.maxIntervalMs ?? DEFAULT_LEARN_INTERVAL_MS;

			const learn = async (): Promise<void> => {
				if (policy?.runLearn) {
					await policy.runLearn(ctx, rng);
					return;
				}

				const tl = await ctx.client.api<Note[]>('notes/local-timeline', { limit: 30 });
				const interestedNotes = tl.filter(
					(note) => note.userId !== ctx.account.id && note.text != null && note.cw == null,
				);
				if (interestedNotes.length === 0) return;

				if (policy?.filterCandidates) {
					const candidates = await policy.filterCandidates(interestedNotes);
					const chosen = candidates[Math.floor(rng() * candidates.length)];
					if (!chosen) return;
					if (ctx.repos.keywords.isIgnored(chosen)) return;
					if (ctx.repos.keywords.findKeywordsByNormalized(chosen).length > 0) return;

					ctx.repos.keywords.insertKeyword({
						keyword: chosen,
						kind: 'proper',
						learnedAt: ctx.clock.nowMs(),
					});
					const safeWord = ctx.mfm.neutralize(chosen);
					await ctx.post({ text: ctx.serifs.keyword.remembered(safeWord) });
					return;
				}

				const texts = interestedNotes.map((n) => ctx.mfm.strip(n.text ?? ''));
				let tokenBatches: string[][][];
				try {
					tokenBatches = await ctx.morph.tokenize(texts);
				} catch (err) {
					// 設計書 §3.5: Sudachi 未導入等の解析エラーは握りつぶさずログ出力して安全停止
					ctx.log('keyword', `Morphological analysis failed: ${String(err)}`);
					return;
				}

				const candidates: Array<{ word: string; reading: string; note: Note }> = [];
				for (let i = 0; i < interestedNotes.length; i++) {
					const note = interestedNotes[i]!;
					const tokens = tokenBatches[i] ?? [];
					for (const token of tokens) {
						if (token[2] === '固有名詞' && token[0] && token[8]) {
							candidates.push({ word: token[0], reading: token[8], note });
						}
					}
				}
				if (candidates.length === 0) return;

				const sorted = [...candidates].sort((a, b) => (a.word.length < b.word.length ? 1 : -1));
				const idx = Math.floor((1 - Math.sqrt(rng())) * sorted.length);
				const picked = sorted[idx] ?? sorted[0]!;

				if (ctx.repos.keywords.isIgnored(picked.word)) return;
				if (ctx.repos.keywords.findKeywordsByNormalized(picked.word).length > 0) return;

				ctx.repos.keywords.insertKeyword({
					keyword: picked.word,
					kind: 'proper',
					learnedAt: ctx.clock.nowMs(),
				});

				const safeWord = ctx.mfm.neutralize(picked.word);
				const reading = katakanaToHiragana(picked.reading);
				await ctx.post({
					text: ctx.serifs.keyword.learned(safeWord, reading),
				});

				await policy?.onLearnedNote?.(picked.note, picked.word, ctx);
			};

			ctx.scheduler.registerIntervalJob('keyword.learn', {
				minMs,
				maxMs,
				rng,
				onRun: learn,
			});

			return {
				mentionHook: async (rawMsg) => {
					if (!policy?.handleMention) return false;
					return await policy.handleMention(rawMsg as BuiltinMessage, ctx);
				},
			};
		},
	};
}
