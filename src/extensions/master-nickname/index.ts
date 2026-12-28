import { randomUUID } from 'node:crypto';
import type { AiModule, InstalledHooks, User } from '../../core/index.js';
import {
	isMaster,
	notifyMaster,
	replyWithMention,
	type BuiltinMessage,
	type BuiltinModuleContext,
} from '../../builtin/runtime/index.js';
import type { ExtensionsConfig } from '../config.js';
import { extSerifs } from '../serifs-ext.js';
import {
	masterLabel,
	masterNames,
	resolveMasterNicknameSettings,
	type MasterNicknameOverrides,
	type MasterNicknameSettings,
} from '../talk-ext/master-nickname-talk.js';
import { NO_WORDS, startsWithWord, YES_WORDS } from '../talk-ext/nickname.js';
import { nicknameHelp, parseNicknameCommand, type NicknameCommand, type RenameMode } from './commands.js';
import { checkMiAuth, MIAUTH_POLL_INTERVAL, MIAUTH_TIMEOUT, miauthUrl } from './miauth.js';
import { apiErrorCode, checkToken, type ApiCall, type TokenCheckResult } from './token-check.js';

interface PendingRename {
	item: string;
	from: string;
	at: number;
}

interface RenameData {
	on?: boolean | undefined;
	mode?: RenameMode | undefined;
	token?: string | undefined;
	userId?: string | undefined;
	originalName?: string | null | undefined;
	hasOriginal?: boolean | undefined;
	pending?: PendingRename | null | undefined;
	lastProblem?: string | undefined;
}

interface StoredModuleData {
	overrides?: MasterNicknameOverrides | undefined;
	rename?: RenameData | undefined;
}

type TokenState =
	| { readonly state: 'none' }
	| { readonly state: 'checking' }
	| { readonly state: 'ok'; readonly unprobeable: readonly string[] }
	| { readonly state: 'ng'; readonly problems: readonly string[] };

const DEFAULT_APPROVAL_MINUTES = 60;
const TOKEN_ERROR_CODES = ['PERMISSION_DENIED', 'AUTHENTICATION_FAILED', 'CREDENTIAL_REQUIRED'];
const MODULE_DATA_KEY = 'masterNickname';

export interface MasterNicknameController {
	settings(): MasterNicknameSettings | null;
	renameActive(): boolean;
	renameBusy(): boolean;
	awaitingApproval(): boolean;
	requestRename(
		msg: BuiltinMessage,
		item: string,
		from: string,
		label: string,
		mention?: ((text: string) => Promise<unknown>) | undefined,
	): Promise<'asked' | 'renamed' | 'busy'>;
}

export interface MasterNicknameModuleOptions {
	readonly masterApi?: ApiCall | undefined;
	readonly fetchApiSpec?: (() => Promise<unknown>) | undefined;
	readonly publicApi?: ((endpoint: string) => Promise<unknown>) | undefined;
	readonly miauthTimeoutMs?: number | undefined;
	readonly miauthPollIntervalMs?: number | undefined;
}

const HTTP_TIMEOUT_MS = 15_000;

async function postJsonOrThrow(url: string, body: Record<string, unknown>): Promise<unknown> {
	const res = await fetch(url, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
	});
	const text = await res.text();
	if (!res.ok) {
		const err = new Error(`HTTP ${res.status}`) as Error & {
			response: { statusCode: number; body: string };
		};
		err.response = { statusCode: res.status, body: text };
		throw err;
	}
	return text.length > 0 ? JSON.parse(text) : null;
}

