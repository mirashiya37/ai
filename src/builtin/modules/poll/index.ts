import type { AiModule, InstalledHooks, Note } from '../../../core/index.js';
import { genItem } from '../../vocabulary.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

const POLL_DURATION_MS = 15 * 60 * 1000;

const POLL_TEMPLATES: readonly (readonly [string, string])[] = [
	['珍しそうなもの', 'みなさんは、どれがいちばん珍しいと思いますか？'],
	['美味しそうなもの', 'みなさんは、どれがいちばん美味しいと思いますか？'],
	['重そうなもの', 'みなさんは、どれがいちばん重いと思いますか？'],
	['欲しいもの', 'みなさんは、どれがいちばん欲しいですか？'],
	['無人島に持っていきたいもの', 'みなさんは、無人島にひとつ持っていけるとしたらどれにしますか？'],
	['家に飾りたいもの', 'みなさんは、家に飾るとしたらどれにしますか？'],
	['売れそうなもの', 'みなさんは、どれがいちばん売れそうだと思いますか？'],
	['降ってきてほしいもの', 'みなさんは、どれが空から降ってきてほしいですか？'],
	['携帯したいもの', 'みなさんは、どれを携帯したいですか？'],
	['商品化したいもの', 'みなさんは、商品化するとしたらどれにしますか？'],
	['発掘されそうなもの', 'みなさんは、遺跡から発掘されそうなものはどれだと思いますか？'],
	['良い香りがしそうなもの', 'みなさんは、どれがいちばんいい香りがすると思いますか？'],
	['高値で取引されそうなもの', 'みなさんは、どれがいちばん高値で取引されると思いますか？'],
	['地球周回軌道上にありそうなもの', 'みなさんは、どれが地球周回軌道上を漂っていそうだと思いますか？'],
	['プレゼントしたいもの', 'みなさんは、私にプレゼントしてくれるとしたらどれにしますか？'],
	['プレゼントされたいもの', 'みなさんは、プレゼントでもらうとしたらどれにしますか？'],
	['私が持ってそうなもの', 'みなさんは、私が持ってそうなものはどれだと思いますか？'],
	['流行りそうなもの', 'みなさんは、どれが流行りそうだと思いますか？'],
	['朝ごはん', 'みなさんは、朝ごはんにどれが食べたいですか？'],
	['お昼ごはん', 'みなさんは、お昼ごはんにどれが食べたいですか？'],
	['お夕飯', 'みなさんは、お夕飯にどれが食べたいですか？'],
	['体に良さそうなもの', 'みなさんは、どれが体に良さそうだと思いますか？'],
	['後世に遺したいもの', 'みなさんは、どれを後世に遺したいですか？'],
	['楽器になりそうなもの', 'みなさんは、どれが楽器になりそうだと思いますか？'],
	['お味噌汁の具にしたいもの', 'みなさんは、お味噌汁の具にするとしたらどれがいいですか？'],
	['ふりかけにしたいもの', 'みなさんは、どれをごはんにふりかけたいですか？'],
	['よく見かけるもの', 'みなさんは、どれをよく見かけますか？'],
	['道に落ちてそうなもの', 'みなさんは、道端に落ちてそうなものはどれだと思いますか？'],
	['美術館に置いてそうなもの', 'みなさんは、この中で美術館に置いてありそうなものはどれだと思いますか？'],
	['教室にありそうなもの', 'みなさんは、教室にありそうなものってどれだと思いますか？'],
	['絵文字になってほしいもの', '絵文字になってほしいものはどれですか？'],
	['Misskey本部にありそうなもの', 'みなさんは、Misskey本部にありそうなものはどれだと思いますか？'],
	['燃えるゴミ', 'みなさんは、どれが燃えるゴミだと思いますか？'],
	['好きなおにぎりの具', 'みなさんの好きなおにぎりの具はなんですか？'],
];

interface PollChoice {
	readonly text: string;
	readonly votes: number;
}

interface PollTimeoutData {
	readonly title: string;
	readonly noteId: string;
}

export interface PollModuleOptions {
	readonly intervalMs?: number | undefined;
	readonly durationMs?: number | undefined;
	readonly rng?: (() => number) | undefined;
}

