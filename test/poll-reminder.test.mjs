// アンケート(poll): 残り5分の純粋RN・残り1分の引用RNと遅延発火ガード(src/modules/poll/index.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');
const skipReason = !hasConfig && 'config.json がない';

async function createPollEnv() {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const { default: PollModule } = await import('../built/modules/poll/index.js');
	const serifs = (await import('../built/serifs.js')).default;

	const db = new loki('poll-test.json');
	const posts = [];
	const timers = [];

	const ai = {
		log() {},
		getCollection(name, opts) {
			return db.getCollection(name) ?? db.addCollection(name, opts);
		},
		moduleData: db.addCollection('moduleData'),
		async post(params) {
			const id = `poll-note-${posts.length + 1}`;
			posts.push({ id, ...params });
			return { id };
		},
		setTimeoutWithPersistence(_mod, delay, data) {
			timers.push({ delay, data });
		},
		async api(endpoint) {
			if (endpoint === 'notes/show') {
				return {
					poll: {
						choices: [
							{ text: '選択肢A', votes: 3 },
							{ text: '選択肢B', votes: 1 },
						],
					},
				};
			}
			return {};
		},
	};

	const mod = new PollModule();
	mod.init(ai);

	return { ai, mod, serifs, posts, timers };
}

test('poll.post は残り5分・残り1分・結果発表の3つの永続タイマーを登録する', { skip: skipReason }, async (t) => {
	const start = new Date(2026, 4, 11, 12, 0, 0).getTime();
	t.mock.timers.enable({ apis: ['Date'], now: start });

	const { mod, posts, timers } = await createPollEnv();
	await mod.post();

	assert.equal(posts.length, 1);
	const noteId = posts[0].id;
	const endsAt = start + 1000 * 60 * 15;

	assert.equal(timers.length, 3);
	assert.deepEqual(timers[0], {
		delay: 1000 * 60 * 10,
		data: { kind: 'remind5m', noteId, endsAt },
	});
	assert.deepEqual(timers[1], {
		delay: 1000 * 60 * 14,
		data: { kind: 'remind1m', noteId, endsAt },
	});
	assert.equal(timers[2].delay, 1000 * 60 * 15 + 3000);
	assert.equal(timers[2].data.noteId, noteId);
	assert.equal(timers[2].data.kind, undefined);
});

test('timeoutCallback は残り5分で純粋RN、残り1分で引用RNを行い、終了後の遅延発火はスキップする', { skip: skipReason }, async (t) => {
	const start = new Date(2026, 4, 11, 12, 0, 0).getTime();
	const endsAt = start + 1000 * 60 * 15;
	t.mock.timers.enable({ apis: ['Date'], now: start });

	const { mod, serifs, posts } = await createPollEnv();

	// 10分後(残り5分): 純粋リノート
	t.mock.timers.setTime(start + 1000 * 60 * 10);
	await mod.timeoutCallback({ kind: 'remind5m', noteId: 'p1', endsAt });
	assert.equal(posts.length, 1);
	assert.equal(posts[0].renoteId, 'p1');
	assert.equal(posts[0].text, undefined);

	// 14分後(残り1分): 引用リノート
	t.mock.timers.setTime(start + 1000 * 60 * 14);
	await mod.timeoutCallback({ kind: 'remind1m', noteId: 'p1', endsAt });
	assert.equal(posts.length, 2);
	assert.equal(posts[1].renoteId, 'p1');
	assert.equal(posts[1].text, serifs.poll.remind1m);

	// 14分以降に遅れて発火した remind5m はスキップされる
	await mod.timeoutCallback({ kind: 'remind5m', noteId: 'p1', endsAt });
	assert.equal(posts.length, 2);

	// 15分以降に遅れて発火した remind1m はスキップされる
	t.mock.timers.setTime(endsAt);
	await mod.timeoutCallback({ kind: 'remind1m', noteId: 'p1', endsAt });
	assert.equal(posts.length, 2);

	// 結果発表タイマー(kindなし)は従来どおり結果を投稿する
	await mod.timeoutCallback({ title: 'テスト', noteId: 'p1' });
	assert.equal(posts.length, 3);
	assert.equal(posts[2].renoteId, 'p1');
	assert.match(posts[2].cw, /テストアンケートの結果発表です！/);
});
