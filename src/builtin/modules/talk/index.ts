import type { AiModule, HandlerResult, InstalledHooks } from '../../../core/index.js';
import { getSerif } from '../../serifs.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

export interface TalkModuleOptions {
	readonly rng?: (() => number) | undefined;
}

export function createTalkModule(options: TalkModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const rng = options.rng ?? Math.random;

	return {
		name: 'talk',
		install(ctx): InstalledHooks {
			const greet = (msg: BuiltinMessage): boolean => {
				if (!msg.text) return false;

				const incLove = () => {
					msg.friend.incLoveOncePerDay('talk', 'lastGreetedAt');
				};

				const matches = msg.text.match(/[！!]{2,}/g) ?? [''];
				const longest = [...matches].sort((a, b) => (a.length < b.length ? 1 : -1))[0] ?? '';
				const tension = longest.slice(1);

				if (msg.includes(['こんにちは', 'こんにちわ'])) {
					void msg.reply(ctx.serifs.core.hello(msg.friend.name));
					incLove();
					return true;
				}

				if (msg.includes(['こんばんは', 'こんばんわ'])) {
					void msg.reply(ctx.serifs.core.helloNight(msg.friend.name));
					incLove();
					return true;
				}

				if (msg.includes(['おは', 'おっは', 'お早う'])) {
					void msg.reply(ctx.serifs.core.goodMorning(tension, msg.friend.name));
					incLove();
					return true;
				}

				if (msg.includes(['おやすみ', 'お休み'])) {
					void msg.reply(ctx.serifs.core.goodNight(msg.friend.name));
					incLove();
					return true;
				}

				if (msg.includes(['行ってくる', '行ってきます', 'いってくる', 'いってきます'])) {
					void msg.reply(
						msg.friend.love >= 7
							? ctx.serifs.core.itterassyai.love(msg.friend.name)
							: ctx.serifs.core.itterassyai.normal(msg.friend.name),
					);
					incLove();
					return true;
				}

				if (msg.includes(['ただいま'])) {
					void msg.reply(
						msg.friend.love >= 15
							? ctx.serifs.core.okaeri.love2(msg.friend.name)
							: msg.friend.love >= 7
								? getSerif(ctx.serifs.core.okaeri.love(msg.friend.name), rng)
								: ctx.serifs.core.okaeri.normal(msg.friend.name),
					);
					incLove();
					return true;
				}

				return false;
			};

			const erait = (msg: BuiltinMessage): boolean => {
				const match = msg.extractedText.match(/(.+?)た(から|ので)(褒|ほ)めて/);
				if (match?.[1]) {
					const thing = ctx.mfm.neutralize(match[1]);
					void msg.reply(getSerif(ctx.serifs.core.erait.specify(thing, msg.friend.name), rng));
					return true;
				}

				const match2 = msg.extractedText.match(/(.+?)る(から|ので)(褒|ほ)めて/);
				if (match2?.[1]) {
					const thing = ctx.mfm.neutralize(match2[1]);
					void msg.reply(getSerif(ctx.serifs.core.erait.specify(thing, msg.friend.name), rng));
					return true;
				}

				const match3 = msg.extractedText.match(/(.+?)だから(褒|ほ)めて/);
				if (match3?.[1]) {
					const thing = ctx.mfm.neutralize(match3[1]);
					void msg.reply(getSerif(ctx.serifs.core.erait.specify2(thing, msg.friend.name), rng));
					return true;
				}

				if (!msg.includes(['褒めて', 'ほめて'])) return false;

				void msg.reply(getSerif(ctx.serifs.core.erait.general(msg.friend.name), rng));
				return true;
			};

			const omedeto = (msg: BuiltinMessage): boolean => {
				if (!msg.includes(['おめでと'])) return false;
				void msg.reply(ctx.serifs.core.omedeto(msg.friend.name));
				return true;
			};

			const nadenade = (msg: BuiltinMessage): boolean => {
				if (!msg.includes(['なでなで'])) return false;

				if (msg.friend.love >= 0) {
					msg.friend.incLoveOncePerDay('talk', 'lastNadenadeAt');
				}

				void msg.reply(
					getSerif(
						msg.friend.love >= 10
							? ctx.serifs.core.nadenade.love3
							: msg.friend.love >= 5
								? ctx.serifs.core.nadenade.love2
								: msg.friend.love <= -15
									? ctx.serifs.core.nadenade.hate4
									: msg.friend.love <= -10
										? ctx.serifs.core.nadenade.hate3
										: msg.friend.love <= -5
											? ctx.serifs.core.nadenade.hate2
											: msg.friend.love <= -1
												? ctx.serifs.core.nadenade.hate1
												: ctx.serifs.core.nadenade.normal,
						rng,
					),
				);
				return true;
			};

			const kawaii = (msg: BuiltinMessage): boolean => {
				if (!msg.includes(['かわいい', '可愛い'])) return false;

				void msg.reply(
					getSerif(
						msg.friend.love >= 5
							? ctx.serifs.core.kawaii.love
							: msg.friend.love <= -3
								? ctx.serifs.core.kawaii.hate
								: ctx.serifs.core.kawaii.normal,
						rng,
					),
				);
				return true;
			};

			const suki = (msg: BuiltinMessage): boolean => {
				if (!msg.or(['好き', 'すき'])) return false;

				void msg.reply(
					msg.friend.love >= 5
						? msg.friend.name
							? ctx.serifs.core.suki.love(msg.friend.name)
							: ctx.serifs.core.suki.normal
						: msg.friend.love <= -3
							? ctx.serifs.core.suki.hate
							: ctx.serifs.core.suki.normal,
				);
				return true;
			};

			const hug = (msg: BuiltinMessage): boolean => {
				if (!msg.or(['ぎゅ', 'むぎゅ', /^はぐ(し(て|よ|よう)?)?$/])) return false;

				const now = ctx.clock.nowMs();
				const data = msg.friend.getPerModulesData<{ lastHuggedAt?: number }>('talk');
				if (typeof data.lastHuggedAt === 'number' && now - data.lastHuggedAt < 60_000) {
					return true;
				}
				data.lastHuggedAt = now;
				msg.friend.setPerModulesData('talk', data);

				void msg.reply(
					msg.friend.love >= 5
						? ctx.serifs.core.hug.love
						: msg.friend.love <= -3
							? ctx.serifs.core.hug.hate
							: ctx.serifs.core.hug.normal,
				);
				return true;
			};

			const humu = (msg: BuiltinMessage): boolean => {
				if (!msg.includes(['踏んで'])) return false;
				void msg.reply(
					msg.friend.love >= 5
						? ctx.serifs.core.humu.love
						: msg.friend.love <= -3
							? ctx.serifs.core.humu.hate
							: ctx.serifs.core.humu.normal,
				);
				return true;
			};

			const batou = (msg: BuiltinMessage): boolean => {
				if (!msg.includes(['罵倒して', '罵って'])) return false;
				void msg.reply(
					msg.friend.love >= 5
						? ctx.serifs.core.batou.love
						: msg.friend.love <= -5
							? ctx.serifs.core.batou.hate
							: ctx.serifs.core.batou.normal,
				);
				return true;
			};

			const itai = (msg: BuiltinMessage): boolean => {
				if (!msg.or(['痛い', 'いたい']) && !msg.extractedText.endsWith('痛い')) return false;
				void msg.reply(ctx.serifs.core.itai(msg.friend.name));
				return true;
			};

			const ote = (msg: BuiltinMessage): boolean => {
				if (!msg.or(['お手'])) return false;
				void msg.reply(
					msg.friend.love >= 10
						? ctx.serifs.core.ote.love2
						: msg.friend.love >= 5
							? ctx.serifs.core.ote.love1
							: ctx.serifs.core.ote.normal,
				);
				return true;
			};

			const ponkotu = (msg: BuiltinMessage): boolean | HandlerResult => {
				if (!msg.includes(['ぽんこつ'])) return false;
				msg.friend.decLove();
				return { reaction: 'angry' };
			};

			const rmrf = (msg: BuiltinMessage): boolean | HandlerResult => {
				if (!msg.includes(['rm -rf'])) return false;
				msg.friend.decLove();
				return { reaction: 'angry' };
			};

			const shutdown = (msg: BuiltinMessage): boolean | HandlerResult => {
				if (!msg.includes(['shutdown'])) return false;
				void msg.reply(ctx.serifs.core.shutdown);
				return { reaction: 'confused' };
			};

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.text) return false;

					const baseResult: boolean | HandlerResult =
						greet(msg) ||
						erait(msg) ||
						omedeto(msg) ||
						nadenade(msg) ||
						kawaii(msg) ||
						suki(msg) ||
						hug(msg) ||
						humu(msg) ||
						batou(msg) ||
						itai(msg) ||
						ote(msg) ||
						ponkotu(msg) ||
						rmrf(msg) ||
						shutdown(msg);

					if (baseResult !== false) return baseResult;

					const extraReactions = ctx.extensions.talkReactions ?? [];
					for (const handler of extraReactions) {
						const res = await handler(msg, ctx);
						if (res === true || (res != null && typeof res === 'object')) {
							return res;
						}
					}

					return false;
				},
				...(ctx.extensions.talkContextHook
					? {
							contextHook: (key, rawMsg, rawData) =>
								ctx.extensions.talkContextHook!(key, rawMsg as BuiltinMessage, rawData, ctx),
						}
					: {}),
			};
		},
	};
}
