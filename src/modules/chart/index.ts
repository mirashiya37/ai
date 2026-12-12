import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import serifs from '@/serifs.js';
import Message from '@/message.js';
import { renderChart } from './render-chart.js';
import { formatRankingAlt, renderRanking } from './render-ranking.js';
import { items } from '@/vocabulary.js';
import config from '@/config.js';
import { takeTrendWithCount, type TrendEntry } from '@/utils/keyword-trend.js';
import { neutralizeMfm } from '@/utils/neutralize-mfm.js';

export function isLastDayOfMonth(date: Date): boolean {
	return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate() === date.getDate();
}

export default class extends Module {
	public readonly name = 'chart';

	@bindThis
	public install() {
		if (config.chartEnabled === false) return {};

		this.post();
		setInterval(this.post, 1000 * 60 * 3);

		return {
			mentionHook: this.mentionHook
		};
	}

	private async uploadRanking(trend: TrendEntry[], title: string, filename: string): Promise<any> {
		this.log(`Trend ranking rendering (${filename})...`);
		const rankingImg = renderRanking(trend, title);
		const rankingFile: any = await this.ai.upload(rankingImg, {
			filename,
			contentType: 'image/png'
		});
		try {
			await this.ai.api('drive/files/update', {
				fileId: rankingFile.id,
				comment: formatRankingAlt(trend, title)
			});
		} catch (e) {
			this.log(`Failed to set alt text for trend ranking: ${e}`);
		}
		return rankingFile;
	}

	@bindThis
	private async post() {
		const now = new Date();
		const hour = now.getHours();
		if (hour === 23) {
			await this.postPeriodicTrends(now);
			return;
		}
		if (hour !== 22) return;
		const date = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
		const data = this.getData();
		if (data.lastPosted == date) return;
		data.lastPosted = date;
		this.setData(data);

		this.log('Time to chart');
		const file = await this.genChart('notes');
		const fileIds = [file.id];

		// 前回の投稿から今回までに、タイムラインでよく見かけた言葉をランキング画像で添える
		const trend = takeTrendWithCount(this.ai, 10, 2, 'daily');
		let trendText = '';
		if (trend.length > 0) {
			try {
				const rankingFile = await this.uploadRanking(trend, serifs.chart.trendTitle.daily, 'trend-ranking.png');
				fileIds.push(rankingFile.id);
			} catch (e) {
				this.log(`Failed to upload trend ranking: ${e}`);
				trendText = '\n\n' + serifs.chart.trend(trend.slice(0, 5).map(t => neutralizeMfm(t.keyword)));
			}
		}

		this.log('Posting...');
		this.ai.post({
			text: (fileIds.length > 1 ? serifs.chart.postWithTrend : serifs.chart.post) + trendText,
			fileIds
		});
	}

	private async postPeriodicTrends(now: Date) {
		const date = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
		const data = this.getData();

		// 毎週日曜 23時台: 週次ランキング
		if (now.getDay() === 0 && data.lastWeeklyPosted !== date) {
			data.lastWeeklyPosted = date;
			this.setData(data);

			const trend = takeTrendWithCount(this.ai, 10, 2, 'weekly');
			if (trend.length > 0) {
				await this.postTrendNote(
					trend,
					serifs.chart.trendTitle.weekly,
					'trend-ranking-weekly.png',
					serifs.chart.weeklyTrend,
					serifs.chart.weeklyTrendFallback(trend.slice(0, 5).map(t => neutralizeMfm(t.keyword)))
				);
			}
		}

		// 毎月末日 23時台: 月次ランキング
		const monthKey = `${now.getFullYear()}-${now.getMonth()}`;
		if (isLastDayOfMonth(now) && data.lastMonthlyPosted !== monthKey) {
			data.lastMonthlyPosted = monthKey;
			this.setData(data);

			const trend = takeTrendWithCount(this.ai, 10, 2, 'monthly');
			if (trend.length > 0) {
				const month = now.getMonth() + 1;
				await this.postTrendNote(
					trend,
					serifs.chart.trendTitle.monthly(month),
					'trend-ranking-monthly.png',
					serifs.chart.monthlyTrend(month),
					serifs.chart.monthlyTrendFallback(month, trend.slice(0, 5).map(t => neutralizeMfm(t.keyword)))
				);
			}
		}
	}

	private async postTrendNote(trend: TrendEntry[], title: string, filename: string, text: string, fallbackText: string) {
		try {
			const rankingFile = await this.uploadRanking(trend, title, filename);
			this.log(`Posting trend ranking (${filename})...`);
			this.ai.post({
				text,
				fileIds: [rankingFile.id]
			});
		} catch (e) {
			this.log(`Failed to upload trend ranking (${filename}): ${e}`);
			this.ai.post({
				text: fallbackText
			});
		}
	}

	@bindThis
	private async genChart(type, params?): Promise<any> {
		this.log('Chart data fetching...');

		let chart;

		if (type === 'userNotes') {
			const data = await this.ai.api('charts/user/notes', {
				span: 'day',
				limit: 30,
				userId: params.user.id
			});

			chart = {
				title: `@${params.user.username}さんの投稿数`,
				datasets: [{
					data: data.diffs.normal
				}, {
					data: data.diffs.reply
				}, {
					data: data.diffs.renote
				}]
			};
		} else if (type === 'followers') {
			const data = await this.ai.api('charts/user/following', {
				span: 'day',
				limit: 30,
				userId: params.user.id
			});

			chart = {
				title: `@${params.user.username}さんのフォロワー数`,
				datasets: [{
					data: data.local.followers.total
				}, {
					data: data.remote.followers.total
				}]
			};
		} else if (type === 'notes') {
			const data = await this.ai.api('charts/notes', {
				span: 'day',
				limit: 30,
			});

			chart = {
				datasets: [{
					data: data.local.diffs.normal
				}, {
					data: data.local.diffs.reply
				}, {
					data: data.local.diffs.renote
				}]
			};
		} else {
			const suffixes = ['の売り上げ', 'の消費', 'の生産'];

			const limit = 30;
			const diffRange = 150;
			const datasetCount = 1 + Math.floor(Math.random() * 3);

			let datasets: any[] = [];

			for (let d = 0; d < datasetCount; d++) {
				let values = [Math.random() * 1000];

				for (let i = 1; i < limit; i++) {
					const prev = values[i - 1];
					values.push(prev + ((Math.random() * (diffRange * 2)) - diffRange));
				}

				datasets.push({
					data: values
				});
			}

			chart = {
				title: items[Math.floor(Math.random() * items.length)] + suffixes[Math.floor(Math.random() * suffixes.length)],
				datasets: datasets
			};
		}

		this.log('Chart rendering...');
		const img = renderChart(chart);

		this.log('Image uploading...');
		const file = await this.ai.upload(img, {
			filename: 'chart.png',
			contentType: 'image/png'
		});

		return file;
	}

	@bindThis
	private async mentionHook(msg: Message) {
		if (!msg.includes(['チャート'])) {
			return false;
		} else {
			this.log('Chart requested');
		}

		let type = 'random';
		if (msg.includes(['フォロワー'])) type = 'followers';
		if (msg.includes(['投稿'])) type = 'userNotes';

		const file = await this.genChart(type, {
			user: msg.user
		});

		this.log('Replying...');
		msg.reply(serifs.chart.foryou, { file });

		return {
			reaction: 'like'
		};
	}
}
