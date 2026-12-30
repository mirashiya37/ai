import type { ContextHook, GameSessionRecord, HandlerResult, Note } from '../../core/index.js';
import type { FriendHandle } from './friend-handle.js';
import type { BuiltinMessage } from './message-adapter.js';
import type { BuiltinModuleContext } from './module-context.js';

export interface ItemProviderOptions {
	/** おみくじ用: 当日 JST 0時前の学習語句のみに絞るカットオフ UNIX ミリ秒 */
	readonly cutoffMs?: number | undefined;
	/** 呼び出し元モジュール名 */
	readonly source?: 'fortune' | 'noting' | 'poll' | undefined;
}

/**
 * アイテム文字列を生成するプロバイダ。
 * 学習語句などユーザー由来文字列を含める場合は、MFM として安全な文字列を返すこと。
 */
export type ItemProvider = (rng: () => number, opts?: ItemProviderOptions) => string;

export type TalkReactionHandler = (
	msg: BuiltinMessage,
	ctx: BuiltinModuleContext,
) => Promise<boolean | HandlerResult | undefined> | boolean | HandlerResult | undefined;

export interface GameWinEvent {
	readonly game: 'kazutori' | 'guessing-game' | 'reversi';
	readonly userId: string;
	readonly friend: FriendHandle | null;
}

export interface KeywordPolicy {
	readonly minIntervalMs?: number | undefined;
	readonly maxIntervalMs?: number | undefined;
	/** 指定時は標準学習の代わりにこの関数を学習本体として実行する */
	readonly runLearn?: ((ctx: BuiltinModuleContext, rng: () => number) => Promise<void>) | undefined;
	readonly filterCandidates?: ((notes: readonly Note[]) => Promise<readonly string[]> | readonly string[]) | undefined;
	readonly onLearnedNote?: ((note: Note, keyword: string, ctx: BuiltinModuleContext) => Promise<void> | void) | undefined;
	readonly handleMention?: ((msg: BuiltinMessage, ctx: BuiltinModuleContext) => Promise<boolean | HandlerResult | undefined>) | undefined;
}

export interface NotingPolicy {
	/** 10分おきの抽選確率(v2-base 既定: 0.04) */
	readonly probability?: number | undefined;
	/** 独自投稿生成フック(返り値があれば既定投稿の代わりに使用) */
	readonly buildNote?: ((ctx: BuiltinModuleContext, rng: () => number) => Promise<string | null> | string | null) | undefined;
}

/**
 * aichat アクセス可否判定結果。
 * reply を指定した場合、handled 省略時は自動的に true(後段モジュールへフォールバックしない)として扱う。
 */
export type AiChatAccessResult =
	| { readonly allowed: true }
	| { readonly allowed: false; readonly reply?: string | undefined; readonly handled?: boolean | undefined };

export interface AiChatPromptContext {
	readonly question: string;
	readonly history: readonly { readonly role: string; readonly content: string }[];
}

export interface AiChatPolicy {
	readonly checkAccess?: ((msg: BuiltinMessage, ctx: BuiltinModuleContext) => AiChatAccessResult) | undefined;
	readonly resolveModel?: ((requestedVariant: string | undefined, previousModel: string | undefined, ctx: BuiltinModuleContext) => string) | undefined;
	readonly prepareQuestion?: ((question: string, ctx: BuiltinModuleContext) => Promise<string> | string) | undefined;
	readonly preparePrompt?: ((basePrompt: string, ctx: BuiltinModuleContext, info?: AiChatPromptContext) => Promise<string> | string) | undefined;
	readonly postProcessReply?: ((text: string, ctx: BuiltinModuleContext) => Promise<string> | string) | undefined;
}

export interface PollPolicy {
	/** 60分おきの抽選確率(v2-base 既定: 0.1) */
	readonly probability?: number | undefined;
	readonly isManualAllowed?: ((msg: BuiltinMessage, ctx: BuiltinModuleContext) => boolean) | undefined;
	readonly buildExtraPoll?: ((ctx: BuiltinModuleContext, rng: () => number) => Promise<{ title: string; choices: string[]; noteText?: string } | null>) | undefined;
	readonly onPollPosted?: ((noteId: string, durationMs: number, ctx: BuiltinModuleContext) => Promise<void> | void) | undefined;
	/** 永続タイマー発火時フック。true を返したらリマインド処理完了として結果発表をスキップする */
	readonly onTimeout?: ((data: unknown, ctx: BuiltinModuleContext) => Promise<boolean>) | undefined;
}

