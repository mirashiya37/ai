import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
	ROUTING_STAGE_ORDER,
	type AiDatabase,
	type AiModule,
	type ChannelConnection,
	type ChatMessage,
	type CustomEmojiCatalogService,
	type EventRouter,
	type JstClock,
	type LlmService,
	type LogFn,
	type MfmService,
	type MisskeyClient,
	type MisskeyStream,
	type MorphAnalyzer,
	type Note,
	type RenderService,
	type Repositories,
	type RoutingStage,
	type Scheduler,
	type User,
} from '../../core/index.js';
import { builtinSerifs, type BuiltinSerifs } from '../serifs.js';
import type { BuiltinRuntimeConfig } from './config.js';
import type { ExtensionPoints } from './extension-points.js';
import { FriendHandle, type FriendHandleDeps } from './friend-handle.js';
import { isMaster } from './helpers.js';
import { BuiltinMessage, isLeadingMentionTo } from './message-adapter.js';
import type { BuiltinModuleContext, PageEventListener, StopHook } from './module-context.js';
import { downloadBuffer, type DownloadOptions } from './safe-download.js';

export interface RoutingManifestLike {
	readonly stages: Readonly<Record<RoutingStage, readonly string[]>>;
	readonly passiveOnly: readonly string[];
}

export interface AiRuntimeOptions {
	readonly account: User;
	readonly version: string;
	readonly config: BuiltinRuntimeConfig;
	readonly client: MisskeyClient;
	readonly stream: MisskeyStream;
	readonly db: AiDatabase;
	readonly repos: Repositories;
	readonly router: EventRouter;
	readonly scheduler: Scheduler;
	readonly clock: JstClock;
	readonly mfm: MfmService;
	readonly morph: MorphAnalyzer;
	readonly render: RenderService;
	readonly llm: LlmService;
	readonly emojiCatalog: CustomEmojiCatalogService;
	readonly extensions?: ExtensionPoints | undefined;
	readonly logger?: LogFn | undefined;
	readonly sleepFn?: ((ms: number) => Promise<void>) | undefined;
	/** chatUser チャンネルの無通信切断タイムアウト ms(既定: 2分) */
	readonly chatTimeoutMs?: number | undefined;
	/** stop() 時の進行中ハンドラ待機上限 ms(既定: 10秒) */
	readonly drainTimeoutMs?: number | undefined;
	/** メッセージ受信時の users/show バックグラウンド更新を有効にするか(既定: true) */
	readonly refreshUserOnMessage?: boolean | undefined;
	/** 定期1行ヘルスログの間隔 ms(既定: 1時間、0以下で無効) */
	readonly healthLogIntervalMs?: number | undefined;
}

interface ActiveChatChannel {
	conn: ChannelConnection;
	timer: ReturnType<typeof setTimeout>;
}

/**
 * 旧 藍 クラスのクリーンな DI 版ランタイム。
 * モジュール登録・マニフェスト1対1検証・優先度順ルーティング登録・ストリーム接続・冪等グレースフル停止を担う。
 */
export class AiRuntime {
	private readonly opts: AiRuntimeOptions;
	private readonly logger: LogFn;
	private readonly extensions: ExtensionPoints;
	private readonly serifs: BuiltinSerifs;
	private readonly chatTimeoutMs: number;
	private readonly drainTimeoutMs: number;
	private readonly refreshUserOnMessage: boolean;
	private readonly healthLogIntervalMs: number;

	private readonly modules = new Map<string, AiModule<BuiltinModuleContext>>();
	private readonly stopHooks: StopHook[] = [];
	private readonly pageEventListeners = new Set<PageEventListener>();
	private readonly reconnectListeners = new Set<() => void | Promise<void>>();
	private readonly activeChatChannels = new Map<string, ActiveChatChannel>();
	private hasConnectedOnce = false;

	private mainStream: ChannelConnection | null = null;
	private wakingInterval: ReturnType<typeof setInterval> | null = null;
	private healthInterval: ReturnType<typeof setInterval> | null = null;
	private moduleNamesOrder: string[] = [];
	private lastSleepedAt: number;
	private started = false;
	private acceptingMessages = false;
	private stopPromise: Promise<void> | null = null;

	private inFlightCount = 0;
	private drainResolvers: Array<() => void> = [];

