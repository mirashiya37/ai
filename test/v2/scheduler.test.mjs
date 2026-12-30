import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createRepositories,
	FakeJstClock,
	openDatabase,
	Scheduler,
} from '../../built/core/index.js';
import { V2_DAILY_SCHEDULES, V2_INTERVAL_SCHEDULES } from '../../built/schedule.js';

test('Scheduler: 日次ジョブは指定 JST 時間帯のみ実行し、旧日付キーでも切替当日の重複投稿を防ぐ', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { kv, timers } = createRepositories(db);
		// 2026-12-21 21:59:00 JST
		const clock = new FakeJstClock(Date.parse('2026-12-21T21:59:00+09:00'));
		const scheduler = new Scheduler({ clock, kv, timers });

		let runs = 0;
		scheduler.registerDailyJob('chart.daily', {
			hour: 22,
			legacyKey: { module: 'chart', field: 'lastPosted' },
			onRun: () => {
				runs++;
			},
		});

		// 21時台は実行されない
		await scheduler.tickDailyJobs();
		assert.equal(runs, 0);

		// 旧形式 lastPosted ('2026-11-21' = 2026年12月21日) が移行済みなら 22時台になってもスキップ
		kv.set('moduleData', 'chart', { module: 'chart', data: { lastPosted: '2026-11-21' } });
		clock.setMs(Date.parse('2026-12-21T22:05:00+09:00'));
		await scheduler.tickDailyJobs();
		assert.equal(runs, 0);

		// 翌日の22時台に初めて実行され、同日の2回目はスキップ
		clock.setMs(Date.parse('2026-12-22T22:01:00+09:00'));
		await scheduler.tickDailyJobs();
		assert.equal(runs, 1);
		await scheduler.tickDailyJobs();
		assert.equal(runs, 1);

		// 時間帯(23時台)を過ぎてから翌日分はキャッチアップしない
		clock.setMs(Date.parse('2026-12-23T23:00:00+09:00'));
		await scheduler.tickDailyJobs();
		assert.equal(runs, 1);
	} finally {
		db.close();
	}
});

test('Scheduler: 日次ジョブ失敗時は retryIntervalMs 間隔で最大 retryLimit 回リトライし、翌日リセットする', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { kv, timers } = createRepositories(db);
		const clock = new FakeJstClock(Date.parse('2026-12-21T23:00:00+09:00'));
		const scheduler = new Scheduler({ clock, kv, timers });

		let attempts = 0;
		let shouldFail = true;
		scheduler.registerDailyJob('trend.daily', {
			hour: 23,
			retryLimit: 2, // 初回 + リトライ2回 = 計3回
			retryIntervalMs: 180_000,
			onRun: () => {
				attempts++;
				if (shouldFail) throw new Error('network error');
			},
		});

		await scheduler.tickDailyJobs(); // 1回目失敗
		assert.equal(attempts, 1);

		// 3分未満はリトライしない
		clock.advanceMs(60_000);
		await scheduler.tickDailyJobs();
		assert.equal(attempts, 1);

		// 3分後: 2回目失敗
		clock.advanceMs(120_000);
		await scheduler.tickDailyJobs();
		assert.equal(attempts, 2);

		// さらに3分後: 3回目失敗(上限到達)
		clock.advanceMs(180_000);
		await scheduler.tickDailyJobs();
		assert.equal(attempts, 3);

		// 上限到達後は同日中に再試行しない
		clock.advanceMs(180_000);
		await scheduler.tickDailyJobs();
		assert.equal(attempts, 3);

		// 翌日23時台にリセットされて成功
		shouldFail = false;
		clock.setMs(Date.parse('2026-12-22T23:00:00+09:00'));
		await scheduler.tickDailyJobs();
		assert.equal(attempts, 4);
	} finally {
		db.close();
	}
});

