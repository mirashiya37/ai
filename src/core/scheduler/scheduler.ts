import { randomUUID } from 'node:crypto';
import type { KvRepository } from '../db/repositories/kv-repository.js';
import type { TimersRepository } from '../db/repositories/timers-repository.js';
import type { JstClock } from '../services/jst-clock.js';
import type { LogFn } from '../types/common.js';
import type { TimeoutCallback } from '../types/module.js';

export interface DailyJobConfig {
	/** 実行する日本時間の時(0..23) */
	hour: number;
	/** 失敗時の最大再試行回数(既定: 3。初回含め計4回) */
	retryLimit?: number | undefined;
	/** 失敗時の再試行間隔 ms(既定: 3分) */
	retryIntervalMs?: number | undefined;
	/** 移行互換のため、legacy moduleData 内の旧日付キー(YYYY-M0-D)も確認する場合の参照先 */
	legacyKey?: { module: string; field: string } | undefined;
	onRun: () => Promise<void> | void;
}

export interface IntervalJobConfig {
	minMs: number;
	maxMs: number;
	/** 起動直後に初回をすぐ実行するか(既定: false) */
	runImmediately?: boolean | undefined;
	rng?: (() => number) | undefined;
	onRun: () => Promise<void> | void;
}

export interface PersistentTimerOptions {
	id?: string | undefined;
	/** 起動遅延等で fireAt からこのミリ秒以上過ぎていたら発火せず破棄する */
	skipIfExpiredMs?: number | undefined;
}

interface DailyJobState {
	id: string;
	hour: number;
	retryLimit: number;
	retryIntervalMs: number;
	legacyKey: { module: string; field: string } | undefined;
	onRun: () => Promise<void> | void;
	running: boolean;
	failure: { dateKey: string; count: number; nextAttemptAt: number } | null;
}

interface IntervalJobState {
	id: string;
	minMs: number;
	maxMs: number;
	runImmediately: boolean;
	rng: () => number;
	onRun: () => Promise<void> | void;
	timer: ReturnType<typeof setTimeout> | null;
}

interface StoredTimerEnvelope {
	__v2Timer: true;
	payload: unknown;
	skipIfExpiredMs?: number | undefined;
}

export interface SchedulerOptions {
	clock: JstClock;
	kv: KvRepository;
	timers: TimersRepository;
	/** 日次ジョブのポーリング間隔 ms(既定: 60秒) */
	dailyPollMs?: number | undefined;
	/** 永続タイマーのポーリング間隔 ms(既定: 1秒) */
	timerPollMs?: number | undefined;
	logger?: LogFn | undefined;
}

const DAILY_KV_NAMESPACE = 'scheduler.daily';

function isTimerEnvelope(val: unknown): val is StoredTimerEnvelope {
	return val !== null && typeof val === 'object' && '__v2Timer' in val && (val as { __v2Timer: unknown }).__v2Timer === true;
}

/**
 * 統合スケジューラ(JST 日次ジョブ / ジッター付きインターバル / SQLite 永続タイマー)。
 */
export class Scheduler {
	private readonly clock: JstClock;
	private readonly kv: KvRepository;
	private readonly timers: TimersRepository;
	private readonly dailyPollMs: number;
	private readonly timerPollMs: number;
	private readonly logger: LogFn;

	private readonly dailyJobs = new Map<string, DailyJobState>();
	private readonly intervalJobs = new Map<string, IntervalJobState>();
	private readonly timeoutCallbacks = new Map<string, TimeoutCallback>();
	private readonly warnedMissingCallbackModules = new Set<string>();
	private readonly activeRuns = new Set<Promise<void>>();

	private dailyInterval: ReturnType<typeof setInterval> | null = null;
	private timerInterval: ReturnType<typeof setInterval> | null = null;
	private started = false;
	private stopping = false;

	constructor(options: SchedulerOptions) {
		this.clock = options.clock;
		this.kv = options.kv;
		this.timers = options.timers;
		this.dailyPollMs = options.dailyPollMs ?? 60_000;
		this.timerPollMs = options.timerPollMs ?? 1_000;
		this.logger = options.logger ?? (() => {});
	}