	constructor(options: AiRuntimeOptions) {
		this.opts = options;
		this.logger = options.logger ?? (() => {});
		this.extensions = options.extensions ?? {};
		this.serifs = mergeSerifs(builtinSerifs, this.extensions.serifsOverrides);
		this.chatTimeoutMs = options.chatTimeoutMs ?? 2 * 60 * 1000;
		this.drainTimeoutMs = options.drainTimeoutMs ?? 10_000;
		this.refreshUserOnMessage = options.refreshUserOnMessage ?? true;
		this.healthLogIntervalMs = options.healthLogIntervalMs ?? 60 * 60 * 1000;

		const meta = this.opts.repos.kv.get<{ lastWakingAt?: number }>('meta', 'root');
		this.lastSleepedAt =
			typeof meta?.lastWakingAt === 'number' && Number.isFinite(meta.lastWakingAt)
				? meta.lastWakingAt
				: this.opts.clock.nowMs();
	}

	registerModule(mod: AiModule<BuiltinModuleContext>): void {
		if (this.started) {
			throw new Error(`Cannot register module "${mod.name}" after runtime has started`);
		}
		if (this.modules.has(mod.name)) {
			throw new Error(`Duplicate module registration: "${mod.name}"`);
		}
		this.modules.set(mod.name, mod);
	}

	registerModules(mods: readonly AiModule<BuiltinModuleContext>[]): void {
		for (const mod of mods) {
			this.registerModule(mod);
		}
	}

	/**
	 * マニフェストと登録済みモジュールの 1対1 完全一致を検証し、ランタイムを起動する。
	 */
	start(manifest: RoutingManifestLike): void {
		if (this.started) {
			throw new Error('AiRuntime is already started');
		}

		const orderedNames = validateManifest(manifest, this.modules);
		this.moduleNamesOrder = orderedNames;
		this.started = true;
		this.acceptingMessages = true;

		const ctx = this.createModuleContext();

		// 1. マニフェストのステージ順・配列順どおりに全モジュールを install し、フックを登録
		for (const stage of ROUTING_STAGE_ORDER) {
			for (const name of manifest.stages[stage]) {
				const mod = this.modules.get(name)!;
				this.logger(`Installing ${mod.name} module...`);
				const hooks = mod.install(ctx);
				if (hooks) {
					if (hooks.mentionHook) {
						this.opts.router.registerMentionHook(stage, mod.name, hooks.mentionHook);
					}
					if (hooks.contextHook) {
						this.opts.router.registerContextHook(mod.name, hooks.contextHook);
					}
					if (hooks.timeoutCallback) {
						this.opts.scheduler.registerTimeoutCallback(mod.name, hooks.timeoutCallback);
					}
				}
			}
		}

		for (const name of manifest.passiveOnly) {
			const mod = this.modules.get(name)!;
			this.logger(`Installing ${mod.name} module (passive)...`);
			const hooks = mod.install(ctx);
			if (hooks) {
				if (hooks.mentionHook) {
					this.logger(`[runtime] Warning: passiveOnly module "${mod.name}" returned a mentionHook (ignored)`);
				}
				if (hooks.contextHook) {
					this.opts.router.registerContextHook(mod.name, hooks.contextHook);
				}
				if (hooks.timeoutCallback) {
					this.opts.scheduler.registerTimeoutCallback(mod.name, hooks.timeoutCallback);
				}
			}
		}

		// 2. 拡張の追加定時ジョブ登録
		this.extensions.registerExtraJobs?.(ctx);

		// 3. main ストリーム接続
		this.attachMainStream(ctx);

		// 4. lastWakingAt 定期更新(10秒おき) & 定期1行ヘルスログ(既定1時間おき)
		this.logWaking();
		this.wakingInterval = setInterval(() => this.logWaking(), 10_000);
		if (this.healthLogIntervalMs > 0) {
			this.healthInterval = setInterval(() => this.logHealth(), this.healthLogIntervalMs);
			this.healthInterval.unref?.();
		}

		// 5. ストリーム・スケジューラ開始
		this.opts.stream.on('_connected_', () => {
			if (!this.hasConnectedOnce) {
				this.hasConnectedOnce = true;
				return;
			}
			for (const listener of this.reconnectListeners) {
				void Promise.resolve(listener()).catch((err) =>
					this.logger(`[runtime] onStreamReconnect listener error: ${String(err)}`),
				);
			}
		});
		this.opts.stream.connect();
		this.opts.scheduler.start();

		this.logger('AiRuntime v2 is now running!');
	}

