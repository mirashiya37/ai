// マスターへのチャット通知(src/utils/notify-master.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notifyMaster } from '../built/utils/notify-master.js';

test('masterUsername からユーザーIDを引いてチャットを送る', async () => {
	const calls = [];
	const ai = {
		api: async (endpoint, params) => {
			calls.push(['api', endpoint, params]);
			return { id: 'master-id' };
		},
		sendMessage: async (userId, params) => {
			calls.push(['sendMessage', userId, params]);
		},
	};

	const ok = await notifyMaster(ai, 'admin', 'お知らせです');
	assert.equal(ok, true);
	assert.deepEqual(calls, [
		['api', 'users/show', { username: 'admin' }],
		['sendMessage', 'master-id', { text: 'お知らせです' }],
	]);
});

test('userId を渡したときは users/show を呼ばずに送る', async () => {
	const calls = [];
	const ai = {
		api: async () => { throw new Error('should not call api'); },
		sendMessage: async (userId, params) => {
			calls.push([userId, params]);
		},
	};

	const ok = await notifyMaster(ai, undefined, 'お知らせです', { userId: 'cached-id' });
	assert.equal(ok, true);
	assert.deepEqual(calls, [['cached-id', { text: 'お知らせです' }]]);
});

test('masterUsername も userId も無ければ何もしない', async () => {
	let called = false;
	const ai = {
		api: async () => { called = true; },
		sendMessage: async () => { called = true; },
	};

	assert.equal(await notifyMaster(ai, undefined, 'お知らせです'), false);
	assert.equal(await notifyMaster(ai, '', 'お知らせです'), false);
	assert.equal(called, false);
});

test('送信に失敗してもエラーを投げず onError に渡す', async () => {
	const errors = [];
	const ai = {
		api: async () => { throw new Error('network error'); },
		sendMessage: async () => {},
	};

	const ok = await notifyMaster(ai, 'admin', 'お知らせです', { onError: err => errors.push(err) });
	assert.equal(ok, false);
	assert.equal(errors.length, 1);
	assert.match(errors[0].message, /network error/);
});