test('Scheduler: 永続タイマーの発火・skipIfExpiredMs 破棄・キャンセル', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { kv, timers } = createRepositories(db);
		const clock = new FakeJstClock(1_000_000);
		const scheduler = new Scheduler({ clock, kv, timers });

		const fired = [];
		scheduler.registerTimeoutCallback('poll', (payload) => {
			fired.push(payload);
		});

		// 通常タイマー
		scheduler.schedulePersistentTimer('poll', 5_000, { name: 'normal' });
		// 期限切れスキップ付きタイマー(2秒以上遅れたら破棄)
		scheduler.schedulePersistentTimer('poll', 5_000, { name: 'skip-me' }, { skipIfExpiredMs: 2_000 });
		// キャンセルするタイマー
		const cancelId = scheduler.schedulePersistentTimer('poll', 5_000, { name: 'canceled' });
		assert.equal(scheduler.cancelPersistentTimer(cancelId), true);

		// 8秒後に発火チェック(fireAt から 3秒遅れ)
		clock.advanceMs(8_000);
		await scheduler.tickTimers();

		assert.deepEqual(fired, [{ name: 'normal' }]);
		// 2回目の tick では再発火しない
		await scheduler.tickTimers();
		assert.equal(fired.length, 1);
	} finally {
		db.close();
	}
});

test('Scheduler: 10月12日(新形式 2026-10-12)の実行記録が11月12日(旧形式 2026-10-12)と衝突しない', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { kv, timers } = createRepositories(db);
		const clock = new FakeJstClock(Date.parse('2026-10-12T22:00:00+09:00'));
		const scheduler = new Scheduler({ clock, kv, timers });

		let runs = 0;
		scheduler.registerDailyJob('chart.daily', {
			hour: 22,
			legacyKey: { module: 'chart', field: 'lastPosted' },
			onRun: () => {
				runs++;
			},
		});

		await scheduler.tickDailyJobs();
		assert.equal(runs, 1);

		// 1ヶ月後の 2026-11-12 (旧形式だと '2026-10-12') でもスキップされず実行される
		clock.setMs(Date.parse('2026-11-12T22:00:00+09:00'));
		await scheduler.tickDailyJobs();
		assert.equal(runs, 2);

		// keyword の旧 lastForgotOn (YYYY/M1/D 形式) でも移行当日の重複実行を抑止する
		let forgotRuns = 0;
		kv.set('moduleData', 'keyword', { module: 'keyword', data: { lastForgotOn: '2026/11/12' } }, clock.nowMs());
		clock.setMs(Date.parse('2026-11-12T00:15:00+09:00'));
		scheduler.registerDailyJob('keyword.daily-forget-and-report', {
			hour: 0,
			legacyKey: { module: 'keyword', field: 'lastForgotOn' },
			onRun: () => {
				forgotRuns++;
			},
		});
		await scheduler.tickDailyJobs();
		assert.equal(forgotRuns, 0);
	} finally {
		db.close();
	}
});

test('Scheduler: 未登録コールバックの永続タイマーは保持され、登録後に発火する', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { kv, timers } = createRepositories(db);
		const clock = new FakeJstClock(1_000_000);
		const scheduler = new Scheduler({ clock, kv, timers });

		scheduler.schedulePersistentTimer('poll', 5_000, { noteId: 'poll-1', kind: 'remind5m' }, { skipIfExpiredMs: 2_000 });

		// コールバック未登録のまま期限を迎えてもタイマーは消えない
		clock.advanceMs(5_500);
		await scheduler.tickTimers();
		assert.equal(timers.listAll().length, 1);

		// 後からコールバックを登録すれば発火する
		const fired = [];
		scheduler.registerTimeoutCallback('poll', (p) => fired.push(p));
		await scheduler.tickTimers();
		assert.deepEqual(fired, [{ noteId: 'poll-1', kind: 'remind5m' }]);
		assert.equal(timers.listAll().length, 0);
	} finally {
		db.close();
	}
});