	/**
	 * 冪等なグレースフルシャットダウン。
	 * 順: ①受付停止 → ②進行中ハンドラ・実行中スケジューラジョブの並行ドレイン待機(drainTimeoutMs 上限)
	 *   → ③onStop フック実行・chatUser 破棄 → ④stream.close() → ⑤morph.dispose() → ⑥db.close()
	 */
	async stop(): Promise<void> {
		if (this.stopPromise) return this.stopPromise;
		this.stopPromise = this.performStop();
		return this.stopPromise;
	}

	private async performStop(): Promise<void> {
		this.logger('[runtime] Stopping AiRuntime...');

		// ① 新規受付停止 (永続タイマー自体は DB に保持)
		this.acceptingMessages = false;
		if (this.wakingInterval) {
			clearInterval(this.wakingInterval);
			this.wakingInterval = null;
		}
		if (this.healthInterval) {
			clearInterval(this.healthInterval);
			this.healthInterval = null;
		}

		// ② 進行中ハンドラと実行中スケジューラジョブのドレイン待機
		await Promise.all([this.opts.scheduler.stop(this.drainTimeoutMs), this.drainInFlight()]);

		// ③ 全モジュールの onStop フック実行 + chatUser クリーンアップ
		for (const hook of this.stopHooks) {
			try {
				await hook();
			} catch (err) {
				this.logger(`[runtime] Error during onStop hook: ${String(err)}`);
			}
		}
		this.stopHooks.length = 0;

		for (const active of this.activeChatChannels.values()) {
			clearTimeout(active.timer);
			active.conn.dispose();
		}
		this.activeChatChannels.clear();

		if (this.mainStream) {
			this.mainStream.dispose();
			this.mainStream = null;
		}

		// ④ stream.close()
		this.opts.stream.close();

		// ⑤ morph.dispose()
		if (this.opts.morph.dispose) {
			try {
				await this.opts.morph.dispose();
			} catch (err) {
				this.logger(`[runtime] Error during morph.dispose: ${String(err)}`);
			}
		}

		// ⑥ db.close()
		this.opts.db.close();
		this.logger('[runtime] AiRuntime stopped cleanly.');
	}

	private drainInFlight(): Promise<void> {
		if (this.inFlightCount <= 0) return Promise.resolve();
		return new Promise<void>((resolve) => {
			let settled = false;
			const done = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(() => {
				this.logger(`[runtime] Drain timed out with ${this.inFlightCount} in-flight handler(s)`);
				done();
			}, this.drainTimeoutMs);
			this.drainResolvers.push(done);
		});
	}

	private trackInFlight<T>(fn: () => Promise<T>): Promise<T | undefined> {
		if (!this.acceptingMessages) return Promise.resolve(undefined);
		this.inFlightCount++;
		return fn().finally(() => {
			this.inFlightCount--;
			if (this.inFlightCount <= 0 && this.drainResolvers.length > 0) {
				const resolvers = this.drainResolvers.splice(0, this.drainResolvers.length);
				for (const r of resolvers) r();
			}
		});
	}

	private logWaking(): void {
		try {
			const now = this.opts.clock.nowMs();
			const prev = this.opts.repos.kv.get<Record<string, unknown>>('meta', 'root') ?? {};
			this.opts.repos.kv.set('meta', 'root', { ...prev, lastWakingAt: now }, now);
		} catch (err) {
			this.logger(`[runtime] Failed to update lastWakingAt: ${String(err)}`);
		}
	}

	logHealth(): void {
		try {
			const mem = process.memoryUsage();
			const rssMb = (mem.rss / (1024 * 1024)).toFixed(1);
			const heapMb = (mem.heapUsed / (1024 * 1024)).toFixed(1);
			const dbPath = this.opts.db.filePath;
			const fileSizeKb = (p: string): string => {
				try {
					return (fs.statSync(p).size / 1024).toFixed(1);
				} catch {
					return '0.0';
				}
			};
			const dbKb = dbPath === ':memory:' ? '0.0' : fileSizeKb(dbPath);
			const walKb = dbPath === ':memory:' ? '0.0' : fileSizeKb(`${dbPath}-wal`);
			const ws = this.opts.stream.getStats();
			const morph = this.opts.morph.getStats?.();
			const morphPart = morph
				? `morph=${morph.mode}/${morph.residentAlive ? 'up' : 'down'}(q=${morph.interactiveQueueLength}+${morph.backgroundQueueLength},restarts=${morph.restartCount},exits=${morph.unexpectedExitCount})`
				: 'morph=n/a';
			const friendsCache = this.opts.repos.friends.getCacheSize();
			const contextsCount = this.opts.repos.contexts.listAll().length;
			const timersCount = this.opts.repos.timers.listAll().length;
			this.logger(
				`[health] rss=${rssMb}MB heap=${heapMb}MB db=${dbKb}KB wal=${walKb}KB ws=${ws.state}(reconn=${ws.reconnectCount},buf=${ws.sendBufferLength},drop=${ws.droppedSendCount}) ${morphPart} friendsCache=${friendsCache} contexts=${contextsCount} timers=${timersCount}`,
			);
		} catch (err) {
			this.logger(`[health] Failed to collect health metrics: ${String(err)}`);
		}
	}