async function getJsonOrThrow(url: string): Promise<unknown> {
	const res = await fetch(url, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
	const text = await res.text();
	if (!res.ok) {
		const err = new Error(`HTTP ${res.status}`) as Error & {
			response: { statusCode: number; body: string };
		};
		err.response = { statusCode: res.status, body: text };
		throw err;
	}
	return text.length > 0 ? JSON.parse(text) : null;
}

export interface MasterNicknameExtensionResult {
	readonly module: AiModule<BuiltinModuleContext>;
	readonly controller: MasterNicknameController;
}

export function createMasterNicknameExtension(
	extConfig: Pick<
		ExtensionsConfig,
		| 'masterNicknameNames'
		| 'masterNicknameNotify'
		| 'masterNicknameMentionVisibility'
		| 'masterNicknameUpdateName'
		| 'masterNicknamePerUserDaily'
		| 'masterNicknameIntervalMinutes'
		| 'masterRenameEnabled'
		| 'masterRenameMode'
		| 'masterRenameApprovalMinutes'
	>,
	options: MasterNicknameModuleOptions = {},
): MasterNicknameExtensionResult {
	const miauthTimeoutMs = options.miauthTimeoutMs ?? MIAUTH_TIMEOUT;
	const miauthPollIntervalMs = options.miauthPollIntervalMs ?? MIAUTH_POLL_INTERVAL;

	let activeCtx: BuiltinModuleContext | null = null;
	let tokenState: TokenState = { state: 'none' };
	let miauthTimer: ReturnType<typeof setInterval> | null = null;

	const getStored = (): StoredModuleData => {
		if (!activeCtx) return {};
		const doc = activeCtx.repos.kv.get<{ module?: string; data?: StoredModuleData }>('moduleData', MODULE_DATA_KEY);
		return doc?.data ?? {};
	};

	const setStored = (next: StoredModuleData): void => {
		if (!activeCtx) return;
		activeCtx.repos.kv.set(
			'moduleData',
			MODULE_DATA_KEY,
			{ module: MODULE_DATA_KEY, data: next },
			activeCtx.clock.nowMs(),
		);
	};

	const getRename = (): RenameData => getStored().rename ?? {};

	const updateRename = (patch: Partial<RenameData>): void => {
		const cur = getStored();
		setStored({ ...cur, rename: { ...(cur.rename ?? {}), ...patch } });
	};

	const updateOverrides = (patch: MasterNicknameOverrides | null): void => {
		const cur = getStored();
		setStored({ ...cur, overrides: patch == null ? {} : { ...(cur.overrides ?? {}), ...patch } });
	};

	const label = (): string => masterLabel({ names: masterNames(extConfig) });

	const approvalMinutes = (): number => {
		const n = extConfig.masterRenameApprovalMinutes;
		return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : DEFAULT_APPROVAL_MINUTES;
	};

	const isPendingAlive = (pending: PendingRename): boolean => {
		const now = activeCtx?.clock.nowMs() ?? Date.now();
		return now - pending.at <= approvalMinutes() * 60 * 1000;
	};

	const renameMode = (): RenameMode =>
		getRename().mode ?? (extConfig.masterRenameMode === 'immediate' ? 'immediate' : 'approval');

	const renameActive = (): boolean =>
		extConfig.masterRenameEnabled === true && getRename().on === true && tokenState.state === 'ok';

	const settings = (): MasterNicknameSettings | null => {
		if (!activeCtx) return null;
		return resolveMasterNicknameSettings(
			{
				master: activeCtx.config.master,
				...extConfig,
			},
			getStored().overrides ?? {},
			renameActive(),
		);
	};

	const renameBusy = (): boolean => {
		const pending = getRename().pending;
		return renameActive() && renameMode() === 'approval' && pending != null && isPendingAlive(pending);
	};

	const awaitingApproval = (): boolean => {
		const pending = getRename().pending;
		return pending != null && isPendingAlive(pending);
	};

	const callMasterApi: ApiCall = async (endpoint, params) => {
		if (options.masterApi) return await options.masterApi(endpoint, params);
		if (!activeCtx) throw new Error('master-nickname module not installed');
		activeCtx.log('master-nickname', `API (master): ${endpoint}`);
		return await postJsonOrThrow(`${activeCtx.config.apiUrl}/${endpoint}`, {
			...params,
			i: getRename().token,
		});
	};

	const fetchApiSpec = async (): Promise<unknown> => {
		if (options.fetchApiSpec) return await options.fetchApiSpec();
		if (!activeCtx) throw new Error('master-nickname module not installed');
		return await getJsonOrThrow(`${activeCtx.config.host.replace(/\/$/, '')}/api.json`);
	};

	const callPublicApi = async (endpoint: string): Promise<unknown> => {
		if (options.publicApi) return await options.publicApi(endpoint);
		if (!activeCtx) throw new Error('master-nickname module not installed');
		return await postJsonOrThrow(`${activeCtx.config.apiUrl}/${endpoint}`, {});
	};

	const masterUserId = async (): Promise<string> => {
		const cached = getRename().userId;
		if (cached != null) return cached;
		if (!activeCtx) throw new Error('master-nickname module not installed');
		const master = await activeCtx.client.api<User>('users/show', { username: activeCtx.config.master });
		return master.id;
	};

	const tellMaster = async (text: string): Promise<void> => {
		if (!activeCtx) return;
		let errored = false;
		const sent = await notifyMaster(activeCtx, activeCtx.config.master, text, {
			userId: getRename().userId,
			onError: (err) => {
				errored = true;
				activeCtx?.log('master-nickname', `Failed to tell the master: ${String(err)}`);
			},
		});
		if (!sent && !errored) {
			activeCtx.log('master-nickname', 'Failed to tell the master: master is not configured');
		}
	};

	const stopRename = (problems: readonly string[]): void => {
		tokenState = { state: 'ng', problems };
		const problem = problems.join(' / ');
		activeCtx?.log('master-nickname', `Renaming the master is stopped: ${problem}`);
		if (getRename().lastProblem !== problem) {
			updateRename({ lastProblem: problem });
			void tellMaster(extSerifs.core.adanaMasterRenameStopped(problem));
		}
	};

	const onApiError = (err: unknown): void => {
		const code = apiErrorCode(err);
		if (code != null && TOKEN_ERROR_CODES.includes(code)) {
			stopRename([`トークンが使えません(${code})`]);
		}
	};

	const verifyToken = async (): Promise<TokenCheckResult> => {
		tokenState = { state: 'checking' };
		const masterUsername = activeCtx?.config.master ?? '';
		const result = await checkToken(callMasterApi, fetchApiSpec, masterUsername, label());
		if (result.ok) {
			tokenState = { state: 'ok', unprobeable: result.unprobeable };
			updateRename({ userId: result.user.id, lastProblem: undefined });
			if (result.unprobeable.length > 0) {
				activeCtx?.log('master-nickname', `Permissions not probed (no safe way): ${result.unprobeable.join(', ')}`);
			}
			activeCtx?.log('master-nickname', 'The token for renaming the master is OK');
		} else {
			stopRename(result.problems);
		}
		return result;
	};

	const applyRename = async (item: string): Promise<void> => {
		try {
			if (getRename().hasOriginal !== true) {
				const me = (await callMasterApi('i', {})) as { name?: string | null };
				updateRename({ originalName: me?.name ?? null, hasOriginal: true });
			}
			await callMasterApi('i/update', { name: item });
		} catch (err) {
			onApiError(err);
			throw err;
		}

		if (settings()?.updateName && activeCtx) {
			try {
				const master = await activeCtx.client.api<User>('users/show', { userId: await masterUserId() });
				const friend = activeCtx.lookupFriend(master.id) ?? activeCtx.getOrCreateFriend(master);
				friend.updateName(item);
			} catch (err) {
				activeCtx.log('master-nickname', `Failed to rename the master (callname): ${String(err)}`);
			}
		}
	};

	const requestRename: MasterNicknameController['requestRename'] = async (msg, item, from, lbl, mention) => {
		if (!activeCtx) throw new Error('master-nickname module not installed');

		if (renameMode() === 'approval') {
			const pending = getRename().pending;
			if (pending != null && isPendingAlive(pending)) return 'busy';

			const reserved: PendingRename = { item, from, at: activeCtx.clock.nowMs() };
			updateRename({ pending: reserved });
			try {
				await activeCtx.sendChat(await masterUserId(), {
					text: extSerifs.core.adanaMasterRenameAsk(from, item, lbl, approvalMinutes()),
				});
			} catch (err) {
				if (getRename().pending?.at === reserved.at) updateRename({ pending: null });
				throw err;
			}
			await replyWithMention(msg, extSerifs.core.adanaMasterRenameAskedToSender(item, lbl)).catch((err) =>
				activeCtx?.log('master-nickname', `Failed to reply to the requester: ${String(err)}`),
			);
			return 'asked';
		}

		await applyRename(item);
		const callname = settings()?.updateName === true;
		const text = extSerifs.core.adanaMasterRenamedNow(item, lbl, callname);
		let mentioned = false;
		if (mention) {
			try {
				await mention(text);
				mentioned = true;
			} catch (err) {
				activeCtx.log('master-nickname', `Failed to mention the master: ${String(err)}`);
			}
		}
		if (!mentioned) {
			await tellMaster(extSerifs.core.adanaMasterRenamedNow(item, lbl, callname, from));
		}
		if (!mentioned || msg.isChat) {
			await replyWithMention(msg, text).catch((err) =>
				activeCtx?.log('master-nickname', `Failed to reply to the requester: ${String(err)}`),
			);
		}
		return 'renamed';
	};

	const controller: MasterNicknameController = {
		settings,
		renameActive,
		renameBusy,
		awaitingApproval,
		requestRename,
	};

	const module: AiModule<BuiltinModuleContext> = {
		name: 'master-nickname',
		install(ctx): InstalledHooks {
			activeCtx = ctx;
			tokenState = { state: 'none' };

			if (extConfig.masterRenameEnabled === true && getRename().token != null) {
				void verifyToken().catch((err) => ctx.log('master-nickname', `Failed to verify the token: ${String(err)}`));
			}

			const receiveToken = async (msg: BuiltinMessage, token: string): Promise<void> => {
				const replaced = getRename().token != null && getRename().token !== token;
				updateRename({ token, userId: undefined, lastProblem: undefined });
				const result = await verifyToken();
				if (result.ok) {
					await msg.reply(
						'許可を受け取りました。/nickname rename on で、表示名の変更をオンにできます' +
							(replaced
								? '\n前の許可は、もう使いません。Misskey の設定の「連携」(アクセストークン)から、取り消してください'
								: ''),
						{ immediate: true },
					);
				} else {
					updateRename({ token: undefined, on: false });
					tokenState = { state: 'none' };
					await msg.reply(
						`この許可は使えません: ${result.problems.join(' / ')}\nMisskey の設定の「連携」(アクセストークン)から、取り消してください`,
						{ immediate: true },
					);
				}
			};

			const startMiAuth = (msg: BuiltinMessage): void => {
				if (miauthTimer != null) clearInterval(miauthTimer);

				const session = randomUUID();
				const startedAt = ctx.clock.nowMs();
				void msg.reply(
					`この URL を開いて、許可してください(${Math.round(miauthTimeoutMs / 60000)}分以内)。求める権限は、アカウントの情報を見る・変える(read:account・write:account)だけです\n${miauthUrl(ctx.config.host, session)}`,
					{ immediate: true },
				);

				let checkingMiAuth = false;
				const timer = setInterval(() => {
					if (checkingMiAuth) return;
					checkingMiAuth = true;
					void (async () => {
						try {
							if (ctx.clock.nowMs() - startedAt > miauthTimeoutMs) {
								clearInterval(timer);
								if (miauthTimer === timer) miauthTimer = null;
								await msg.reply('許可を待つのをやめました。もう一度、/nickname rename setup からやり直してください', {
									immediate: true,
								});
								return;
							}
							const result = await checkMiAuth(callPublicApi, session);
							if (result == null) return;
							clearInterval(timer);
							if (miauthTimer === timer) miauthTimer = null;
							await receiveToken(msg, result.token);
						} catch (err) {
							ctx.log('master-nickname', `Failed to check MiAuth: ${String(err)}`);
						} finally {
							checkingMiAuth = false;
						}
					})();
				}, miauthPollIntervalMs);
				miauthTimer = timer;
			};

			const statusText = (): string => {
				const s = settings();
				const overrides = getStored().overrides ?? {};
				const rename = getRename();
				const lines: string[] = [];

				if (s == null) {
					lines.push(
						`${label()}のあだ名: 使わない${overrides.enabled === false ? '(/nickname off)' : '(呼び名にも、表示名にもしない設定)'}`,
					);
				} else {
					lines.push(`${label()}のあだ名: 使う`);
					lines.push(
						`伝え方: ${s.notify}${s.notify === 'mention' ? `(公開範囲の上限: ${s.mentionVisibility})` : ''}`,
					);
					lines.push(`私が呼ぶ呼び名にする: ${s.updateName ? 'する' : 'しない'}`);
					lines.push(`同じ人が1日に頼める回数: ${s.perUserDaily === 0 ? '制限しない' : `${s.perUserDaily}回`}`);
					lines.push(`${label()}に伝える間隔: ${s.interval === 0 ? '制限しない' : `${s.interval / 60000}分`}`);
				}

				if (extConfig.masterRenameEnabled !== true) {
					lines.push('表示名の変更: 使えない(config.json の masterRenameEnabled が true でない)');
				} else {
					lines.push(
						`表示名の変更: ${rename.on === true ? 'オン' : 'オフ'}(${renameMode() === 'approval' ? `承認してから変える。${approvalMinutes()}分以内` : 'すぐ変える'})`,
					);
					const st = tokenState;
					lines.push(
						`許可(トークン): ${
							st.state === 'ok'
								? '使える'
								: st.state === 'checking'
									? '確かめているところ'
									: st.state === 'ng'
										? `使えない(${st.problems.join(' / ')})`
										: rename.token != null
											? 'まだ確かめていない'
											: '無い(/nickname rename setup)'
						}`,
					);
					const pending = rename.pending;
					if (pending != null) {
						const left = Math.ceil((pending.at + approvalMinutes() * 60000 - ctx.clock.nowMs()) / 60000);
						lines.push(
							left > 0
								? `承認を待っている表示名: 「${pending.item}」(あと${left}分)`
								: `承認を待っている表示名: 「${pending.item}」(期限切れ)`,
						);
					}
					if (rename.hasOriginal === true) {
						lines.push(`変える前の表示名: ${rename.originalName ?? '(無し)'}(/nickname rename revert で戻す)`);
					}
				}

				const changed = Object.entries(overrides)
					.filter(([, value]) => value !== undefined)
					.map(([key]) => key);
				lines.push(`コマンドで変えた設定: ${changed.length > 0 ? changed.join(', ') : 'なし'}`);
				return lines.join('\n');
			};

			const runRenameCommand = async (
				msg: BuiltinMessage,
				action: 'on' | 'off' | 'setup' | 'revert' | 'forget' | 'check',
			): Promise<void> => {
				const reply = (text: string) => msg.reply(text, { immediate: true });

				if (action === 'off') {
					updateRename({ on: false, pending: null });
					await reply('表示名の変更をオフにしました');
					return;
				}
				if (extConfig.masterRenameEnabled !== true) {
					await reply('表示名の変更は、config.json の masterRenameEnabled が true のときだけ使えます');
					return;
				}

				switch (action) {
					case 'setup':
						startMiAuth(msg);
						return;
					case 'forget':
						updateRename({ token: undefined, userId: undefined, on: false, pending: null, lastProblem: undefined });
						tokenState = { state: 'none' };
						await reply(
							'許可(トークン)を消して、表示名の変更をオフにしました。Misskey の設定の「連携」(アクセストークン)からも、取り消してください',
						);
						return;
					case 'check': {
						if (getRename().token == null) {
							await reply('許可(トークン)がありません。/nickname rename setup で、許可の URL を出してください');
							return;
						}
						const result = await verifyToken();
						await reply(
							result.ok ? '許可(トークン)は使えます' : `許可(トークン)は使えません: ${result.problems.join(' / ')}`,
						);
						return;
					}
					case 'on':
						if (tokenState.state !== 'ok') {
							await reply(
								tokenState.state === 'ng'
									? `許可(トークン)が使えないので、オンにできません: ${tokenState.problems.join(' / ')}`
									: '許可(トークン)がまだありません。/nickname rename setup で、許可の URL を出してください',
							);
							return;
						}
						updateRename({ on: true });
						await reply(
							renameMode() === 'approval'
								? `表示名の変更をオンにしました(承認してから変えます。${approvalMinutes()}分以内)`
								: '表示名の変更をオンにしました(頼まれたらすぐ変えます)',
						);
						return;
					case 'revert': {
						const rename = getRename();
						if (rename.hasOriginal !== true) {
							await reply('まだ表示名を変えていません');
							return;
						}
						if (tokenState.state !== 'ok') {
							await reply('許可(トークン)が使えないので、戻せません(/nickname status で確かめてください)');
							return;
						}
						try {
							await callMasterApi('i/update', { name: rename.originalName ?? null });
							updateRename({ hasOriginal: false, originalName: undefined });
							await reply(
								rename.originalName != null
									? `表示名を「${rename.originalName}」に戻しました`
									: '表示名を、無い状態(ユーザー名)に戻しました',
							);
						} catch (err) {
							onApiError(err);
							ctx.log('master-nickname', `Failed to revert the master's name: ${String(err)}`);
							await reply('表示名を戻せませんでした...');
						}
						return;
					}
				}
			};

			const runCommand = async (msg: BuiltinMessage, command: NicknameCommand): Promise<void> => {
				const reply = (text: string) => msg.reply(text, { immediate: true });
				if (!msg.isChat) {
					await reply('/nickname のコマンドは、チャットで送ってください');
					return;
				}
				switch (command.type) {
					case 'help':
						await reply(nicknameHelp(label()));
						return;
					case 'error':
						await reply(command.message);
						return;
					case 'status':
						await reply(statusText());
						return;
					case 'enabled':
						updateOverrides({ enabled: command.value });
						await reply(`${label()}のあだ名を${command.value ? '使うように' : '使わないように'}しました`);
						return;
					case 'notify':
						updateOverrides({ notify: command.value });
						await reply(`伝え方を ${command.value} にしました`);
						return;
					case 'callname':
						updateOverrides({ updateName: command.value });
						await reply(`考えたあだ名を、私が呼ぶ呼び名に${command.value ? 'するように' : 'しないように'}しました`);
						return;
					case 'visibility':
						updateOverrides({ mentionVisibility: command.value });
						await reply(`メンションの公開範囲の上限を ${command.value} にしました`);
						return;
					case 'daily':
						updateOverrides({ perUserDaily: command.value });
						await reply(
							command.value === 0
								? '同じ人が1日に頼める回数を、制限しないようにしました'
								: `同じ人が1日に頼める回数を ${command.value} 回にしました`,
						);
						return;
					case 'interval':
						updateOverrides({ intervalMinutes: command.value });
						await reply(
							command.value === 0
								? `${label()}に伝える間隔を、制限しないようにしました`
								: `${label()}に伝える間隔を ${command.value} 分にしました`,
						);
						return;
					case 'reset':
						updateOverrides(null);
						await reply('コマンドで変えた設定を消して、config.json の値に戻しました');
						return;
					case 'renameMode':
						updateRename({ mode: command.value });
						await reply(
							command.value === 'approval'
								? `表示名は、承認してから変えるようにしました(${approvalMinutes()}分以内)`
								: '表示名は、頼まれたらすぐ変えるようにしました',
						);
						return;
					case 'rename':
						await runRenameCommand(msg, command.action);
						return;
				}
			};

			const answerRename = async (msg: BuiltinMessage): Promise<boolean> => {
				const pending = getRename().pending;
				if (pending == null || msg.text == null) return false;

				const no = startsWithWord(msg.text, NO_WORDS);
				if (!no && !startsWithWord(msg.text, YES_WORDS)) return false;

				updateRename({ pending: null });
				if (!isPendingAlive(pending)) {
					await msg.reply(extSerifs.core.adanaMasterRenameExpired(approvalMinutes()), { immediate: true });
				} else if (no) {
					await msg.reply(extSerifs.core.adanaMasterRenameDeclined, { immediate: true });
				} else if (!renameActive()) {
					await msg.reply('表示名の変更が止まっているので、変えませんでした(/nickname status で確かめてください)', {
						immediate: true,
					});
				} else {
					try {
						await applyRename(pending.item);
						await msg.reply(extSerifs.core.adanaMasterRenameApproved(pending.item), { immediate: true });
					} catch (err) {
						ctx.log('master-nickname', `Failed to rename the master: ${String(err)}`);
						await msg.reply(extSerifs.core.adanaMasterRenameFailed, { immediate: true });
					}
				}
				return true;
			};

			ctx.onStop(() => {
				if (miauthTimer != null) {
					clearInterval(miauthTimer);
					miauthTimer = null;
				}
			});

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.text || !isMaster(msg.user, ctx.config.master)) return false;

					const command = parseNicknameCommand(msg.extractedText);
					if (command != null) {
						await runCommand(msg, command);
						return true;
					}
					if (msg.isChat && (await answerRename(msg))) return true;
					return false;
				},
			};
		},
	};

	return { module, controller };
}

export * from './commands.js';
export * from './token-check.js';
export * from './miauth.js';
