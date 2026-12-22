import type { Note, User } from '../../core/index.js';
import {
	isMaster,
	katakanaToHiragana,
	notifyMaster,
	type BuiltinMessage,
	type BuiltinModuleContext,
	type ItemProvider,
	type KeywordPolicy,
} from '../../builtin/runtime/index.js';
import type { ExtensionsConfig } from '../config.js';
import { extSerifs } from '../serifs-ext.js';
import { genItemWithKeyword, getLearnedAdjectives, getLearnedKeywords } from './gen-item-with-keyword.js';
import { pickAdjectiveCandidate, pickCandidate, resolveProperRate } from './pick-candidate.js';
import {
	adjectivesOf,
	isBotNote,
	isExcludedAdjective,
	isLearnableToken,
	kindOf,
} from './token-filter.js';

/** 学習の間隔の下限(分) */
export const MIN_LEARN_MINUTES = 15;
/** 学習の間隔の上限(分) */
export const MAX_LEARN_MINUTES = 45;

/** 覚えてから忘れ始めるまでの日数 */
export const FORGET_AFTER_DAYS = 30;
/** 忘れ始めてから1日ごとに忘れる確率 */
export const FORGET_RATE = 0.05;

/** 語句を覚えたときに、学習元のノートへ付けるリアクション */
export const LEARNED_REACTION = ':ablobcatpnd_techo:';

/**
 * 次の学習までの間隔(ミリ秒)。15〜45分から一様に選ぶ(平均30分)。
 */
export function nextLearnDelay(random: () => number = Math.random): number {
	return (MIN_LEARN_MINUTES + random() * (MAX_LEARN_MINUTES - MIN_LEARN_MINUTES)) * 60 * 1000;
}

export interface VocabularyExtensionOptions {
	readonly rng?: (() => number) | undefined;
}

export interface VocabularyExtensionResult {
	readonly keywordPolicy: KeywordPolicy;
	readonly itemProvider: (ctx: BuiltinModuleContext) => ItemProvider;
	readonly registerDailyJobs: (ctx: BuiltinModuleContext) => void;
	readonly runDailyForgetAndReport: (ctx: BuiltinModuleContext, rng?: () => number) => Promise<{
		forgottenKeywords: number;
		forgottenAdjectives: number;
	}>;
}

async function reactToLearnedNote(ctx: BuiltinModuleContext, noteId: string, userId: string): Promise<void> {
	if (!userId) return;

	let user: (User & { isFollowing?: boolean }) | null = null;
	try {
		user = await ctx.client.api<(User & { isFollowing?: boolean }) | null>('users/show', { userId });
	} catch (err) {
		ctx.log('keyword', `Failed to fetch user ${userId} for note ${noteId}: ${String(err)}`);
		return;
	}

	if (user?.isFollowing !== true) return;

	try {
		await ctx.client.api('notes/reactions/create', {
			noteId,
			reaction: LEARNED_REACTION,
		});
	} catch (err) {
		ctx.log('keyword', `Failed to react to note ${noteId}: ${String(err)}`);
	}
}