	private createFriendDeps(): FriendHandleDeps {
		return {
			friends: this.opts.repos.friends,
			clock: this.opts.clock,
			logger: this.logger,
			resolveFriendName: this.extensions.resolveFriendName,
		};
	}

	private createMessage(payload: Note | ChatMessage, isChat: boolean): BuiltinMessage {
		const user: User = isChat
			? ((payload as ChatMessage).fromUser ?? {
					id: (payload as ChatMessage).fromUserId,
					name: null,
					username: (payload as ChatMessage).fromUserId,
					host: null,
				})
			: (payload as Note).user;

		const friend = FriendHandle.getOrCreate(user, this.createFriendDeps());

		if (this.refreshUserOnMessage) {
			void this.opts.client
				.api<User>('users/show', { userId: user.id })
				.then((fullUser) => {
					if (fullUser && typeof fullUser === 'object') {
						friend.updateUser(fullUser);
					}
				})
				.catch(() => {
					// users/show 失敗時はキャッシュされた user 情報のまま継続
				});
		}

		return new BuiltinMessage(payload, isChat, friend, {
			host: this.opts.config.host,
			accountUsername: this.opts.account.username,
			post: (params) => this.postNote(params),
			sendChat: (userId, params) => this.sendChatMessage(userId, params),
			sleepFn: this.opts.sleepFn,
			logger: this.logger,
		});
	}

	private async postNote(params: Record<string, unknown>): Promise<Note> {
		const res = await this.opts.client.api<{ createdNote: Note }>('notes/create', params);
		return res.createdNote;
	}

	private async sendChatMessage(userId: string, params: Record<string, unknown>): Promise<unknown> {
		return await this.opts.client.api('chat/messages/create-to-user', {
			toUserId: userId,
			...params,
		});
	}

	private attachMainStream(ctx: BuiltinModuleContext): void {
		const main = this.opts.stream.useSharedConnection('main');
		this.mainStream = main;

		main.on('mention', (raw: Note) => {
			void this.trackInFlight(async () => {
				if (raw.userId === this.opts.account.id) return;
				let data = raw;
				if (data.text == null) {
					data = await this.opts.client.api<Note>('notes/show', { noteId: data.id });
				}
				if (data.text && isLeadingMentionTo(data.text, this.opts.account.username, this.opts.config.host)) {
					const msg = this.createMessage(data, false);
					await this.opts.router.handleMessage(msg);
				}
			}).catch((err) => this.logger(`[runtime] mention handler error: ${String(err)}`));
		});

		main.on('reply', (raw: Note) => {
			void this.trackInFlight(async () => {
				if (raw.userId === this.opts.account.id) return;
				if (raw.text && isLeadingMentionTo(raw.text, this.opts.account.username, this.opts.config.host)) return;
				let data = raw;
				if (data.text == null) {
					data = await this.opts.client.api<Note>('notes/show', { noteId: data.id });
				}
				if (data.text && isLeadingMentionTo(data.text, this.opts.account.username, this.opts.config.host)) return;
				const msg = this.createMessage(data, false);
				await this.opts.router.handleMessage(msg);
			}).catch((err) => this.logger(`[runtime] reply handler error: ${String(err)}`));
		});

		main.on('renote', (data: Note) => {
			void this.trackInFlight(async () => {
				if (data.userId === this.opts.account.id) return;
				if (data.text == null && (data.files?.length ?? 0) === 0) return;
				await this.opts.client.api('notes/reactions/create', {
					noteId: data.id,
					reaction: 'love',
				});
			}).catch((err) => this.logger(`[runtime] renote reaction error: ${String(err)}`));
		});

		main.on('notification', (notification: { type?: string; user?: User }) => {
			if (!this.acceptingMessages) return;
			if (notification.type === 'reaction' && notification.user) {
				const friend = FriendHandle.getOrCreate(notification.user, this.createFriendDeps());
				friend.incLove(0.1);
			}
		});

		main.on('newChatMessage', (data: ChatMessage) => {
			if (!this.acceptingMessages) return;
			if (data.fromUserId === this.opts.account.id) return;

			void this.trackInFlight(async () => {
				const msg = this.createMessage(data, true);
				await this.opts.router.handleMessage(msg);
			}).catch((err) => this.logger(`[runtime] chat handler error: ${String(err)}`));

			if (data.fromUserId) {
				this.ensureChatChannel(data.fromUserId, data.fromUser);
			}
		});

		main.on('pageEvent', (event: unknown) => {
			if (!this.acceptingMessages) return;
			for (const listener of this.pageEventListeners) {
				void Promise.resolve(listener(event)).catch((err) =>
					this.logger(`[runtime] pageEvent listener error: ${String(err)}`),
				);
			}
		});

		main.on('*', (ev: { type: string; body: unknown }) => {
			if (!this.acceptingMessages) return;
			if (this.extensions.onStreamEvent) {
				void Promise.resolve(this.extensions.onStreamEvent(ev.type, ev.body, ctx)).catch((err) =>
					this.logger(`[runtime] onStreamEvent error (${ev.type}): ${String(err)}`),
				);
			}
		});
	}