export function createPollModule(options: PollModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const intervalMs = options.intervalMs ?? 60 * 60 * 1000;
	const durationMs = options.durationMs ?? POLL_DURATION_MS;
	const rng = options.rng ?? Math.random;

	return {
		name: 'poll',
		install(ctx): InstalledHooks {
			const policy = ctx.extensions.pollPolicy;
			const probability = policy?.probability ?? 0.1;
			const itemProvider = ctx.extensions.itemProvider ?? ((r: () => number) => genItem(r));

			const postPoll = async () => {
				let title: string;
				let noteText: string;
				let choices: string[];

				const extra = policy?.buildExtraPoll ? await policy.buildExtraPoll(ctx, rng) : null;
				if (extra) {
					title = extra.title;
					noteText = extra.noteText ?? extra.title;
					choices = extra.choices;
				} else {
					const picked = POLL_TEMPLATES[Math.floor(rng() * POLL_TEMPLATES.length)] ?? POLL_TEMPLATES[0]!;
					title = picked[0];
					noteText = picked[1];
					// Misskey の poll.choices は重複不可(uniqueItems)のため、最大20回引き直して重複を避ける
					const uniqueChoices: string[] = [];
					const seen = new Set<string>();
					for (let attempt = 0; attempt < 20 && uniqueChoices.length < 4; attempt++) {
						const candidate = itemProvider(rng, { source: 'poll' });
						if (!seen.has(candidate)) {
							seen.add(candidate);
							uniqueChoices.push(candidate);
						}
					}
					if (uniqueChoices.length < 2) {
						// 拡張プロバイダの候補枯渇時は標準 genItem でフォールバックして最低2択を確保
						for (let attempt = 0; attempt < 20 && uniqueChoices.length < 4; attempt++) {
							const fallback = genItem(rng);
							if (!seen.has(fallback)) {
								seen.add(fallback);
								uniqueChoices.push(fallback);
							}
						}
					}
					choices = uniqueChoices;
				}

				const note = await ctx.post({
					text: noteText,
					poll: {
						choices,
						expiredAfter: durationMs,
						multiple: false,
					},
				});

				ctx.scheduleTimer('poll', durationMs + 3_000, {
					title,
					noteId: note.id,
				} satisfies PollTimeoutData);

				await policy?.onPollPosted?.(note.id, durationMs, ctx);
			};

			ctx.scheduler.registerIntervalJob('poll.periodic', {
				minMs: intervalMs,
				maxMs: intervalMs,
				onRun: async () => {
					if (rng() < probability) {
						await postPoll();
					}
				},
			});

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.or(['/poll'])) return false;

					const allowed = policy?.isManualAllowed
						? policy.isManualAllowed(msg, ctx)
						: ctx.isMaster(msg.user);
					if (!allowed) return false;

					ctx.log('poll', 'Manually poll requested');
					void postPoll().catch((err) => ctx.log('poll', `Failed to post poll: ${String(err)}`));
					return true;
				},

				timeoutCallback: async (rawData) => {
					if (policy?.onTimeout) {
						const handled = await policy.onTimeout(rawData, ctx);
						if (handled) return;
					}
					const data = rawData as PollTimeoutData | undefined;
					if (!data) return;

					const note = await ctx.client.api<Note & { poll?: { choices: PollChoice[] } }>('notes/show', {
						noteId: data.noteId,
					});
					const choices = note.poll?.choices;
					if (!choices || choices.length === 0) return;

					let mostVoted: PollChoice = choices[0]!;
					for (const choice of choices) {
						if (choice.votes > mostVoted.votes) {
							mostVoted = choice;
						}
					}

					const mostVotedChoices = choices.filter((c) => c.votes === mostVoted.votes);

					if (mostVoted.votes === 0) {
						await ctx.post({
							text: '投票はありませんでした',
							renoteId: data.noteId,
						});
					} else if (mostVotedChoices.length === 1) {
						await ctx.post({
							cw: `${data.title}アンケートの結果発表です！`,
							text: `結果は${mostVoted.votes}票の「${ctx.mfm.neutralize(mostVoted.text)}」でした！`,
							renoteId: data.noteId,
						});
					} else {
						const names = mostVotedChoices.map((c) => `「${ctx.mfm.neutralize(c.text)}」`).join('と');
						await ctx.post({
							cw: `${data.title}アンケートの結果発表です！`,
							text: `結果は${mostVoted.votes}票の${names}でした！`,
							renoteId: data.noteId,
						});
					}
				},
			};
		},
	};
}