test('V2_DAILY_SCHEDULES / V2_INTERVAL_SCHEDULES: 時刻表が妥当な範囲で定義されている', () => {
	assert.ok(V2_DAILY_SCHEDULES.length >= 5);
	for (const s of V2_DAILY_SCHEDULES) {
		assert.ok(Number.isInteger(s.baseHour) && s.baseHour >= 0 && s.baseHour <= 23);
		if (s.overrideHour !== undefined) {
			assert.ok(Number.isInteger(s.overrideHour) && s.overrideHour >= 0 && s.overrideHour <= 23);
		}
	}
	assert.ok(V2_INTERVAL_SCHEDULES.length >= 5);
	for (const s of V2_INTERVAL_SCHEDULES) {
		assert.ok(s.minMs > 0 && s.maxMs >= s.minMs);
	}
});

test('Scheduler.stop: 実行中ジョブの完了と KV 記録を待機し、タイムアウト時も復帰する', async () => {
	const db = openDatabase({ filePath: ':memory:' });
	try {
		const { kv, timers } = createRepositories(db);
		const clock = new FakeJstClock(Date.parse('2026-12-22T22:00:00+09:00'));
		const logs = [];
		const scheduler = new Scheduler({ clock, kv, timers, logger: (m) => logs.push(m) });

		let finishJob;
		let started = false;
		scheduler.registerDailyJob('slow.daily', {
			hour: 22,
			onRun: async () => {
				started = true;
				await new Promise((r) => { finishJob = r; });
			},
		});

		const tickPromise = scheduler.tickDailyJobs();
		while (!started) await new Promise((r) => setTimeout(r, 5));

		let stopResolved = false;
		const stopPromise = scheduler.stop(1000).then(() => { stopResolved = true; });
		await new Promise((r) => setTimeout(r, 15));
		assert.equal(stopResolved, false);

		finishJob();
		await Promise.all([tickPromise, stopPromise]);
		assert.equal(stopResolved, true);
		assert.equal(kv.get('scheduler.daily', 'slow.daily'), '2026-12-22');

		// タイムアウト復帰検証
		let releaseHung;
		let hungStarted = false;
		const scheduler2 = new Scheduler({ clock, kv, timers, logger: (m) => logs.push(m) });
		scheduler2.registerDailyJob('hung.daily', {
			hour: 22,
			onRun: async () => {
				hungStarted = true;
				await new Promise((r) => { releaseHung = r; });
			},
		});
		const hungTick = scheduler2.tickDailyJobs();
		while (!hungStarted) await new Promise((r) => setTimeout(r, 5));
		await scheduler2.stop(40);
		assert.ok(logs.some((l) => l.includes('Stop drain timed out')));
		releaseHung();
		await hungTick;

		// stop() 後は期限到来の2件目タイマーを開始しない
		const fired = [];
		const scheduler3 = new Scheduler({ clock, kv, timers, logger: (m) => logs.push(m) });
		let releaseFirstTimer;
		let firstTimerStarted = false;
		scheduler3.registerTimeoutCallback('seq', async (p) => {
			fired.push(p.id);
			if (p.id === 1) {
				firstTimerStarted = true;
				await new Promise((r) => { releaseFirstTimer = r; });
			}
		});
		timers.upsert({ id: 't1', module: 'seq', fireAt: clock.nowMs() - 10, payload: { id: 1 }, createdAt: 0 });
		timers.upsert({ id: 't2', module: 'seq', fireAt: clock.nowMs() - 5, payload: { id: 2 }, createdAt: 0 });
		const tTick = scheduler3.tickTimers();
		while (!firstTimerStarted) await new Promise((r) => setTimeout(r, 5));
		const tStop = scheduler3.stop(500);
		releaseFirstTimer();
		await Promise.all([tTick, tStop]);
		assert.deepEqual(fired, [1]);
		assert.equal(timers.listAll().length, 1);
	} finally {
		db.close();
	}
});