	private ensureChatChannel(otherId: string, fromUser: User | undefined): void {
		const existing = this.activeChatChannels.get(otherId);
		if (existing) {
			clearTimeout(existing.timer);
			existing.timer = setTimeout(() => {
				existing.conn.dispose();
				this.activeChatChannels.delete(otherId);
			}, this.chatTimeoutMs);
			return;
		}

		const chatStream = this.opts.stream.connectToChannel('chatUser', { otherId });
		const resetTimer = () => {
			const rec = this.activeChatChannels.get(otherId);
			if (!rec) return;
			clearTimeout(rec.timer);
			rec.timer = setTimeout(() => {
				rec.conn.dispose();
				this.activeChatChannels.delete(otherId);
			}, this.chatTimeoutMs);
		};

		const timer = setTimeout(() => {
			chatStream.dispose();
			this.activeChatChannels.delete(otherId);
		}, this.chatTimeoutMs);

		this.activeChatChannels.set(otherId, { conn: chatStream, timer });

		chatStream.on('message', (chatData: ChatMessage) => {
			if (!this.acceptingMessages) return;
			if (chatData.fromUserId === this.opts.account.id) return;
			chatStream.send('read', { id: chatData.id });
			resetTimer();

			const resolvedFromUser = chatData.fromUser ?? fromUser;
			const enriched: ChatMessage = {
				...chatData,
				...(resolvedFromUser ? { fromUser: resolvedFromUser } : {}),
			};
			void this.trackInFlight(async () => {
				const msg = this.createMessage(enriched, true);
				await this.opts.router.handleMessage(msg);
			}).catch((err) => this.logger(`[runtime] chatUser handler error: ${String(err)}`));
		});
	}