	registerDailyJob(id: string, config: DailyJobConfig): void {
		if (config.hour < 0 || config.hour > 23 || !Number.isInteger(config.hour)) {
			throw new Error(`Invalid daily job hour for "${id}": ${config.hour}`);
		}
		this.dailyJobs.set(id, {
			id,
			hour: config.hour,
			retryLimit: config.retryLimit ?? 3,
			retryIntervalMs: config.retryIntervalMs ?? 180_000,
			legacyKey: config.legacyKey,
			onRun: config.onRun,
			running: false,
			failure: null,
		});
	}

	registerIntervalJob(id: string, config: IntervalJobConfig): void {
		if (config.minMs < 0 || config.maxMs < config.minMs) {
			throw new Error(`Invalid interval range for "${id}": ${config.minMs}..${config.maxMs}`);
		}
		this.intervalJobs.set(id, {
			id,
			minMs: config.minMs,
			maxMs: config.maxMs,
			runImmediately: config.runImmediately ?? false,
			rng: config.rng ?? Math.random,
			onRun: config.onRun,
			timer: null,
		});
	}

	registerTimeoutCallback(moduleName: string, callback: TimeoutCallback): void {
		this.timeoutCallbacks.set(moduleName, callback);
		this.warnedMissingCallbackModules.delete(moduleName);
	}

	schedulePersistentTimer(
		moduleName: string,
		delayMs: number,
		payload: unknown,
		options: PersistentTimerOptions = {},
	): string {
		if (!Number.isFinite(delayMs) || delayMs < 0) {
			throw new Error(`Invalid delayMs for timer (${moduleName}): ${delayMs}`);
		}
		const now = this.clock.nowMs();
		const id = options.id ?? randomUUID();
		const stored: StoredTimerEnvelope = {
			__v2Timer: true,
			payload,
			...(options.skipIfExpiredMs !== undefined ? { skipIfExpiredMs: options.skipIfExpiredMs } : {}),
		};
		this.timers.upsert({
			id,
			module: moduleName,
			fireAt: now + delayMs,
			payload: stored,
			createdAt: now,
		});
		return id;
	}

	cancelPersistentTimer(id: string): boolean {
		return this.timers.delete(id);
	}

	private isDailyAlreadyDone(job: DailyJobState, dateKey: string, legacyDateKey: string): boolean {
		// v2 の記録は新形式(YYYY-MM-DD)のみと比較(旧形式 11月=10月との衝突を防ぐ)
		const recorded = this.kv.get<string>(DAILY_KV_NAMESPACE, job.id);
		if (recorded === dateKey) {
			return true;
		}
		// 旧 moduleData は旧形式(YYYY-M0-D および keyword の YYYY/M1/D)と比較
		if (job.legacyKey) {
			const modDoc = this.kv.get<{ data?: Record<string, unknown> }>('moduleData', job.legacyKey.module);
			const legacyVal = modDoc?.data?.[job.legacyKey.field];
			const p = this.clock.jstParts();
			const slashDateKey = `${p.year}/${p.month1}/${p.day}`;
			if (legacyVal === legacyDateKey || legacyVal === slashDateKey) {
				return true;
			}
		}
		return false;
	}

	private trackRun(promise: Promise<void>): Promise<void> {
		this.activeRuns.add(promise);
		return promise.finally(() => {
			this.activeRuns.delete(promise);
		});
	}

	async tickDailyJobs(): Promise<void> {
		const now = this.clock.nowMs();
		const parts = this.clock.jstParts(now);
		const dateKey = this.clock.jstDateKey(now);
		const legacyDateKey = this.clock.legacyJstDateKey(now);

		for (const job of this.dailyJobs.values()) {
			if (this.stopping) break;
			if (parts.hour !== job.hour) continue;
			if (job.running) continue;
			if (this.isDailyAlreadyDone(job, dateKey, legacyDateKey)) continue;

			if (job.failure && job.failure.dateKey === dateKey) {
				if (job.failure.count > job.retryLimit) continue;
				if (now < job.failure.nextAttemptAt) continue;
			}

			job.running = true;
			const runPromise = (async () => {
				try {
					await job.onRun();
					this.kv.set(DAILY_KV_NAMESPACE, job.id, dateKey, now);
					job.failure = null;
				} catch (err) {
					const prevCount = job.failure && job.failure.dateKey === dateKey ? job.failure.count : 0;
					job.failure = {
						dateKey,
						count: prevCount + 1,
						nextAttemptAt: now + job.retryIntervalMs,
					};
					this.logger(`[scheduler] Daily job "${job.id}" failed (attempt ${job.failure.count}): ${String(err)}`);
				} finally {
					job.running = false;
				}
			})();
			await this.trackRun(runPromise);
		}
	}

