import type { IncomingMessage, JstClock, MisskeyClient, ReplyOptions, User } from '../../core/index.js';

const KANA_MAP: readonly (readonly [string, string])[] = [
	['ガ', 'ｶﾞ'], ['ギ', 'ｷﾞ'], ['グ', 'ｸﾞ'], ['ゲ', 'ｹﾞ'], ['ゴ', 'ｺﾞ'],
	['ザ', 'ｻﾞ'], ['ジ', 'ｼﾞ'], ['ズ', 'ｽﾞ'], ['ゼ', 'ｾﾞ'], ['ゾ', 'ｿﾞ'],
	['ダ', 'ﾀﾞ'], ['ヂ', 'ﾁﾞ'], ['ヅ', 'ﾂﾞ'], ['デ', 'ﾃﾞ'], ['ド', 'ﾄﾞ'],
	['バ', 'ﾊﾞ'], ['ビ', 'ﾋﾞ'], ['ブ', 'ﾌﾞ'], ['ベ', 'ﾍﾞ'], ['ボ', 'ﾎﾞ'],
	['パ', 'ﾊﾟ'], ['ピ', 'ﾋﾟ'], ['プ', 'ﾌﾟ'], ['ペ', 'ﾍﾟ'], ['ポ', 'ﾎﾟ'],
	['ヴ', 'ｳﾞ'], ['ヷ', 'ﾜﾞ'], ['ヺ', 'ｦﾞ'],
	['ア', 'ｱ'], ['イ', 'ｲ'], ['ウ', 'ｳ'], ['エ', 'ｴ'], ['オ', 'ｵ'],
	['カ', 'ｶ'], ['キ', 'ｷ'], ['ク', 'ｸ'], ['ケ', 'ｹ'], ['コ', 'ｺ'],
	['サ', 'ｻ'], ['シ', 'ｼ'], ['ス', 'ｽ'], ['セ', 'ｾ'], ['ソ', 'ｿ'],
	['タ', 'ﾀ'], ['チ', 'ﾁ'], ['ツ', 'ﾂ'], ['テ', 'ﾃ'], ['ト', 'ﾄ'],
	['ナ', 'ﾅ'], ['ニ', 'ﾆ'], ['ヌ', 'ﾇ'], ['ネ', 'ﾈ'], ['ノ', 'ﾉ'],
	['ハ', 'ﾊ'], ['ヒ', 'ﾋ'], ['フ', 'ﾌ'], ['ヘ', 'ﾍ'], ['ホ', 'ﾎ'],
	['マ', 'ﾏ'], ['ミ', 'ﾐ'], ['ム', 'ﾑ'], ['メ', 'ﾒ'], ['モ', 'ﾓ'],
	['ヤ', 'ﾔ'], ['ユ', 'ﾕ'], ['ヨ', 'ﾖ'],
	['ラ', 'ﾗ'], ['リ', 'ﾘ'], ['ル', 'ﾙ'], ['レ', 'ﾚ'], ['ロ', 'ﾛ'],
	['ワ', 'ﾜ'], ['ヲ', 'ｦ'], ['ン', 'ﾝ'],
	['ァ', 'ｧ'], ['ィ', 'ｨ'], ['ゥ', 'ｩ'], ['ェ', 'ｪ'], ['ォ', 'ｫ'],
	['ッ', 'ｯ'], ['ャ', 'ｬ'], ['ュ', 'ｭ'], ['ョ', 'ｮ'],
	['ー', 'ｰ'],
];

const ZENKAKU_RE = new RegExp(`(${KANA_MAP.map(([z]) => z).join('|')})`, 'g');
const HANKAKU_RE = new RegExp(`(${KANA_MAP.map(([, h]) => h).join('|')})`, 'g');
const ZENKAKU_TO_HANKAKU = new Map<string, string>(KANA_MAP.map(([z, h]) => [z, h]));
const HANKAKU_TO_ZENKAKU = new Map<string, string>(KANA_MAP.map(([z, h]) => [h, z]));

export function katakanaToHiragana(str: string): string {
	return str.replace(/[\u30a1-\u30f6]/g, (match) => String.fromCharCode(match.charCodeAt(0) - 0x60));
}

export function hiraganaToKatakana(str: string): string {
	return str.replace(/[\u3041-\u3096]/g, (match) => String.fromCharCode(match.charCodeAt(0) + 0x60));
}

