const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface JstParts {
	/** 西暦年(例: 2026) */
	year: number;
	/** 0 始まりの月(0=1月 .. 11=12月。おみくじ seed・旧 lastPosted 互換) */
	month0: number;
	/** 1 始まりの月(1=1月 .. 12=12月) */
	month1: number;
	/** 日(1..31) */
	day: number;
	/** 時(0..23) */
	hour: number;
	/** 分(0..59) */
	minute: number;
	/** 秒(0..59) */
	second: number;
	/** 曜日(0=日 .. 6=土) */
	dayOfWeek: number;
}

export interface JstClock {
	nowMs(): number;
	jstParts(ms?: number): JstParts;
	/** YYYY-MM-DD 形式の日付キー */
	jstDateKey(ms?: number): string;
	/** 現行互換の YYYY-M0-D 形式(0 始まり月、ゼロ埋めなし)の日付キー */
	legacyJstDateKey(ms?: number): string;
	/** 指定時刻の当日 JST 00:00:00.000 の UNIX ミリ秒 */
	startOfJstDayMs(ms?: number): number;
	/** 指定時刻が JST で月末日かどうか */
	isLastDayOfMonth(ms?: number): boolean;
}

function computeJstParts(ms: number): JstParts {
	const shifted = new Date(ms + JST_OFFSET_MS);
	const month0 = shifted.getUTCMonth();
	return {
		year: shifted.getUTCFullYear(),
		month0,
		month1: month0 + 1,
		day: shifted.getUTCDate(),
		hour: shifted.getUTCHours(),
		minute: shifted.getUTCMinutes(),
		second: shifted.getUTCSeconds(),
		dayOfWeek: shifted.getUTCDay(),
	};
}

function formatJstDateKey(parts: JstParts): string {
	const m = String(parts.month1).padStart(2, '0');
	const d = String(parts.day).padStart(2, '0');
	return `${parts.year}-${m}-${d}`;
}

function formatLegacyJstDateKey(parts: JstParts): string {
	return `${parts.year}-${parts.month0}-${parts.day}`;
}

function computeStartOfJstDayMs(ms: number): number {
	const parts = computeJstParts(ms);
	return Date.UTC(parts.year, parts.month0, parts.day) - JST_OFFSET_MS;
}

function computeIsLastDayOfMonth(ms: number): boolean {
	const today = computeJstParts(ms);
	const tomorrow = computeJstParts(ms + DAY_MS);
	return today.month0 !== tomorrow.month0;
}

abstract class BaseJstClock implements JstClock {
	abstract nowMs(): number;

	jstParts(ms?: number): JstParts {
		return computeJstParts(ms ?? this.nowMs());
	}

	jstDateKey(ms?: number): string {
		return formatJstDateKey(this.jstParts(ms));
	}

	legacyJstDateKey(ms?: number): string {
		return formatLegacyJstDateKey(this.jstParts(ms));
	}

	startOfJstDayMs(ms?: number): number {
		return computeStartOfJstDayMs(ms ?? this.nowMs());
	}

	isLastDayOfMonth(ms?: number): boolean {
		return computeIsLastDayOfMonth(ms ?? this.nowMs());
	}
}

export class SystemJstClock extends BaseJstClock {
	override nowMs(): number {
		return Date.now();
	}
}

export class FakeJstClock extends BaseJstClock {
	private currentMs: number;

	constructor(initialMs: number) {
		super();
		this.currentMs = initialMs;
	}

	override nowMs(): number {
		return this.currentMs;
	}

	setMs(ms: number): void {
		this.currentMs = ms;
	}

	advanceMs(deltaMs: number): void {
		this.currentMs += deltaMs;
	}
}
