import seedrandom from 'seedrandom';
import type { AiModule, InstalledHooks } from '../../../core/index.js';
import { genItem } from '../../vocabulary.js';
import type { BuiltinMessage, BuiltinModuleContext } from '../../runtime/index.js';

export const BLESSING = [
	'藍吉',
	'ヨタ吉',
	'ゼタ吉',
	'エクサ吉',
	'ペタ吉',
	'テラ吉',
	'ギガ吉',
	'メガ吉',
	'キロ吉',
	'ヘクト吉',
	'デカ吉',
	'デシ吉',
	'センチ吉',
	'ミリ吉',
	'マイクロ吉',
	'ナノ吉',
	'ピコ吉',
	'フェムト吉',
	'アト吉',
	'ゼプト吉',
	'ヨクト吉',
	'超吉',
	'大大吉',
	'大吉',
	'吉',
	'中吉',
	'小吉',
	'凶',
	'大凶',
] as const;

export function createFortuneModule(): AiModule<BuiltinModuleContext> {
	return {
		name: 'fortune',
		install(ctx): InstalledHooks {
			const itemProvider = ctx.extensions.itemProvider ?? ((rng: () => number) => genItem(rng));

			return {
				mentionHook: async (rawMsg) => {
					const msg = rawMsg as BuiltinMessage;
					if (!msg.includes(['占', 'うらな', '運勢', 'おみくじ'])) {
						return false;
					}

					// 不変条件: JST の 0始まり月を使った seed + seedrandom(ARC4) + blessing -> itemProvider の乱数消費順を厳守
					const parts = ctx.clock.jstParts();
					const seed = `${parts.year}/${parts.month0}/${parts.day}@${msg.userId}`;
					const rng = seedrandom(seed);
					const omikuji = BLESSING[Math.floor(rng() * BLESSING.length)] ?? '吉';
					const item = itemProvider(rng, {
						cutoffMs: ctx.clock.startOfJstDayMs(),
						source: 'fortune',
					});

					void msg.reply(`**${omikuji}🎉**\nラッキーアイテム: ${item}`, {
						cw: ctx.serifs.fortune.cw(msg.friend.name),
					});
					return true;
				},
			};
		},
	};
}
