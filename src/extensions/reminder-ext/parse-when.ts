export interface When {
	readonly at: Date;
	readonly rest: string;
}

const DAY = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DEFAULT_HOUR = 9;
const MIN_AHEAD = 60 * 1000;
const MAX_AHEAD = 365 * DAY;

const normalize = (s: string) =>
	s
		.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
		.replace(/：/g, ':')
		.replace(/[／]/g, '/');

function jstYmd(d: Date): { y: number; m: number; d: number } {
	const shifted = new Date(d.getTime() + JST_OFFSET_MS);
	return {
		y: shifted.getUTCFullYear(),
		m: shifted.getUTCMonth() + 1,
		d: shifted.getUTCDate(),
	};
}

function makeJstDate(y: number, m: number, d: number, hour = 0, minute = 0): Date | null {
	const date = new Date(Date.UTC(y, m - 1, d, hour, minute) - JST_OFFSET_MS);
	const back = jstYmd(date);
	if (back.y !== y || back.m !== m || back.d !== d) return null;
	return date;
}

const startOfDay = (d: Date): Date => {
	const p = jstYmd(d);
	return new Date(Date.UTC(p.y, p.m - 1, p.d) - JST_OFFSET_MS);
};

const addDays = (d: Date, days: number): Date => {
	const p = jstYmd(d);
	return new Date(Date.UTC(p.y, p.m - 1, p.d + days) - JST_OFFSET_MS);
};

function ymd(y: number, m: number, d: number): Date | null {
	return makeJstDate(y, m, d, 0, 0);
}

const DAY_WORDS: readonly (readonly [RegExp, number])[] = [
	[/^(?:明後日|あさって)/, 2],
	[/^(?:明日|あした)/, 1],
	[/^(?:今日|きょう)/, 0],
];

interface Head {
	readonly len: number;
	readonly day: Date | null;
	readonly exact: Date | null;
	readonly yearless: boolean;
}

function parseDate(s: string, now: Date): Head | null {
	let m = s.match(/^(\d+)(分|時間|日|週間)後/);
	if (m) {
		const numStr = m[1]!;
		const unit = m[2]!;
		const n = parseInt(numStr, 10);
		if (numStr.length > 4) return null;
		switch (unit) {
			case '分':
				return { len: m[0].length, day: null, exact: new Date(now.getTime() + n * 60 * 1000), yearless: false };
			case '時間':
				return {
					len: m[0].length,
					day: null,
					exact: new Date(now.getTime() + n * 60 * 60 * 1000),
					yearless: false,
				};
			case '日':
				return { len: m[0].length, day: addDays(now, n), exact: null, yearless: false };
			default:
				return { len: m[0].length, day: addDays(now, n * 7), exact: null, yearless: false };
		}
	}

	for (const [re, days] of DAY_WORDS) {
		m = s.match(re);
		if (m) return { len: m[0].length, day: addDays(now, days), exact: null, yearless: false };
	}

	m = s.match(/^(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})日?/);
	if (m) {
		const day = ymd(parseInt(m[1]!, 10), parseInt(m[2]!, 10), parseInt(m[3]!, 10));
		return day ? { len: m[0].length, day, exact: null, yearless: false } : null;
	}

	m = s.match(/^(\d{1,2})[\/月](\d{1,2})日?/);
	if (m) {
		const day = ymd(jstYmd(now).y, parseInt(m[1]!, 10), parseInt(m[2]!, 10));
		return day ? { len: m[0].length, day, exact: null, yearless: true } : null;
	}

	return null;
}

function parseTime(s: string): { len: number; hour: number; minute: number } | null {
	const m = s.match(/^(午前|午後)?(\d{1,2})(?::(\d{2})|時(?:(\d{1,2})分|半)?)/);
	if (!m) return null;

	let hour = parseInt(m[2]!, 10);
	const minute =
		m[3] != null ? parseInt(m[3], 10) : m[4] != null ? parseInt(m[4], 10) : m[0].endsWith('半') ? 30 : 0;
	if (minute > 59) return null;

	if (m[1]) {
		if (hour > 12) return null;
		hour = (hour % 12) + (m[1] === '午後' ? 12 : 0);
	} else if (hour > 23) {
		return null;
	}
	return { len: m[0].length, hour, minute };
}

const isBoundary = (rest: string) => /^(?:$|[\s　、,，]|に)/.test(rest);

function resolve(h: Head, minutes: number, now: Date): Date | null {
	if (h.exact) return h.exact;

	const hour = minutes < 0 ? DEFAULT_HOUR : Math.floor(minutes / 60);
	const minute = minutes < 0 ? 0 : minutes % 60;

	if (h.day == null) {
		const p = jstYmd(now);
		const today = makeJstDate(p.y, p.m, p.d, hour, minute);
		if (today && today.getTime() > now.getTime()) return today;
		const t = jstYmd(addDays(now, 1));
		return makeJstDate(t.y, t.m, t.d, hour, minute);
	}

	let day = h.day;
	if (h.yearless && day.getTime() < startOfDay(now).getTime()) {
		const p = jstYmd(day);
		const next = ymd(p.y + 1, p.m, p.d);
		if (next == null) return null;
		day = next;
	}
	const dp = jstYmd(day);
	return makeJstDate(dp.y, dp.m, dp.d, hour, minute);
}

/**
 * 文頭の日時を読み取る。日時がなければ null。
 */
export function parseWhen(text: string, now: Date = new Date()): When | null {
	const s = normalize(text);

	const head = parseDate(s, now);
	const heads: Array<[Head, number]> = [];

	if (head) {
		if (head.exact == null) {
			const conn = s.slice(head.len).match(/^[\s　]*の?[\s　]*/)![0].length;
			const time = parseTime(s.slice(head.len + conn));
			if (time) heads.push([{ ...head, len: head.len + conn + time.len }, time.hour * 60 + time.minute]);
		}
		heads.push([head, -1]);
	} else {
		const time = parseTime(s);
		if (time) {
			heads.push([{ len: time.len, day: null, exact: null, yearless: false }, time.hour * 60 + time.minute]);
		}
	}

	for (const [h, minutes] of heads) {
		if (!isBoundary(s.slice(h.len))) continue;

		const at = resolve(h, minutes, now);
		if (at == null) continue;

		const rest = text.slice(h.len).replace(/^(?:に|、|,|，)?[\s　]*/, '').trim();
		return { at, rest };
	}
	return null;
}

export function checkWhen(at: Date, now: Date = new Date()): 'ok' | 'past' | 'far' {
	const ahead = at.getTime() - now.getTime();
	if (ahead < MIN_AHEAD) return 'past';
	if (ahead > MAX_AHEAD) return 'far';
	return 'ok';
}
