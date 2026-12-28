import type {
	ChannelConnection,
	CustomEmojiCatalogService,
	JstClock,
	LlmService,
	MfmService,
	MisskeyClient,
	MorphAnalyzer,
	Note,
	PersistentTimerOptions,
	RenderService,
	Repositories,
	Scheduler,
	User,
} from '../../core/index.js';
import type { BuiltinSerifs } from '../serifs.js';
import type { BuiltinRuntimeConfig } from './config.js';
import type { ExtensionPoints } from './extension-points.js';
import type { FriendHandle } from './friend-handle.js';
import type { DownloadOptions } from './safe-download.js';

export interface SubscribeReplyOptions {
	readonly ttlMs?: number | undefined;
}

export type StopHook = () => void | Promise<void>;
export type PageEventListener = (event: unknown) => void | Promise<void>;

/**
 * 全25標準モジュール(および Milestone 3 の拡張モジュール)が install(ctx) で受け取る共通窓口。
 */
export interface BuiltinModuleContext {
	readonly account: User;
	readonly version: string;
	readonly moduleNames: readonly string[];
	readonly lastSleepedAt: number;

	readonly client: MisskeyClient;
	readonly repos: Repositories;
	readonly scheduler: Scheduler;
	readonly clock: JstClock;
	readonly mfm: MfmService;
	readonly morph: MorphAnalyzer;
	readonly render: RenderService;
	readonly llm: LlmService;
	readonly emojiCatalog: CustomEmojiCatalogService;
	readonly config: BuiltinRuntimeConfig;
	readonly extensions: ExtensionPoints;
	readonly serifs: BuiltinSerifs;

	post(params: Record<string, unknown>): Promise<Note>;
	sendChat(userId: string, params: Record<string, unknown>): Promise<unknown>;
	/** config.host のホスト名を既定で trustedHosts に含めた安全なバイナリ取得 */
	downloadBuffer(url: string, options?: DownloadOptions): Promise<Buffer>;

	useSharedConnection(channel: string): ChannelConnection;
	connectToChannel(channel: string, params?: Record<string, unknown>): ChannelConnection;

	subscribeReply(
		moduleName: string,
		key: string | null,
		isChat: boolean,
		id: string,
		data?: unknown,
		opts?: SubscribeReplyOptions,
	): void;
	unsubscribeReply(moduleName: string, key: string | null): void;
	scheduleTimer(
		moduleName: string,
		delayMs: number,
		payload: unknown,
		opts?: PersistentTimerOptions,
	): string;

	lookupFriend(userId: string): FriendHandle | null;
	getOrCreateFriend(user: User): FriendHandle;
	getModuleData<T extends Record<string, unknown> = Record<string, unknown>>(moduleName: string): T;
	setModuleData(moduleName: string, data: Record<string, unknown>): void;
	isMaster(user: Pick<User, 'username' | 'host'>): boolean;

	onPageEvent(listener: PageEventListener): () => void;
	/** ストリームが切断後に再接続されたときの通知を受け取る(初回接続では発火しない) */
	onStreamReconnect(listener: () => void | Promise<void>): () => void;
	onStop(fn: StopHook): void;
	log(moduleName: string, msg: string): void;
}
