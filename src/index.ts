import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	createMfmService,
	createRenderService,
	createRepositories,
	CustomEmojiCatalogService,
	EventRouter,
	LlmService,
	MisskeyClient,
	MisskeyStream,
	openDatabase,
	Scheduler,
	SudachiMorphService,
	SystemJstClock,
	type RawMisskeyEmoji,
	type User,
} from './core/index.js';
import { AiRuntime, createBuiltinModules, type ExtensionPoints } from './builtin/index.js';
import { createExtensions, type ExtensionsConfig } from './extensions/index.js';
import { V2_BASE_ROUTING_MANIFEST, V2_ROUTING_MANIFEST, type RoutingManifest } from './routing.js';
import { loadV2Config, type V2Config } from './config.js';
import { autoMigrateOnBoot } from './migrate.js';
import pkg from '../package.json' with { type: 'json' };

// 構成ルートで src/config.ts のスキーマ型と ExtensionsConfig の代入互換をコンパイル時検証する
type AssertTrue<T extends true> = T;
type _AssertExtensionsConfigCompat = AssertTrue<V2Config extends ExtensionsConfig ? true : false>;
void (undefined as unknown as _AssertExtensionsConfigCompat);

export interface BootV2Options {
	/** true の場合は独自拡張を読み込まず v2-base(25モジュール)として起動する */
	readonly baseOnly?: boolean | undefined;
	readonly extensions?: ExtensionPoints | undefined;
	readonly manifest?: RoutingManifest | undefined;
}

function logLine(msg: string): void {
	const ts = new Date().toISOString();
	console.log(`[${ts}] [AiOS-v2] ${msg}`);
}

/**
 * AiOS v2-base 起動エントリ。
 * 設定読み込み -> SQLite オープン -> /i 取得 -> DI 組立 -> AiRuntime 起動。
 */
export async function bootV2(options: BootV2Options = {}): Promise<AiRuntime> {
	const config = loadV2Config({ logger: logLine });
	const dbPath = path.resolve(config.memoryDir, 'ai.db');
	logLine(`Opening SQLite database at ${dbPath}...`);

	const db = openDatabase({ filePath: dbPath });
	let runtime: AiRuntime | null = null;
	try {
		autoMigrateOnBoot(db, { dataDir: config.memoryDir, logger: logLine });

		const repos = createRepositories(db);
		const clock = new SystemJstClock();
		const client = new MisskeyClient({ apiUrl: config.apiUrl, token: config.i });

		logLine('Fetching bot account info (/api/i)...');
		const account = await client.apiWithRetry<User>('i', {});
		logLine(`Signed in as @${account.username} (id=${account.id})`);

		const stream = new MisskeyStream({
			wsUrl: config.wsUrl,
			token: config.i,
			logger: logLine,
		});

		const router = new EventRouter({
			contexts: repos.contexts,
			selfUserId: account.id,
			clock,
			onReact: async (noteId, reaction) => {
				await client.api('notes/reactions/create', { noteId, reaction });
			},
			logger: logLine,
		});

		const scheduler = new Scheduler({
			clock,
			kv: repos.kv,
			timers: repos.timers,
			logger: logLine,
		});

		const morph = new SudachiMorphService({ command: config.sudachi, logger: logLine });
		const render = createRenderService({ fontPath: './font.ttf' });
		const llm = new LlmService();
		const emojiCatalog = new CustomEmojiCatalogService({
			fetchEmojis: async () => {
				const res = await client.api<{ emojis?: RawMisskeyEmoji[] }>('emojis', {});
				if (!Array.isArray(res?.emojis)) {
					throw new Error('Unexpected emojis API response');
				}
				return res.emojis;
			},
			clock,
			logger: logLine,
		});
		const mfm = createMfmService();

		const baseOnly = options.baseOnly ?? config.v2BaseOnly;
		const bundle = baseOnly
			? null
			: createExtensions(config, { serverName: config.serverName });

		runtime = new AiRuntime({
			account,
			version: baseOnly ? `${pkg._v}-v2-base` : pkg._v,
			config,
			client,
			stream,
			db,
			repos,
			router,
			scheduler,
			clock,
			mfm,
			morph,
			render,
			llm,
			emojiCatalog,
			extensions: options.extensions ?? bundle?.points,
			logger: logLine,
			// docker stop 既定猶予(10秒)内に onStop・stream.close()・db.close() まで完了させるためドレイン上限を 7 秒に設定
			drainTimeoutMs: 7_000,
		});

		const modules = bundle ? [...createBuiltinModules(), ...bundle.modules] : createBuiltinModules();
		runtime.registerModules(modules);
		runtime.start(options.manifest ?? (baseOnly ? V2_BASE_ROUTING_MANIFEST : V2_ROUTING_MANIFEST));
		return runtime;
	} catch (err) {
		if (runtime) {
			await runtime.stop().catch(() => {});
		} else {
			try {
				db.close();
			} catch {
				// ignore close error on boot failure
			}
		}
		throw err;
	}
}

function isDirectEntry(): boolean {
	if (typeof process.argv[1] !== 'string') return false;
	try {
		const raw = path.resolve(process.argv[1]);
		let target = raw;
		if (fs.existsSync(raw) && fs.statSync(raw).isDirectory()) {
			target = path.join(raw, 'index.js');
		} else if (!fs.existsSync(raw) && fs.existsSync(`${raw}.js`)) {
			target = `${raw}.js`;
		}
		return import.meta.url === pathToFileURL(fs.realpathSync(target)).href;
	} catch {
		return false;
	}
}

if (isDirectEntry()) {
	// Bot 長期稼働中に一時的な未捕捉拒否でプロセス全体が落ちるのを防ぐための最終安全網
	process.on('unhandledRejection', (reason) => {
		const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
		logLine(`Unhandled rejection caught: ${detail}`);
	});

	void bootV2()
		.then((runtime) => {
			const shutdown = (signal: string) => {
				logLine(`Received ${signal}, shutting down gracefully...`);
				const forceExitTimer = setTimeout(() => {
					logLine('Graceful shutdown exceeded safety timeout; forcing exit.');
					process.exit(1);
				}, 9_500);
				forceExitTimer.unref();

				void runtime
					.stop()
					.then(() => {
						clearTimeout(forceExitTimer);
						process.exit(0);
					})
					.catch((err) => {
						clearTimeout(forceExitTimer);
						logLine(`Shutdown error: ${String(err)}`);
						process.exit(1);
					});
			};

			process.once('SIGTERM', () => shutdown('SIGTERM'));
			process.once('SIGINT', () => shutdown('SIGINT'));
		})
		.catch((err) => {
			const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
			logLine(`Fatal boot error: ${detail}`);
			process.exit(1);
		});
}
