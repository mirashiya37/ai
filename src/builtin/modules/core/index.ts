import type { AiModule, InstalledHooks, Note } from '../../../core/index.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';
import { safeForInterpolate } from '../../runtime/index.js';

const TITLES = ['さん', 'くん', '君', 'ちゃん', '様', '先生'] as const;

interface SetNameContextData {
	readonly name: string;
	readonly userId?: string | undefined;
}

export function createCoreModule(): AiModule<BuiltinModuleContext> {
	return {
		name: 'core',
		install(ctx): InstalledHooks {
			const transferBegin = (msg: BuiltinMessage): boolean => {
				if (!msg.text) return false;
				if (!msg.includes(['引継', '引き継ぎ', '引越', '引っ越し'])) return false;

				if (!msg.isChat) {
					void msg.reply(ctx.serifs.core.transferNeedDm);
					return true;
				}

				const code = msg.friend.generateTransferCode();
				void msg.reply(ctx.serifs.core.transferCode(code));
				return true;
			};

			const transferEnd = (msg: BuiltinMessage): boolean => {
				if (!msg.isChat || !msg.text) return false;
				const trimmed = msg.text.trim();
				if (!trimmed.startsWith('「') || !trimmed.endsWith('」')) return false;

				const code = trimmed.substring(1, trimmed.length - 1);
				if (!code) return false;
				const succ = msg.friend.transferMemory(code);

				if (succ) {
					void msg.reply(ctx.serifs.core.transferDone(msg.friend.name));
				} else {
					void msg.reply(ctx.serifs.core.transferFailed);
				}
				return true;
			};

			const setName = (msg: BuiltinMessage): boolean => {
				// upstream 修正取り込み: メンション除去済み extractedText で判定する
				if (!msg.extractedText) return false;
				if (!msg.extractedText.includes('って呼んで')) return false;
				if (msg.extractedText.startsWith('って呼んで')) return false;

				const match = msg.extractedText.match(/\s*(.+?)って呼んで/);
				const name = match?.[1];
				if (!name) return false;

				if (name.length > 10) {
					void msg.reply(ctx.serifs.core.tooLong);
					return true;
				}

				if (!safeForInterpolate(name)) {
					void msg.reply(ctx.serifs.core.invalidName);
					return true;
				}

				const withSan = TITLES.some((t) => name.endsWith(t));
				if (withSan) {
					msg.friend.updateName(name);
					void msg.reply(ctx.serifs.core.setNameOk(name));
				} else {
					void msg.reply(ctx.serifs.core.san).then((reply) => {
						const targetId = msg.isChat ? msg.userId : (reply as Note | undefined)?.id;
						if (targetId) {
							ctx.subscribeReply('core', msg.userId, msg.isChat, targetId, { name, userId: msg.userId });
						}
					});
				}
				return true;
			};

			const listModules = (msg: BuiltinMessage): boolean => {
				if (!msg.text) return false;
				if (!msg.or(['modules'])) return false;

				const text = `\`\`\`\n${ctx.moduleNames.join('\n')}\n\`\`\``;
				void msg.reply(text, { immediate: true });
				return true;
			};

			const showVersion = (msg: BuiltinMessage): boolean => {
				if (!msg.text) return false;
				if (!msg.or(['v', 'version', 'バージョン'])) return false;

				void msg.reply(`\`\`\`\nv${ctx.version}\n\`\`\``, { immediate: true });
				return true;
			};

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.text) return false;
					return (
						transferBegin(msg) ||
						transferEnd(msg) ||
						setName(msg) ||
						listModules(msg) ||
						showVersion(msg)
					);
				},
				contextHook: async (key, rawMsg, rawData) => {
					const msg = rawMsg as BuiltinMessage;
					const data = rawData as SetNameContextData | undefined;
					if (!msg.text || !data) return undefined;

					const ownerId = data.userId ?? (typeof key === 'string' ? key : undefined);
					if (ownerId && msg.userId !== ownerId) return false;

					const done = () => {
						void msg.reply(ctx.serifs.core.setNameOk(msg.friend.name));
						ctx.unsubscribeReply('core', key);
					};

					if (msg.text.includes('はい')) {
						msg.friend.updateName(`${data.name}さん`);
						done();
					} else if (msg.text.includes('いいえ')) {
						msg.friend.updateName(data.name);
						done();
					} else {
						const reply = await msg.reply(ctx.serifs.core.yesOrNo);
						const targetId = msg.isChat ? msg.userId : (reply as Note | undefined)?.id;
						if (targetId) {
							ctx.unsubscribeReply('core', key);
							ctx.subscribeReply('core', msg.userId, msg.isChat, targetId, data);
						}
					}
					return undefined;
				},
			};
		},
	};
}
