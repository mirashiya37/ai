// 数取りゲーム: 15分制限・8〜23時のランダム起動・残り5分/1分のセルフリノート(src/modules/kazutori/index.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');
const skipReason = !hasConfig && 'config.json がない';

async function createKazutoriEnv() {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const { default: KazutoriModule } = await import('../built/modules/kazutori/index.js');
	const serifs = (await import('../built/serifs.js')).default;

	const db = new loki('kazutori-test.json');
	const posts = [];
	const subscribed = [];
	const unsubscribed = [];

	const ai = {
		log() {},
		getCollection(name, opts) {
			return db.getCollection(name) ?? db.addCollection(name, opts);
		},
		moduleData: db.addCollection('moduleData'),
		async post(params) {
			const id = `note-${posts.length + 1}`;
			posts.push({ id, ...params });
			return { id };
		},
		subscribeReply(mod, key, isChat, id) {
			subscribed.push({ key, isChat, id });
		},
		unsubscribeReply(mod, key) {
			unsubscribed.push({ key });
		},
		lookupFriend() {
			return null;
		},
	};

	const mod = new KazutoriModule();
	mod.init(ai);
	mod.games = ai.getCollection('kazutori');

	return { ai, mod, serifs, posts, subscribed, unsubscribed };
}

test('tryAutoStart は8〜23時の5%の確率でのみ起動し、進行中・1時間以内のクールダウン中は起動しない', { skip: skipReason }, async (t) => {
	const base = new Date(2026, 4, 11, 8, 0, 0);
	t.mock.timers.enable({ apis: ['Date'], now: base.getTime() });

	const { mod, serifs, posts } = await createKazutoriEnv();

	// 0〜7時は確率0でも起動しない
	assert.equal(await mod.tryAutoStart(new Date(2026, 4, 11, 0, 0), () => 0), false);
	assert.equal(await mod.tryAutoStart(new Date(2026, 4, 11, 7, 59), () => 0), false);
	assert.equal(posts.length, 0);

	// 8〜23時でも 0.05 以上は起動しない
	assert.equal(await mod.tryAutoStart(new Date(2026, 4, 11, 8, 0), () => 0.05), false);
	assert.equal(posts.length, 0);

	// 8時・0.05未満で起動し、15分制限の intro が投稿される
	assert.equal(await mod.tryAutoStart(new Date(2026, 4, 11, 8, 0), () => 0.049), true);
	assert.equal(posts.length, 1);
	assert.equal(posts[0].text, serifs.kazutori.intro(15));

	// 進行中は起動しない
	assert.equal(await mod.tryAutoStart(new Date(2026, 4, 11, 8, 5), () => 0), false);
	assert.equal(posts.length, 1);

	// 終了直後(1時間未満)はクールダウンで起動しない
	const game = mod.games.findOne({ isEnded: false });
	game.isEnded = true;
	mod.games.update(game);
	assert.equal(await mod.tryAutoStart(new Date(2026, 4, 11, 8, 59), () => 0), false);
	assert.equal(posts.length, 1);

	// 開始から1時間経過すれば23時台でも起動できる
	t.mock.timers.setTime(new Date(2026, 4, 11, 23, 0).getTime());
	assert.equal(await mod.tryAutoStart(new Date(2026, 4, 11, 23, 0), () => 0), true);
	assert.equal(posts.length, 2);
});