	async tickTimers(): Promise<void> {
		const now = this.clock.nowMs();
		const due = this.timers.listDue(now);
		for (const timer of due) {
			if (this.stopping) break;
			let payload: unknown = timer.payload;
			let skipIfExpiredMs: number | undefined;
			if (isTimerEnvelope(timer.payload)) {
				payload = timer.payload.payload;
				skipIfExpiredMs = timer.payload.skipIfExpiredMs;
			}

			if (skipIfExpiredMs !== undefined && now - timer.fireAt > skipIfExpiredMs) {
				this.timers.delete(timer.id);
				this.logger(`[scheduler] Skipping expired timer "${timer.id}" for module "${timer.module}"`);
				continue;
			}

			// コールバック未登録のモジュールは削除せず保持し、登録後に発火できるようにする(ログは1回だけ)
			const cb = this.timeoutCallbacks.get(timer.module);
			if (!cb) {
				if (!this.warnedMissingCallbackModules.has(timer.module)) {
					this.warnedMissingCallbackModules.add(timer.module);
					this.logger(`[scheduler] No timeoutCallback registered yet for module "${timer.module}"`);
				}
				continue;
			}

			// 重複発火を防ぐため、コールバック実行前に削除する
			if (!this.timers.delete(timer.id)) continue;

			const runPromise = (async () => {
				try {
					await cb(payload);
				} catch (err) {
					this.logger(`[scheduler] Timer "${timer.id}" (${timer.module}) failed: ${String(err)}`);
				}
			})();
			await this.trackRun(runPromise);
		}
	}

	private scheduleNextInterval(job: IntervalJobState): void {
		if (!this.started) return;
		const delay =
			job.minMs === job.maxMs
				? job.minMs
				: job.minMs + Math.floor(job.rng() * (job.maxMs - job.minMs));

		job.timer = setTimeout(() => {
			job.timer = null;
			if (!this.started) return;
			const runPromise = (async () => {
				try {
					await job.onRun();
				} catch (err) {
					this.logger(`[scheduler] Interval job "${job.id}" failed: ${String(err)}`);
				} finally {
					this.scheduleNextInterval(job);
				}
			})();
			void this.trackRun(runPromise);
		}, delay);
	}

	start(): void {
		if (this.started) return;
		this.started = true;
		this.stopping = false;

		void this.tickDailyJobs();
		this.dailyInterval = setInterval(() => {
			void this.tickDailyJobs();
		}, this.dailyPollMs);

		void this.tickTimers();
		this.timerInterval = setInterval(() => {
			void this.tickTimers();
		}, this.timerPollMs);

		for (const job of this.intervalJobs.values()) {
			if (job.runImmediately) {
				const runPromise = Promise.resolve(job.onRun())
					.catch((err) => this.logger(`[scheduler] Interval job "${job.id}" failed: ${String(err)}`))
					.finally(() => this.scheduleNextInterval(job));
				void this.trackRun(runPromise);
			} else {
				this.scheduleNextInterval(job);
			}
		}
	}

	stop(timeoutMs = 0): Promise<void> {
		this.started = false;
		this.stopping = true;
		if (this.dailyInterval) {
			clearInterval(this.dailyInterval);
			this.dailyInterval = null;
		}
		if (this.timerInterval) {
			clearInterval(this.timerInterval);
			this.timerInterval = null;
		}
		for (const job of this.intervalJobs.values()) {
			if (job.timer) {
				clearTimeout(job.timer);
				job.timer = null;
			}
		}

		if (this.activeRuns.size === 0) {
			return Promise.resolve();
		}

		const waitAll = Promise.allSettled([...this.activeRuns]).then(() => {});
		if (timeoutMs <= 0) {
			return waitAll;
		}

		return new Promise<void>((resolve) => {
			let settled = false;
			const done = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(() => {
				this.logger(`[scheduler] Stop drain timed out with ${this.activeRuns.size} active job(s)`);
				done();
			}, timeoutMs);
			timer.unref?.();
			void waitAll.then(done);
		});
	}
}
