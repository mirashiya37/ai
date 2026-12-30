import type { AiModule, InstalledHooks, NoteFile, User } from '../../../core/index.js';
import { items } from '../../vocabulary.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';
import { renderChartAsync, type ChartSpec } from './render-chart.js';

type ChartType = 'userNotes' | 'followers' | 'notes' | 'random';

export interface ChartModuleOptions {
	readonly rng?: (() => number) | undefined;
}

export function createChartModule(options: ChartModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const rng = options.rng ?? Math.random;

	return {
		name: 'chart',
		install(ctx): InstalledHooks {
			if (!ctx.config.chartEnabled) return {};

			const genChart = async (type: ChartType, user?: User): Promise<NoteFile> => {
				ctx.log('chart', 'Chart data fetching...');
				let spec: ChartSpec;

				if (type === 'userNotes' && user) {
					const data = await ctx.client.api<{
						diffs: { normal: number[]; reply: number[]; renote: number[] };
					}>('charts/user/notes', { span: 'day', limit: 30, userId: user.id });

					spec = {
						title: `@${user.username}さんの投稿数`,
						datasets: [
							{ data: data.diffs.normal },
							{ data: data.diffs.reply },
							{ data: data.diffs.renote },
						],
					};
				} else if (type === 'followers' && user) {
					const data = await ctx.client.api<{
						local: { followers: { total: number[] } };
						remote: { followers: { total: number[] } };
					}>('charts/user/following', { span: 'day', limit: 30, userId: user.id });

					spec = {
						title: `@${user.username}さんのフォロワー数`,
						datasets: [
							{ data: data.local.followers.total },
							{ data: data.remote.followers.total },
						],
					};
				} else if (type === 'notes') {
					const data = await ctx.client.api<{
						local: { diffs: { normal: number[]; reply: number[]; renote: number[] } };
					}>('charts/notes', { span: 'day', limit: 30 });

					spec = {
						datasets: [
							{ data: data.local.diffs.normal },
							{ data: data.local.diffs.reply },
							{ data: data.local.diffs.renote },
						],
					};
				} else {
					const suffixes = ['の売り上げ', 'の消費', 'の生産'] as const;
					const limit = 30;
					const diffRange = 150;
					const datasetCount = 1 + Math.floor(rng() * 3);
					const datasets: { data: number[] }[] = [];

					for (let d = 0; d < datasetCount; d++) {
						const values: number[] = [rng() * 1000];
						for (let i = 1; i < limit; i++) {
							const prev = values[i - 1] ?? 0;
							values.push(Math.max(0, prev + (rng() * diffRange * 2 - diffRange)));
						}
						datasets.push({ data: values });
					}

					const item = items[Math.floor(rng() * items.length)] ?? 'アイテム';
					const suffix = suffixes[Math.floor(rng() * suffixes.length)] ?? 'の売り上げ';
					spec = { title: `${item}${suffix}`, datasets };
				}

				ctx.log('chart', 'Chart rendering...');
				const img = await renderChartAsync(spec, ctx.render);

				ctx.log('chart', 'Image uploading...');
				return await ctx.client.upload<NoteFile>(img, {
					filename: 'chart.png',
					contentType: 'image/png',
				});
			};

			const hour = ctx.extensions.scheduleOverrides?.['chart.daily-notes'] ?? 23;
			ctx.scheduler.registerDailyJob('chart.daily-notes', {
				hour,
				legacyKey: { module: 'chart', field: 'lastPosted' },
				onRun: async () => {
					ctx.log('chart', 'Time to chart');
					const file = await genChart('notes');
					ctx.log('chart', 'Posting...');
					await ctx.post({
						text: ctx.serifs.chart.post,
						fileIds: [file.id],
					});
				},
			});

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.includes(['チャート'])) return false;
					ctx.log('chart', 'Chart requested');

					let type: ChartType = 'random';
					if (msg.includes(['フォロワー'])) type = 'followers';
					if (msg.includes(['投稿'])) type = 'userNotes';

					const file = await genChart(type, msg.user);
					ctx.log('chart', 'Replying...');
					void msg.reply(ctx.serifs.chart.foryou, { file });
					return { reaction: 'like' };
				},
			};
		},
	};
}