test('crawleGameEnd は残り5分で純粋RN、残り1分で引用RNを各1回だけ行い、15分で終了する', { skip: skipReason }, async (t) => {
	const start = new Date(2026, 4, 11, 12, 0, 0).getTime();
	t.mock.timers.enable({ apis: ['Date'], now: start });

	const { mod, serifs, posts } = await createKazutoriEnv();
	assert.equal(await mod.tryAutoStart(new Date(start), () => 0), true);
	assert.equal(posts.length, 1);
	const gamePostId = posts[0].id;

	// 9分59秒経過: まだリノートしない
	t.mock.timers.setTime(start + 1000 * 60 * 10 - 1000);
	mod.crawleGameEnd();
	assert.equal(posts.length, 1);

	// 10分経過(残り5分): 純粋リノート(textなし)が1回だけ行われる
	t.mock.timers.setTime(start + 1000 * 60 * 10);
	mod.crawleGameEnd();
	mod.crawleGameEnd();
	assert.equal(posts.length, 2);
	assert.equal(posts[1].renoteId, gamePostId);
	assert.equal(posts[1].text, undefined);

	// 13分59秒経過: まだ1分前リノートしない
	t.mock.timers.setTime(start + 1000 * 60 * 14 - 1000);
	mod.crawleGameEnd();
	assert.equal(posts.length, 2);

	// 14分経過(残り1分): 引用リノートが1回だけ行われる
	t.mock.timers.setTime(start + 1000 * 60 * 14);
	mod.crawleGameEnd();
	mod.crawleGameEnd();
	assert.equal(posts.length, 3);
	assert.equal(posts[2].renoteId, gamePostId);
	assert.equal(posts[2].text, serifs.kazutori.remind1m);

	// 15分経過: ゲーム終了(お流れ投稿)
	t.mock.timers.setTime(start + 1000 * 60 * 15);
	mod.crawleGameEnd();
	assert.equal(posts.length, 4);
	assert.equal(posts[3].text, serifs.kazutori.onagare);
	assert.equal(posts[3].renoteId, gamePostId);
	assert.equal(mod.games.findOne({ isEnded: false }), null);
});

test('途中再起動等で14分経過・15分経過に達していた場合は過去のリマインドを重複送信しない', { skip: skipReason }, async (t) => {
	const start = new Date(2026, 4, 11, 15, 0, 0).getTime();
	t.mock.timers.enable({ apis: ['Date'], now: start });

	// 1) いきなり14分経過: 1分前リノートのみ出て5分前リノートは出ない
	const env1 = await createKazutoriEnv();
	env1.mod.games.insertOne({ votes: [], isEnded: false, startedAt: start, postId: 'p1' });
	t.mock.timers.setTime(start + 1000 * 60 * 14);
	env1.mod.crawleGameEnd();
	env1.mod.crawleGameEnd();
	assert.equal(env1.posts.length, 1);
	assert.equal(env1.posts[0].text, env1.serifs.kazutori.remind1m);

	// 2) いきなり15分経過: リマインドせず終了のみ
	const env2 = await createKazutoriEnv();
	env2.mod.games.insertOne({ votes: [], isEnded: false, startedAt: start, postId: 'p2' });
	t.mock.timers.setTime(start + 1000 * 60 * 15);
	env2.mod.crawleGameEnd();
	assert.equal(env2.posts.length, 1);
	assert.equal(env2.posts[0].text, env2.serifs.kazutori.onagare);
});

test('メンション「数取り」による手動起動と進行中・クールダウン応答が引き続き動作する', { skip: skipReason }, async (t) => {
	const start = new Date(2026, 4, 11, 2, 0, 0).getTime(); // 深夜でも手動起動は可能
	t.mock.timers.enable({ apis: ['Date'], now: start });

	const { mod, serifs, posts } = await createKazutoriEnv();
	const replies = [];
	const makeMsg = () => ({
		includes: words => words.includes('数取り'),
		reply: (text, opts) => { replies.push({ text, opts }); },
	});

	// 手動起動
	assert.equal(await mod.mentionHook(makeMsg()), true);
	assert.equal(posts.length, 1);
	assert.equal(posts[0].text, serifs.kazutori.intro(15));

	// 進行中は alreadyStarted
	assert.equal(await mod.mentionHook(makeMsg()), true);
	assert.equal(replies.length, 1);
	assert.equal(replies[0].text, serifs.kazutori.alreadyStarted);

	// 終了後1時間未満は matakondo
	const game = mod.games.findOne({ isEnded: false });
	game.isEnded = true;
	mod.games.update(game);
	assert.equal(await mod.mentionHook(makeMsg()), true);
	assert.equal(replies.length, 2);
	assert.equal(replies[1].text, serifs.kazutori.matakondo);
});
