import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import serifs from '@/serifs.js';
import Message from '@/message.js';
import { renderChart } from './render-chart.js';
import { formatRankingAlt, renderRanking } from './render-ranking.js';
import { items } from '@/vocabulary.js';
import config from '@/config.js';
import { restoreTrendSnapshot, takeTrendSnapshot, type TrendEntry, type TrendSnapshot } from '@/utils/keyword-trend.js';
import { filterTrendKeywordsForLearning, learnTrendKeywords } from '@/utils/learn-trend-keywords.js';
import { neutralizeMfm } from '@/utils/neutralize-mfm.js';

export function isLastDayOfMonth(date: Date): boolean {
	return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate() === date.getDate();
}

/** 1回の発表時間帯で、初回失敗後に再試行する最大回数(初回を含めて計4回) */
const MAX_POST_RETRIES = 3;

export default class extends Module {
	public readonly name = 'chart';
	private posting = false;
	private failureCount: { key: string; count: number } | null = null;

	private canAttempt(key: string): boolean {
		return this.failureCount == null || this.failureCount.key !== key || this.failureCount.count <= MAX_POST_RETRIES;
	}

	private recordFailure(key: string) {
		if (this.failureCount != null && this.failureCount.key === key) {
			this.failureCount.count++;
		} else {
			this.failureCount = { key, count: 1 };
		}
	}

	private clearFailure() {
		this.failureCount = null;
	}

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

	/**
	 * 毎日22時台に投稿数チャート、毎日23時台に「よく見かけた言葉」のランキング画像を投稿する。
	 * 23時台のランキングは日曜に週次、月末日に月次も同じノートにまとめて添付する(最大3枚)。
	 */
	@bindThis
	private async post(now?: Date) {
		if (this.posting) return;
		this.posting = true;
		try {
			const current = now instanceof Date ? now : new Date();
			const hour = current.getHours();
			if (hour === 22) {
				await this.postChart(current);
			} else if (hour === 23) {
				await this.postTrend(current);
			}
		} finally {
			this.posting = false;
		}
	}

	private async postChart(current: Date) {
		const date = `${current.getFullYear()}-${current.getMonth()}-${current.getDate()}`;
		const attemptKey = `chart:${date}`;
		const data = this.getData();
		if (data.lastPosted == date || !this.canAttempt(attemptKey)) return;

		this.log('Time to chart');
		try {
			const file = await this.genChart('notes');
			this.log('Posting...');
			await this.ai.post({
				text: serifs.chart.post,
				fileIds: [file.id]
			});

			this.clearFailure();
			data.lastPosted = date;
			this.setData(data);
		} catch (e) {
			this.recordFailure(attemptKey);
			this.log(`Failed to post daily chart: ${e}`);
		}
	}

	private async postTrend(current: Date) {
		const date = `${current.getFullYear()}-${current.getMonth()}-${current.getDate()}`;
		const monthKey = `${current.getFullYear()}-${current.getMonth()}`;
		const attemptKey = `trend:${date}`;
		const data = this.getData();
		if (data.lastTrendPosted == date || !this.canAttempt(attemptKey)) return;

		const includeWeekly = current.getDay() === 0 && data.lastWeeklyPosted !== date;
		const includeMonthly = isLastDayOfMonth(current) && data.lastMonthlyPosted !== monthKey;

		this.log('Time to trend ranking');
		const snapshots: TrendSnapshot[] = [];
		try {
			const periods: {
				period: 'daily' | 'weekly' | 'monthly';
				title: string;
				filename: string;
				formatFallback: (keywords: string[]) => string;
			}[] = [
				{
					period: 'daily',
					title: serifs.chart.trendTitle.daily,
					filename: 'trend-ranking.png',
					formatFallback: keywords => serifs.chart.trend(keywords),
				},
			];
			if (includeWeekly) {
				periods.push({
					period: 'weekly',
					title: serifs.chart.trendTitle.weekly,
					filename: 'trend-ranking-weekly.png',
					formatFallback: keywords => serifs.chart.weeklyTrendFallback(keywords),
				});
			}
			if (includeMonthly) {
				const month = current.getMonth() + 1;
				periods.push({
					period: 'monthly',
					title: serifs.chart.trendTitle.monthly(month),
					filename: 'trend-ranking-monthly.png',
					formatFallback: keywords => serifs.chart.monthlyTrendFallback(month, keywords),
				});
			}

			// 対象期間の取り出しとリセットを await の前にまとめて行い、投稿中に数えた語句が消えないようにする
			const takenPeriods = periods.map(entry => {
				const { trend, snapshot } = takeTrendSnapshot(this.ai, 10, 2, entry.period);
				snapshots.push(snapshot);
				return { ...entry, trend };
			});

			if (takenPeriods.every(entry => entry.trend.length === 0)) {
				this.clearFailure();
				data.lastTrendPosted = date;
				if (includeWeekly) data.lastWeeklyPosted = date;
				if (includeMonthly) data.lastMonthlyPosted = monthKey;
				this.setData(data);
				return;
			}

			const fileIds: string[] = [];
			const fallbackLines: string[] = [];

			for (const entry of takenPeriods) {
				if (entry.trend.length === 0) continue;
				try {
					const rankingFile = await this.uploadRanking(entry.trend, entry.title, entry.filename);
					fileIds.push(rankingFile.id);
				} catch (e) {
					this.log(`Failed to upload trend ranking (${entry.filename}): ${e}`);
					fallbackLines.push(entry.formatFallback(entry.trend.slice(0, 5).map(t => neutralizeMfm(t.keyword))));
				}
			}

			const allRankedKeywords = takenPeriods.flatMap(entry => entry.trend.map(t => t.keyword));
			const learningTargets = config.keywordEnabled
				? filterTrendKeywordsForLearning(this.ai, allRankedKeywords)
				: [];
			const learnedSuffix = learningTargets.length > 0 ? `\n${serifs.chart.trendLearnedNote}` : '';

			const text = fileIds.length > 0
				? serifs.chart.trendPost + learnedSuffix + (fallbackLines.length > 0 ? '\n\n' + fallbackLines.join('\n') : '')
				: fallbackLines.join('\n') + learnedSuffix;

			this.log('Posting trend ranking...');
			await this.ai.post(fileIds.length > 0 ? { text, fileIds } : { text });

			if (learningTargets.length > 0) {
				try {
					const { learned, refreshed } = learnTrendKeywords(this.ai, learningTargets, { now: current.getTime() });
					this.log(`Trend keywords learned: ${learned.length} new, ${refreshed.length} refreshed`);
				} catch (e) {
					this.log(`Failed to learn trend keywords: ${e}`);
				}
			}

			this.clearFailure();
			data.lastTrendPosted = date;
			if (includeWeekly) data.lastWeeklyPosted = date;
			if (includeMonthly) data.lastMonthlyPosted = monthKey;
			this.setData(data);
		} catch (e) {
			// 投稿に失敗したら取り出した集計を復元して次回リトライする(投稿済みノートの画像欠けを防ぐため画像は消さない)
			for (const snapshot of snapshots) {
				restoreTrendSnapshot(this.ai, snapshot);
			}
			this.recordFailure(attemptKey);
			this.log(`Failed to post trend ranking: ${e}`);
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