	private createModuleContext(): BuiltinModuleContext {
		const friendDeps = this.createFriendDeps();
		return {
			account: this.opts.account,
			version: this.opts.version,
			moduleNames: this.moduleNamesOrder,
			lastSleepedAt: this.lastSleepedAt,

			client: this.opts.client,
			repos: this.opts.repos,
			scheduler: this.opts.scheduler,
			clock: this.opts.clock,
			mfm: this.opts.mfm,
			morph: this.opts.morph,
			render: this.opts.render,
			llm: this.opts.llm,
			emojiCatalog: this.opts.emojiCatalog,
			config: this.opts.config,
			extensions: this.extensions,
			serifs: this.serifs,

			post: (params) => this.postNote(params),
			sendChat: (userId, params) => this.sendChatMessage(userId, params),
			downloadBuffer: (url, options?: DownloadOptions) => {
				const defaultTrusted = (() => {
					try {
						return [new URL(this.opts.config.host).hostname];
					} catch {
						return [];
					}
				})();
				return downloadBuffer(url, {
					...options,
					trustedHosts: options?.trustedHosts ?? defaultTrusted,
				});
			},

			useSharedConnection: (channel) => this.opts.stream.useSharedConnection(channel),
			connectToChannel: (channel, params) => this.opts.stream.connectToChannel(channel, params),

			subscribeReply: (moduleName, key, isChat, id, data, opts) => {
				const now = this.opts.clock.nowMs();
				this.opts.repos.contexts.upsert({
					id: randomUUID(),
					isChat,
					noteId: isChat ? null : id,
					userId: isChat ? id : null,
					module: moduleName,
					key,
					data,
					expiresAt: opts?.ttlMs != null ? now + opts.ttlMs : null,
					createdAt: now,
				});
			},

			unsubscribeReply: (moduleName, key) => {
				this.opts.repos.contexts.deleteByModuleAndKey(moduleName, key);
			},

			scheduleTimer: (moduleName, delayMs, payload, opts) => {
				return this.opts.scheduler.schedulePersistentTimer(moduleName, delayMs, payload, opts);
			},

			lookupFriend: (userId) => FriendHandle.lookup(userId, friendDeps),
			getOrCreateFriend: (user) => FriendHandle.getOrCreate(user, friendDeps),

			getModuleData: <T extends Record<string, unknown> = Record<string, unknown>>(moduleName: string): T => {
				const doc = this.opts.repos.kv.get<{ module?: string; data?: Record<string, unknown> }>(
					'moduleData',
					moduleName,
				);
				if (doc && doc.data && typeof doc.data === 'object' && !Array.isArray(doc.data)) {
					return doc.data as T;
				}
				return {} as T;
			},

			setModuleData: (moduleName, data) => {
				this.opts.repos.kv.set(
					'moduleData',
					moduleName,
					{ module: moduleName, data },
					this.opts.clock.nowMs(),
				);
			},

			isMaster: (user) => isMaster(user, this.opts.config.master),

			onPageEvent: (listener) => {
				this.pageEventListeners.add(listener);
				return () => {
					this.pageEventListeners.delete(listener);
				};
			},

			onStreamReconnect: (listener) => {
				this.reconnectListeners.add(listener);
				return () => {
					this.reconnectListeners.delete(listener);
				};
			},

			onStop: (fn) => {
				this.stopHooks.push(fn);
			},

			log: (moduleName, msg) => {
				this.logger(`[${moduleName}] ${msg}`);
			},
		};
	}
}

function validateManifest(
	manifest: RoutingManifestLike,
	registered: ReadonlyMap<string, AiModule<BuiltinModuleContext>>,
): string[] {
	const manifestNames = new Set<string>();
	const ordered: string[] = [];

	const addName = (name: string) => {
		if (manifestNames.has(name)) {
			throw new Error(`Duplicate module "${name}" in routing manifest`);
		}
		manifestNames.add(name);
		ordered.push(name);
	};

	for (const stage of ROUTING_STAGE_ORDER) {
		for (const name of manifest.stages[stage]) {
			addName(name);
		}
	}
	for (const name of manifest.passiveOnly) {
		addName(name);
	}

	const missing: string[] = [];
	for (const name of manifestNames) {
		if (!registered.has(name)) {
			missing.push(name);
		}
	}

	const extra: string[] = [];
	for (const name of registered.keys()) {
		if (!manifestNames.has(name)) {
			extra.push(name);
		}
	}

	if (missing.length > 0 || extra.length > 0) {
		const parts: string[] = [];
		if (missing.length > 0) parts.push(`missing=[${missing.join(', ')}]`);
		if (extra.length > 0) parts.push(`extra=[${extra.join(', ')}]`);
		throw new Error(`Routing manifest mismatch with registered modules: ${parts.join(' ')}`);
	}

	return ordered;
}

function mergeSerifs(base: BuiltinSerifs, overrides?: Readonly<Record<string, unknown>>): BuiltinSerifs {
	if (!overrides) return base;
	const merged: Record<string, unknown> = { ...base };
	for (const [key, val] of Object.entries(overrides)) {
		const existing = merged[key];
		if (
			existing &&
			typeof existing === 'object' &&
			!Array.isArray(existing) &&
			val &&
			typeof val === 'object' &&
			!Array.isArray(val)
		) {
			merged[key] = { ...existing, ...val };
		} else {
			merged[key] = val;
		}
	}
	return merged as BuiltinSerifs;
}