export function zenkakuToHankaku(str: string): string {
	return str
		.replace(ZENKAKU_RE, (match) => ZENKAKU_TO_HANKAKU.get(match) ?? match)
		.replace(/゛/g, 'ﾞ')
		.replace(/゜/g, 'ﾟ');
}

export function hankakuToZenkaku(str: string): string {
	return str
		.replace(HANKAKU_RE, (match) => HANKAKU_TO_ZENKAKU.get(match) ?? match)
		.replace(/ﾞ/g, '゛')
		.replace(/ﾟ/g, '゜');
}

export function includes(text: string | null | undefined, words: readonly string[]): boolean {
	if (text == null) return false;
	const normalized = katakanaToHiragana(hankakuToZenkaku(text)).toLowerCase();
	const normalizedWords = words.map((word) => katakanaToHiragana(word).toLowerCase());
	return normalizedWords.some((word) => normalized.includes(word));
}

/**
 * メンション除去済みテキストの先頭が指定語と一致し、直後が末尾・空白・句読点・記号等の境界であるかを判定する。
 * 例: 「はい」「はい、終わりました」「はい〜」は一致し、「ハイタッチ」「はいたっち」は一致しない。
 */
export function startsWithReplyWord(text: string | null | undefined, words: readonly string[]): boolean {
	if (text == null) return false;
	const normalized = katakanaToHiragana(hankakuToZenkaku(text)).trim().toLowerCase();
	if (normalized.length === 0) return false;
	for (const word of words) {
		const target = katakanaToHiragana(word).toLowerCase();
		if (!normalized.startsWith(target)) continue;
		const rest = normalized.slice(target.length);
		if (rest.length === 0 || /^[\s、。，．,.!！?？~\u301c\uff5eー…♪♥♡:：()（）\[\]「」]|^[\p{Emoji_Presentation}\p{Extended_Pictographic}]/u.test(rest)) {
			return true;
		}
	}
	return false;
}

export function or(text: string | null | undefined, words: readonly (string | RegExp)[]): boolean {
	if (text == null) return false;
	const normalized = katakanaToHiragana(hankakuToZenkaku(text));
	const normalizedWords = words.map((word) => (typeof word === 'string' ? katakanaToHiragana(word) : word));

	return normalizedWords.some((word) => {
		function denoise(input: string): string {
			let cur = input.trim();
			if (cur.startsWith('@')) {
				cur = cur.replace(/^@[a-zA-Z0-1\-_]+/, '').trim();
			}

			const step = () => {
				cur = cur.replace(/[！!]+$/, '');
				cur = cur.replace(/っ+$/, '');
				cur = cur.replace(/ー+$/, '') + (typeof word === 'string' && word[word.length - 1] === 'ー' ? 'ー' : '');
				cur = cur.replace(/。$/, '');
				cur = cur.replace(/です$/, '');
				cur = cur.replace(/(\.|…)+$/, '');
				cur = cur.replace(/[♪♥]+$/, '');
				cur = cur.replace(/^藍/, '');
				cur = cur.replace(/^ちゃん/, '');
				cur = cur.replace(/、+$/, '');
			};

			let prev = cur;
			let next: string | null = null;
			while (prev !== next) {
				prev = cur;
				step();
				next = cur;
			}
			return cur;
		}

		if (typeof word === 'string') {
			return normalized === word || denoise(normalized) === word;
		}
		return word.test(normalized) || word.test(denoise(normalized));
	});
}

/**
 * 2つの候補のうち、どちらから選ぶかを決める。preferred を rate の確率で選び、選んだ側が空なら、もう一方を返す。
 * 乱数はこの中で1回だけ消費する。
 */
export function choosePool<T>(
	preferred: readonly T[],
	other: readonly T[],
	rate: number,
	random: () => number = Math.random,
): readonly T[] {
	const usePreferred = random() < rate;
	const [first, second] = usePreferred ? [preferred, other] : [other, preferred];
	return first.length > 0 ? first : second;
}

/**
 * マスター(config.master)のユーザーか。このサーバのローカルユーザー(host が null/undefined)に限る。
 */
export function isMaster(user: Pick<User, 'username' | 'host'>, master: string | undefined): boolean {
	return Boolean(master) && user.username === master && user.host == null;
}

export type SerifVariant = string | readonly string[];
export type SerifOrFn = SerifVariant | ((name?: string | null) => SerifVariant);