export function createVocabularyExtension(
	extConfig: Pick<ExtensionsConfig, 'keywordProperRate'>,
	options: VocabularyExtensionOptions = {},
): VocabularyExtensionResult {
	const defaultRng = options.rng ?? Math.random;

	const runLearn = async (ctx: BuiltinModuleContext, rng: () => number): Promise<void> => {
		const tl = await ctx.client.api<Note[]>('notes/global-timeline', { limit: 100 });

		const publicNotes = tl.filter(
			(note) =>
				note.userId !== ctx.account.id &&
				note.text != null &&
				note.visibility === 'public' &&
				note.cw == null,
		);

		const interestedNotes = publicNotes.filter((note) => !isBotNote(note));
		const botNoteCount = publicNotes.length - interestedNotes.length;

		if (interestedNotes.length === 0) {
			ctx.log('keyword', `Learn: 0 notes (${botNoteCount} bot notes skipped)`);
			return;
		}

		const ignored = new Set(ctx.repos.keywords.listAllIgnored().map((r) => r.rawWord));
		const texts = interestedNotes.map((note) => ctx.mfm.strip(note.text ?? ''));

		let tokensOfNotes: string[][][];
		try {
			tokensOfNotes = await ctx.morph.tokenize(texts);
		} catch (err) {
			ctx.log('keyword', `Morphological analysis failed: ${String(err)}`);
			return;
		}

		const keywords: { token: string[]; noteId: string; userId: string }[] = [];
		const adjectives: string[] = [];

		for (let i = 0; i < interestedNotes.length; i++) {
			const note = interestedNotes[i]!;
			const tokens = tokensOfNotes[i] ?? [];
			for (const token of tokens) {
				if (isLearnableToken(token, ignored)) {
					keywords.push({ token, noteId: note.id, userId: note.userId });
				}
			}
			for (const adj of adjectivesOf(tokens, ignored)) {
				adjectives.push(adj);
			}
		}

		// 同じ解析結果を使って形容詞も裏で1語覚える(投稿はしない)
		if (adjectives.length > 0) {
			const learnedAdj = new Set(ctx.repos.keywords.listAllAdjectives().map((doc) => doc.keyword));
			const adjCandidates = adjectives.filter((adj) => !learnedAdj.has(adj));
			const pickedAdj = pickAdjectiveCandidate(adjCandidates, rng);
			if (pickedAdj != null) {
				ctx.repos.keywords.insertAdjective({
					keyword: pickedAdj,
					learnedAt: ctx.clock.nowMs(),
				});
				ctx.log('keyword', `Learned(adjective): "${pickedAdj}"`);
			}
		}

		const learned = new Set(ctx.repos.keywords.listAllKeywords().map((doc) => doc.keyword));
		const uniqueKeywords = new Set<string>();
		const newKeywords = new Set<string>();
		const newProper = new Set<string>();
		const newCommon = new Set<string>();
		const candidates: { token: string[]; noteId: string; userId: string }[] = [];

		for (const candidate of keywords) {
			const word = candidate.token[0]!;
			uniqueKeywords.add(word);
			if (learned.has(word)) continue;
			newKeywords.add(word);
			candidates.push(candidate);
			if (kindOf(candidate.token) === 'proper') newProper.add(word);
			else newCommon.add(word);
		}

		ctx.log(
			'keyword',
			`Learn: ${interestedNotes.length} notes (${botNoteCount} bot notes skipped), ${uniqueKeywords.size} keywords (${newKeywords.size} not yet learned: ${newProper.size} proper, ${newCommon.size} common)`,
		);

		const picked = pickCandidate(candidates, resolveProperRate(extConfig.keywordProperRate), rng);
		if (picked == null) return;

		const { token, noteId, userId } = picked;
		const word = token[0]!;
		const inserted = ctx.repos.keywords.insertKeyword({
			keyword: word,
			kind: kindOf(token),
			learnedAt: ctx.clock.nowMs(),
		});
		if (!inserted) return;

		const safeWord = ctx.mfm.neutralize(word);
		const reading = /^[ぁ-んァ-ヴー]*$/.test(word) ? null : katakanaToHiragana(token[8] ?? '');
		const text = extSerifs.keyword.learned(safeWord, reading);

		ctx.log('keyword', `Learned: "${word}" (${kindOf(token)})`);
		await ctx.post({ text });
		await reactToLearnedNote(ctx, noteId, userId);
	};

	const handleMention = async (msg: BuiltinMessage, ctx: BuiltinModuleContext): Promise<boolean> => {
		if (!msg.text || !isMaster(msg.user, ctx.config.master)) return false;

		const text = msg.extractedText;

		if (text === '/keywords') {
			const allKeywords = ctx.repos.keywords.listAllKeywords();
			const allAdjectives = ctx.repos.keywords.listAllAdjectives();
			const allIgnored = ctx.repos.keywords.listAllIgnored();

			const recent = [...allKeywords].sort((a, b) => b.learnedAt - a.learnedAt).slice(0, 10);
			const recentAdj = [...allAdjectives].sort((a, b) => b.learnedAt - a.learnedAt).slice(0, 5);

			const lines = [
				`覚えている語句: ${allKeywords.length}個(形容詞: ${allAdjectives.length}個、覚えないようにした語句: ${allIgnored.length}個)`,
				recent.length > 0
					? `最近覚えた語句: ${recent.map((doc) => ctx.mfm.neutralize(doc.keyword)).join('、')}`
					: '',
				recentAdj.length > 0
					? `最近覚えた形容詞: ${recentAdj.map((doc) => ctx.mfm.neutralize(doc.keyword)).join('、')}`
					: '',
			]
				.filter((line) => line !== '')
				.join('\n');

			await msg.reply(lines, { immediate: true });
			return true;
		}

		const command = text.match(/^\/(forget|unforget)\s+(.+)$/);
		if (command == null) return false;

		const action = command[1]!;
		const keyword = command[2]!.trim().replace(/^「(.*)」$/, '$1');
		const safeKeyword = ctx.mfm.neutralize(keyword);
		const ignoredRaw = new Set(ctx.repos.keywords.listAllIgnored().map((r) => r.rawWord));

		if (action === 'forget') {
			const removedKw = ctx.repos.keywords.deleteKeywordByExact(keyword);
			const adjTargets = keyword.endsWith('な')
				? [keyword]
				: [keyword, `${keyword}な`, `${keyword}っぽい`, `${keyword}らしい`, `${keyword}的な`];
			let removedAdj = false;
			for (const target of adjTargets) {
				if (ctx.repos.keywords.deleteAdjectiveByExact(target)) {
					removedAdj = true;
				}
			}
			if (!ignoredRaw.has(keyword)) {
				ctx.repos.keywords.addIgnored(keyword, ctx.clock.nowMs());
			}
			await msg.reply(
				`「${safeKeyword}」を${removedKw || removedAdj ? '忘れて、' : ''}覚えないようにしました`,
				{ immediate: true },
			);
			ctx.log('keyword', `Forgot by master: ${keyword}`);
		} else if (ignoredRaw.has(keyword)) {
			ctx.repos.keywords.removeIgnored(keyword);
			await msg.reply(`「${safeKeyword}」をまた覚えられるようにしました`, { immediate: true });
		} else {
			await msg.reply(`「${safeKeyword}」は、覚えないようにしていません`, { immediate: true });
		}

		return true;
	};

	const runDailyForgetAndReport = async (
		ctx: BuiltinModuleContext,
		rng: () => number = defaultRng,
	): Promise<{ forgottenKeywords: number; forgottenAdjectives: number }> => {
		const nowMs = ctx.clock.nowMs();
		const threshold = nowMs - 1000 * 60 * 60 * 24 * FORGET_AFTER_DAYS;

		const allKeywords = ctx.repos.keywords.listAllKeywords();
		const eligible = allKeywords.filter(
			(doc) => Math.max(doc.learnedAt, doc.refreshedAt ?? 0) < threshold,
		);
		const forgotten = eligible.filter(() => rng() < FORGET_RATE);
		for (const doc of forgotten) {
			ctx.repos.keywords.deleteKeywordByExact(doc.keyword);
		}

		// 覚えない形容詞の一覧に当てはまる語は日付が変わったときに消す(おみくじの同日再現性を保つため)
		const allAdjectives = ctx.repos.keywords.listAllAdjectives();
		const excludedAdj = allAdjectives.filter((doc) => isExcludedAdjective(doc.keyword));
		for (const doc of excludedAdj) {
			ctx.repos.keywords.deleteAdjectiveByExact(doc.keyword);
		}

		const excludedSet = new Set(excludedAdj.map((doc) => doc.keyword));
		const eligibleAdj = allAdjectives.filter(
			(doc) => !excludedSet.has(doc.keyword) && doc.learnedAt < threshold,
		);
		const forgottenAdj = eligibleAdj.filter(() => rng() < FORGET_RATE);
		for (const doc of forgottenAdj) {
			ctx.repos.keywords.deleteAdjectiveByExact(doc.keyword);
		}

		const totalForgottenAdj = excludedAdj.length + forgottenAdj.length;
		const remainKeywords = ctx.repos.keywords.listAllKeywords().length;
		const remainAdjectives = ctx.repos.keywords.listAllAdjectives().length;

		const examples =
			forgotten.length > 0
				? ` (e.g. ${forgotten.slice(0, 5).map((doc) => doc.keyword).join(', ')}${forgotten.length > 5 ? ', ...' : ''})`
				: '';
		ctx.log(
			'keyword',
			`Forget: ${forgotten.length} forgotten of ${eligible.length} older than ${FORGET_AFTER_DAYS} days, ${remainKeywords} remain${examples}`,
		);
		ctx.log(
			'keyword',
			`Forget(adjective): ${forgottenAdj.length} forgotten of ${eligibleAdj.length} older than ${FORGET_AFTER_DAYS} days${excludedAdj.length > 0 ? `, ${excludedAdj.length} excluded` : ''}, ${remainAdjectives} remain`,
		);

		if (ctx.config.master) {
			const since = nowMs - 1000 * 60 * 60 * 24;
			const learned = ctx.repos.keywords.listKeywordsLearnedAfter(since);
			const learnedCount = learned.length;
			const properCount = learned.filter((doc) => doc.kind === 'proper').length;
			const commonCount = learned.filter((doc) => doc.kind === 'common').length;
			const trendCount = learned.filter((doc) => doc.kind === 'trend').length;
			const taughtCount = learned.filter((doc) => doc.kind === 'taught').length;
			const learnedAdjCount = ctx.repos.keywords
				.listAllAdjectives()
				.filter((doc) => doc.learnedAt >= since).length;

			const breakdown: string[] = [];
			if (properCount + commonCount > 0) {
				breakdown.push(`固有名詞 ${properCount}`, `普通名詞 ${commonCount}`);
			}
			if (trendCount > 0) {
				breakdown.push(`ランキング ${trendCount}`);
			}
			if (taughtCount > 0) {
				breakdown.push(`会話 ${taughtCount}`);
			}

			const reportText = [
				'語句の学習のレポートです',
				`覚えた: ${learnedCount}個${breakdown.length > 0 ? `(${breakdown.join(' / ')})` : ''} / 忘れた: ${forgotten.length}個 / いま覚えている: ${remainKeywords}個`,
				`形容詞: 覚えた ${learnedAdjCount}個 / 忘れた ${totalForgottenAdj}個 / いま覚えている ${remainAdjectives}個`,
			].join('\n');

			await notifyMaster(ctx, ctx.config.master, reportText, {
				onError: (err) => ctx.log('keyword', `Failed to send report: ${String(err)}`),
			});
		}

		return {
			forgottenKeywords: forgotten.length,
			forgottenAdjectives: totalForgottenAdj,
		};
	};

	const keywordPolicy: KeywordPolicy = {
		minIntervalMs: MIN_LEARN_MINUTES * 60 * 1000,
		maxIntervalMs: MAX_LEARN_MINUTES * 60 * 1000,
		runLearn,
		handleMention,
	};

	const itemProvider = (ctx: BuiltinModuleContext): ItemProvider => {
		return (rng, providerOpts) => {
			const learnedBeforeMs = providerOpts?.cutoffMs ?? Infinity;
			const keywords = getLearnedKeywords(ctx.repos.keywords, learnedBeforeMs);
			const adjectives = getLearnedAdjectives(ctx.repos.keywords, learnedBeforeMs);
			const raw = genItemWithKeyword(keywords, rng, adjectives);
			if (providerOpts?.source === 'poll') {
				return raw;
			}
			return ctx.mfm.neutralize(raw);
		};
	};

	const registerDailyJobs = (ctx: BuiltinModuleContext): void => {
		if (!ctx.config.keywordEnabled) return;
		ctx.scheduler.registerDailyJob('keyword.daily-forget-and-report', {
			hour: 0,
			legacyKey: { module: 'keyword', field: 'lastForgotOn' },
			onRun: async () => {
				await runDailyForgetAndReport(ctx, defaultRng);
			},
		});
	};

	return {
		keywordPolicy,
		itemProvider,
		registerDailyJobs,
		runDailyForgetAndReport,
	};
}
