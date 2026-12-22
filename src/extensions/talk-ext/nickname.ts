import { neutralizeMfm } from '../../core/index.js';
import {
	hankakuToZenkaku,
	hiraganaToKatakana,
	katakanaToHiragana,
	safeForInterpolate,
} from '../../builtin/runtime/index.js';

/** あだ名として提案・設定できる最大の長さ(修飾語+名詞の組み合わせが収まりやすいよう15文字) */
export const NICKNAME_MAX_LENGTH = 15;

/** 呼び名にできるあだ名が出るまで考え直す最大の回数 */
const MAX_TRIES = 10;

export const REROLL_WORDS = ['別の', 'ほかの', '他の', 'もう一回', 'もう一度', '引き直', 'やり直', '違うの', 'ちがうの'] as const;
export const ADANA_WORDS = ['あだな', 'あだ名', '渾名', 'あだにゃ'] as const;
export const ADANA_REFUSE_WORDS = [
	'呼ばないで', '呼ばなくて', '呼ぶのをやめ', '呼ぶのはやめ', 'つけないで', '付けないで',
	'やめて', 'やめろ', 'やめてくれ', 'いらない', 'いらん', '要らない', '不要', 'しないで', '使わないで', '禁止',
] as const;
export const YES_WORDS = ['はい', 'いいよ', 'いいね', 'いいですね', 'うん', 'それで', 'お願い', 'おねがい', '気に入', 'ok', 'オーケー'] as const;
export const NO_WORDS = ['いいえ', 'ううん', 'いや', 'やだ', '嫌', 'だめ', 'やめ'] as const;

/** チャットでの提案への返事を待つ時間(ミリ秒) */
export const CHAT_REPLY_TTL = 10 * 60 * 1000;

export function isChatReplyExpired(at: number | undefined, now: number): boolean {
	return at != null && now - at > CHAT_REPLY_TTL;
}

const REPLY_WORDS: readonly string[] = [...YES_WORDS, ...NO_WORDS, ...REROLL_WORDS];

export function startsWithReplyWord(text: string): boolean {
	return startsWithWord(text, REPLY_WORDS);
}