/**
 * 親愛度に応じてセリフを選ぶ(好き: love、普通: normal、嫌い: hate)。
 * 境目の既定は love >= 5、hate <= -3。
 */
export function byLove(
	friend: { readonly love: number; readonly name?: string | null | undefined },
	serif: {
		readonly normal: SerifOrFn;
		readonly love?: SerifOrFn | undefined;
		readonly hate?: SerifOrFn | undefined;
	},
	thresholds: { readonly love?: number | undefined; readonly hate?: number | undefined } = {},
): SerifVariant {
	const loveThreshold = thresholds.love ?? 5;
	const hateThreshold = thresholds.hate ?? -3;
	const chosen =
		serif.love !== undefined && friend.love >= loveThreshold
			? serif.love
			: serif.hate !== undefined && friend.love <= hateThreshold
				? serif.hate
				: serif.normal;
	return typeof chosen === 'function' ? chosen(friend.name) : chosen;
}

const INVALID_INTERPOLATE_CHARS = ['@', '#', '*', ':', '(', ')', '[', ']', ' ', '　'] as const;

export function safeForInterpolate(text: string): boolean {
	return !INVALID_INTERPOLATE_CHARS.some((c) => text.includes(c));
}

/**
 * 旧 getDate() 互換の JST スラッシュ形式日付(Y/M1/D、ゼロ埋めなし)を返す。
 */
export function formatSlashJstDate(clock: JstClock, ms?: number): string {
	const p = clock.jstParts(ms);
	return `${p.year}/${p.month1}/${p.day}`;
}

export interface SameJstDayOptions {
	/**
	 * 移行データの旧形式。
	 * - 'slash': Y/M1/D (friends.lastLoveIncrementedAt, incLoveOncePerDay, reversi.lastPlayedAt, talk)
	 * - 'hyphen0': Y-M0-D (valentine, chart, check-custom-emojis, maze の lastPosted)
	 * 既定は 'slash' (YYYY-MM-DD と衝突しない)。
	 */
	readonly legacyFormat?: 'slash' | 'hyphen0' | undefined;
	readonly nowMs?: number | undefined;
}

/**
 * 記録済み日付文字列が、現在の JST 当日と一致するかを判定する(新旧日付形式互換)。
 */
export function isSameJstDay(recorded: unknown, clock: JstClock, options: SameJstDayOptions = {}): boolean {
	if (typeof recorded !== 'string' || recorded.length === 0) return false;
	const nowMs = options.nowMs;
	const todayIso = clock.jstDateKey(nowMs);
	if (recorded === todayIso) return true;

	const legacyFormat = options.legacyFormat ?? 'slash';
	if (legacyFormat === 'slash') {
		return recorded === formatSlashJstDate(clock, nowMs);
	}
	return recorded === clock.legacyJstDateKey(nowMs);
}

/**
 * 投稿への返信の頭に、送った人へのメンション(@username / @username@host)を付ける。
 * チャットは相手が決まっているため付けない。
 */
export function withMention(msg: Pick<IncomingMessage, 'isChat' | 'user'>, text: string): string {
	if (msg.isChat) return text;
	const { username, host } = msg.user;
	return `@${username}${host ? `@${host}` : ''} ${text}`;
}

/**
 * msg.reply() で、送った人へのメンションを頭に付けて返信する。
 */
export function replyWithMention(
	msg: Pick<IncomingMessage, 'isChat' | 'user' | 'reply'>,
	text: string,
	opts?: ReplyOptions,
): Promise<unknown> {
	return msg.reply(withMention(msg, text), opts);
}

export interface NotifyMasterTarget {
	readonly client: Pick<MisskeyClient, 'api'>;
	sendChat(userId: string, params: Record<string, unknown>): Promise<unknown>;
}

/**
 * マスターにチャットで知らせる。
 * masterUsername も userId も無ければ何もしない。送信失敗時は onError に渡して例外にしない。
 */
export async function notifyMaster(
	target: NotifyMasterTarget,
	masterUsername: string | undefined,
	text: string,
	options: {
		readonly userId?: string | undefined;
		readonly onError?: ((err: unknown) => void) | undefined;
	} = {},
): Promise<boolean> {
	if (options.userId == null && !masterUsername) return false;

	try {
		const userId =
			options.userId ??
			(await target.client.api<{ id: string }>('users/show', { username: masterUsername })).id;
		await target.sendChat(userId, { text });
		return true;
	} catch (err) {
		options.onError?.(err);
		return false;
	}
}
