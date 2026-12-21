import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeJstClock, SystemJstClock } from '../../built-v2/core/index.js';

test('JstClock: UTC 日付境界をまたいでも TZ 非依存で JST 部品と日付キーを返す', () => {
	// 2026-12-21T14:59:59.999Z === 2026-12-21 23:59:59.999 JST
	const beforeMidnight = Date.parse('2026-12-21T14:59:59.999Z');
	const clock = new FakeJstClock(beforeMidnight);

	const p1 = clock.jstParts();
	assert.equal(p1.year, 2026);
	assert.equal(p1.month0, 11);
	assert.equal(p1.month1, 12);
	assert.equal(p1.day, 21);
	assert.equal(p1.hour, 23);
	assert.equal(p1.minute, 59);
	assert.equal(p1.second, 59);
	assert.equal(p1.dayOfWeek, 1); // 月曜
	assert.equal(clock.jstDateKey(), '2026-12-21');
	assert.equal(clock.legacyJstDateKey(), '2026-11-21');

	// 1ms 進めると JST 2026-12-22 00:00:00.000
	clock.advanceMs(1);
	const p2 = clock.jstParts();
	assert.equal(p2.day, 22);
	assert.equal(p2.hour, 0);
	assert.equal(p2.minute, 0);
	assert.equal(p2.second, 0);
	assert.equal(clock.jstDateKey(), '2026-12-22');
	assert.equal(clock.legacyJstDateKey(), '2026-11-22');
	assert.equal(clock.startOfJstDayMs(), Date.parse('2026-12-21T15:00:00.000Z'));
});

test('JstClock: startOfJstDayMs は当日 JST 00:00:00.000 を返す', () => {
	const clock = new FakeJstClock(Date.parse('2026-01-05T03:15:30.500Z')); // 2026-01-05 12:15:30.500 JST
	assert.equal(clock.jstDateKey(), '2026-01-05');
	assert.equal(clock.legacyJstDateKey(), '2026-0-5');
	assert.equal(clock.startOfJstDayMs(), Date.parse('2026-01-04T15:00:00.000Z'));
});

test('JstClock: isLastDayOfMonth は閏年・平年・小の月・年末を正しく判定する', () => {
	const clock = new FakeJstClock(0);
	assert.equal(clock.isLastDayOfMonth(Date.parse('2026-02-28T00:00:00+09:00')), true);
	assert.equal(clock.isLastDayOfMonth(Date.parse('2024-02-28T12:00:00+09:00')), false);
	assert.equal(clock.isLastDayOfMonth(Date.parse('2024-02-29T23:59:59+09:00')), true);
	assert.equal(clock.isLastDayOfMonth(Date.parse('2026-04-30T10:00:00+09:00')), true);
	assert.equal(clock.isLastDayOfMonth(Date.parse('2026-12-30T23:59:59+09:00')), false);
	assert.equal(clock.isLastDayOfMonth(Date.parse('2026-12-31T00:00:00+09:00')), true);
});

test('SystemJstClock: 現在時刻が有限数値で返る', () => {
	const clock = new SystemJstClock();
	const now = clock.nowMs();
	assert.ok(Number.isFinite(now) && now > 0);
	assert.match(clock.jstDateKey(now), /^\d{4}-\d{2}-\d{2}$/);
});