export function startsWithWord(text: string, words: readonly string[]): boolean {
	const normalized = katakanaToHiragana(hankakuToZenkaku(text))
		.toLowerCase()
		.replace(/^[\s、。，．,.!！?？…～~「『(（]+/, '');
	return words.some((word) => normalized.startsWith(katakanaToHiragana(word).toLowerCase()));
}

function kanaInsensitive(word: string): string {
	return [...word]
		.map((c) => {
			const hira = katakanaToHiragana(c);
			const kata = hiraganaToKatakana(c);
			return hira === kata ? c : `[${hira}${kata}]`;
		})
		.join('');
}

const MAX_TARGET_LENGTH = 20;
const HONORIFIC_WORDS = 'ちゃん|ちゃま|さん|さま|様|くん|君|氏|殿|先輩|せんぱい|先生|せんせい';
const HONORIFIC = new RegExp(`(${HONORIFIC_WORDS})$`);
const LEADING_WORDS = [
	'ねえねえ', 'ねーねー', 'ねえ', 'ねぇ', 'ねー', 'ところで', 'ちょっと',
	'じゃあ', 'じゃー', 'えっと', 'えーと', 'おい', 'そういえば', 'ちなみに', 'それと', 'それから',
];
const FIRST_PERSON_POSSESSIVE = /^(?:私|わたし|ワタシ|僕|ぼく|ボク|俺|おれ|オレ|あたし|アタシ|うち|自分|わし|ワイ)の/;

function stripLeading(name: string): string {
	const stripped = (rest: string) => rest.replace(HONORIFIC, '').length > 0;
	let current = name;
	for (let changed = true; changed; ) {
		changed = false;
		for (const word of LEADING_WORDS) {
			if (current.startsWith(word) && stripped(current.slice(word.length))) {
				current = current.slice(word.length);
				changed = true;
				break;
			}
		}
	}
	const possessive = current.match(FIRST_PERSON_POSSESSIVE);
	if (possessive != null && stripped(current.slice(possessive[0].length))) {
		current = current.slice(possessive[0].length);
	}
	return current;
}

const SECOND_PERSON = [
	'あなた', 'アナタ', '貴方', '貴女', 'あんた', 'アンタ', '君', 'きみ', 'キミ',
	'お前', 'おまえ', 'オマエ', '貴様', 'きさま', 'そなた', 'おぬし', 'お主', '汝', 'てめえ', 'てめぇ',
];

const AI_NAMES = ['藍', 'あい', 'アイ', 'ai'];

export interface AdanaTargetWord {
	readonly name: string;
	readonly base: string;
	readonly honorific: boolean;
	readonly mention: boolean;
	readonly host: string | null;
}

const ADANA_PATTERN = ADANA_WORDS.map(kanaInsensitive).join('|');
const ADANA_SPACED_RE = new RegExp(
	`(@[^\\s@、。!！?？「」『』]+(?:@[^\\s、。!！?？「」『』]+)?)\\s+(${HONORIFIC_WORDS})\\s*の(?:${ADANA_PATTERN})`,
);
const ADANA_TARGET_RE = new RegExp(`([^\\s、。!！?？「」『』]+?)\\s*の(?:${ADANA_PATTERN})`);

export function findAdanaTarget(text: string): AdanaTargetWord | null {
	const spaced = text.match(ADANA_SPACED_RE);
	const match = spaced ?? text.match(ADANA_TARGET_RE);
	if (match == null) return null;

	const rawGroup = match[1] ?? '';
	const mention = rawGroup.startsWith('@');
	const parts = rawGroup.match(/^@?([^@]+)(?:@(.*))?$/);
	const name = mention ? (parts?.[1] ?? rawGroup) + (spaced?.[2] ?? '') : stripLeading(parts?.[1] ?? rawGroup);
	const host = mention ? (parts?.[2] || null) : null;
	if (name.length === 0 || name.length > MAX_TARGET_LENGTH) return null;

	const base = name.replace(HONORIFIC, '');
	const honorific = base !== name && base.length > 0;
	return { name, base: honorific ? base : name, honorific, mention, host };
}

export type AdanaTarget =
	| { readonly kind: 'self' }
	| { readonly kind: 'ai' }
	| { readonly kind: 'master' }
	| { readonly kind: 'other'; readonly name: string };

export interface AdanaMasterNames {
	readonly username: string;
	readonly names: readonly string[];
	readonly localHost?: string | undefined;
}

export interface AdanaAiAccount {
	readonly username: string;
	readonly localHost?: string | undefined;
}

export interface AdanaSender {
	readonly username: string;
	readonly host?: string | null | undefined;
	readonly localHost?: string | undefined;
}

export interface AdanaTargetOptions {
	readonly master?: AdanaMasterNames | undefined;
	readonly otherNames?: readonly string[] | undefined;
	readonly sender?: AdanaSender | undefined;
	readonly ai?: AdanaAiAccount | undefined;
}

function isAiTarget(target: AdanaTargetWord, aiAccount?: AdanaAiAccount): boolean {
	if (aiAccount == null) return AI_NAMES.includes(target.base.toLowerCase());

	if (target.mention) {
		const local =
			target.host == null ||
			(aiAccount.localHost != null && target.host.toLowerCase() === aiAccount.localHost.toLowerCase());
		return local && target.base.toLowerCase() === aiAccount.username.toLowerCase();
	}
	return AI_NAMES.includes(target.base.toLowerCase()) || target.base.toLowerCase() === aiAccount.username.toLowerCase();
}

function isSenderTarget(target: AdanaTargetWord, sender: AdanaSender): boolean {
	if (!target.mention || target.base.toLowerCase() !== sender.username.toLowerCase()) return false;
	const host = (target.host ?? sender.localHost ?? null)?.toLowerCase() ?? null;
	const senderHost = (sender.host ?? sender.localHost ?? null)?.toLowerCase() ?? null;
	return host === senderHost;
}

function isMasterTarget(target: AdanaTargetWord, master: AdanaMasterNames): boolean {
	if (target.mention) {
		const local =
			target.host == null ||
			(master.localHost != null && target.host.toLowerCase() === master.localHost.toLowerCase());
		return local && target.name.toLowerCase() === master.username.toLowerCase();
	}
	return master.names.includes(target.name) || master.names.includes(target.base);
}

export function parseAdanaTarget(text: string, options: AdanaTargetOptions = {}): AdanaTarget {
	const { master, otherNames = [], sender, ai: aiAccount } = options;
	const target = findAdanaTarget(text);
	if (target == null) return { kind: 'self' };

	if (sender != null && isSenderTarget(target, sender)) return { kind: 'self' };
	if (master != null && isMasterTarget(target, master)) return { kind: 'master' };
	if (!target.mention && (otherNames.includes(target.name) || otherNames.includes(target.base))) {
		return { kind: 'other', name: neutralizeMfm(target.name) };
	}

	if (SECOND_PERSON.includes(target.base)) return { kind: 'ai' };
	if (!target.honorific && !target.mention) return { kind: 'self' };
	if (isAiTarget(target, aiAccount)) return { kind: 'ai' };
	return {
		kind: 'other',
		name: neutralizeMfm(target.mention && !target.honorific ? `${target.name}さん` : target.name),
	};
}

export function canBeName(name: string): boolean {
	return name.length <= NICKNAME_MAX_LENGTH && safeForInterpolate(name);
}

export function pickNickname(generate: () => string, exclude: readonly string[] = []): string | null {
	for (let i = 0; i < MAX_TRIES; i++) {
		const item = generate();
		if (canBeName(item) && !exclude.includes(item)) return item;
	}
	return null;
}