export interface ReminderPolicy {
	/** リマインダー催促間隔(v2-base 既定: 12時間) */
	readonly notifyIntervalMs?: number | undefined;
	readonly handleCustomCommand?: ((msg: BuiltinMessage, ctx: BuiltinModuleContext) => Promise<boolean | HandlerResult | undefined>) | undefined;
	readonly onRemindTick?: ((remindId: string, ctx: BuiltinModuleContext) => Promise<boolean>) | undefined;
}

export interface ReversiPolicy {
	/** 既定の強さ(v2-base 既定: 4) */
	readonly defaultStrength?: number | undefined;
	readonly parseStrength?: ((msg: BuiltinMessage, friend: FriendHandle) => number | null | undefined) | undefined;
	readonly formatPostText?: ((baseText: string) => string) | undefined;
}

export interface CheckEmojisPostContext {
	readonly msg?: BuiltinMessage | undefined;
	readonly hasMore: boolean;
}

export interface CheckEmojisPolicy {
	readonly initialLimit?: number | undefined;
	readonly maxFetch?: number | undefined;
	readonly postNewEmojis?: ((emojis: readonly { id: string; name: string }[], ctx: BuiltinModuleContext, info: CheckEmojisPostContext) => Promise<void>) | undefined;
	readonly onPermissionError?: ((err: unknown, ctx: BuiltinModuleContext, msg?: BuiltinMessage) => Promise<void> | void) | undefined;
}

export type EmojiReactResolution =
	| string
	| { readonly reaction: string; readonly immediate?: boolean | undefined }
	| null;

export interface EmojiReactPolicy {
	readonly resolveReaction?: ((note: Note, defaultReaction: string | null, ctx: BuiltinModuleContext) => Promise<EmojiReactResolution> | EmojiReactResolution) | undefined;
}

export interface KazutoriPolicy {
	/** 制限時間(分。v2-base 既定: 10) */
	readonly limitMinutes?: number | undefined;
	readonly onGameStarted?: ((noteId: string, limitMinutes: number, ctx: BuiltinModuleContext) => Promise<void> | void) | undefined;
	/**
	 * 進行中ゲームの監視ティックフック(残り5分/1分リマインド等)。
	 * 注意: 渡される `record` は crawl 開始時点のスナップショットのため、`await` を挟んで
	 * `ctx.repos.gameSessions.upsert(...)` する場合は、直前に `findById(record.id)` で
	 * 最新レコードを読み直してマージすること(並行する投票の取りこぼしを防ぐため)。
	 */
	readonly onCrawlTick?: ((record: GameSessionRecord, elapsedMs: number, ctx: BuiltinModuleContext) => Promise<void>) | undefined;
}

export type TalkContextHook = (
	key: string | null,
	msg: BuiltinMessage,
	data: unknown,
	ctx: BuiltinModuleContext,
) => Promise<void | boolean | HandlerResult>;

/**
 * Milestone 3 の src/extensions/ がベースコードを書き換えずに差し込む拡張ポイント定義。
 * 未指定の項目はすべて v2-base(upstream/master 準拠)の既定挙動にフォールバックする。
 */
export interface ExtensionPoints {
	readonly itemProvider?: ItemProvider | undefined;
	readonly scheduleOverrides?: Readonly<Partial<Record<string, number>>> | undefined;
	readonly registerExtraJobs?: ((ctx: BuiltinModuleContext) => void) | undefined;
	readonly talkReactions?: readonly TalkReactionHandler[] | undefined;
	readonly talkContextHook?: TalkContextHook | undefined;
	readonly resolveFriendName?: ((friend: FriendHandle) => string | null | undefined) | undefined;
	readonly onGameWin?: ((event: GameWinEvent, ctx: BuiltinModuleContext) => Promise<void> | void) | undefined;
	readonly onStreamEvent?: ((type: string, body: unknown, ctx: BuiltinModuleContext) => Promise<void> | void) | undefined;
	readonly keywordPolicy?: KeywordPolicy | undefined;
	readonly notingPolicy?: NotingPolicy | undefined;
	readonly aichatPolicy?: AiChatPolicy | undefined;
	readonly pollPolicy?: PollPolicy | undefined;
	readonly reminderPolicy?: ReminderPolicy | undefined;
	readonly reversiPolicy?: ReversiPolicy | undefined;
	readonly checkEmojisPolicy?: CheckEmojisPolicy | undefined;
	readonly emojiReactPolicy?: EmojiReactPolicy | undefined;
	readonly kazutoriPolicy?: KazutoriPolicy | undefined;
	readonly serifsOverrides?: Readonly<Record<string, unknown>> | undefined;
}
