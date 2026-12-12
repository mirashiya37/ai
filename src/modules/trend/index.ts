import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import config from '@/config.js';
import { sudachi } from '@/modules/keyword/sudachi.js';
import { normalizeIgnoredKeywords, trendKeywordsOf } from '@/modules/keyword/token-filter.js';
import { stripMfm } from '@/modules/keyword/strip-mfm.js';
import { isBotNote } from '@/modules/keyword/note-filter.js';
import { countKeywords, getLastTrendNoteId, setLastTrendNoteId } from '@/utils/keyword-trend.js';
import { sleep } from '@/utils/sleep.js';

/** タイムラインを収集する間隔(ミリ秒: 10分) */
export const COLLECT_INTERVAL = 1000 * 60 * 10;

/** 1ページあたりの取得件数と、1回に遡るページ数の上限(最大1,000件) */
export const FETCH_LIMIT = 100;
export const FETCH_MAX_PAGES = 10;

/** ページネーションの連続取得の間隔(ミリ秒) */
const FETCH_INTERVAL = 50;

/** Misskey の固定長時系列ID(aid/aidx)を前提に、id が baseline 以下(新しくない)かを判定する */
function isNotNewerThan(id: string, baseline: string): boolean {
	return id === baseline || (id.length === baseline.length && id <= baseline);
}

export default class extends Module {
	public readonly name = 'trend';
	private collecting = false;

	@bindThis
	public install() {
		if (config.chartEnabled === false) return {};

		this.collect();
		setInterval(this.collect, COLLECT_INTERVAL);

		return {};
	}

	/** keyword モジュールで /forget した語句と、config.trendIgnoredKeywords を正規化して合算した Set を返す */
	private getIgnored(): Set<string> {
		const keywordData = this.ai.moduleData.findOne({ module: 'keyword' });
		const forgotten: string[] = Array.isArray(keywordData?.data?.ignored) ? keywordData.data.ignored : [];
		const configured: string[] = Array.isArray(config.trendIgnoredKeywords)
			? config.trendIgnoredKeywords.filter((w): w is string => typeof w === 'string')
			: [];
		return normalizeIgnoredKeywords([...forgotten, ...configured]);
	}

	private async analyzeTexts(texts: string[]): Promise<string[][][]> {
		return await sudachi(texts, config.sudachi);
	}

	/**
	 * 前回の最新ノートIDより新しいグローバルタイムラインの投稿を、untilId で降順に遡って取得する。
	 * 初回(lastNoteId が無いとき)は最新1ページだけ取得する。
	 */
	private async fetchNotesSince(lastNoteId: string | null): Promise<{ notes: any[]; newestId: string | null }> {
		const collected: any[] = [];
		let untilId: string | undefined;
		let newestId: string | null = null;
		const maxPages = lastNoteId == null ? 1 : FETCH_MAX_PAGES;

		for (let page = 0; page < maxPages; page++) {
			if (page > 0 && FETCH_INTERVAL > 0) await sleep(FETCH_INTERVAL);

			const params: Record<string, any> = { limit: FETCH_LIMIT };
			if (untilId != null) params.untilId = untilId;

			const tl: any = await this.ai.api('notes/global-timeline', params);
			if (!Array.isArray(tl) || tl.length === 0) break;

			if (newestId == null && (lastNoteId == null || !isNotNewerThan(tl[0].id, lastNoteId))) {
				newestId = tl[0].id;
			}

			let reachedLast = false;
			for (const note of tl) {
				if (lastNoteId != null && isNotNewerThan(note.id, lastNoteId)) {
					reachedLast = true;
					break;
				}
				collected.push(note);
			}

			if (reachedLast || tl.length < FETCH_LIMIT) break;
			untilId = tl[tl.length - 1].id;
		}

		return { notes: collected, newestId };
	}

	@bindThis
	private async collect() {
		if (this.collecting) return;
		this.collecting = true;
		try {
			const lastNoteId = getLastTrendNoteId(this.ai);
			const { notes, newestId } = await this.fetchNotesSince(lastNoteId);
			if (newestId == null) return;

			const publicNotes = notes.filter(note =>
				note.userId !== this.ai.account.id &&
				note.text != null &&
				note.visibility === 'public' &&
				note.cw == null);

			const interestedNotes = publicNotes.filter(note => !isBotNote(note));
			const botNoteCount = publicNotes.length - interestedNotes.length;

			if (interestedNotes.length > 0) {
				const ignored = this.getIgnored();
				const texts = interestedNotes.map(note => stripMfm(note.text));
				const tokensOfNotes = await this.analyzeTexts(texts);

				const trendNotes = interestedNotes.map((note, i) => {
					const tokens = tokensOfNotes[i] ?? [];
					return {
						id: note.id,
						userId: note.userId,
						keywords: trendKeywordsOf(tokens, ignored),
					};
				});

				countKeywords(this.ai, trendNotes);
			}

			setLastTrendNoteId(this.ai, newestId);
			this.log(`Collected ${notes.length} notes (${interestedNotes.length} target, ${botNoteCount} bot skipped)`);
		} catch (e) {
			this.log(`Failed to collect trend notes: ${e}`);
		} finally {
			this.collecting = false;
		}
	}
}
