// トーク: あだ名の提案と引き直し、ほかの人のあだ名(src/modules/talk/nickname.ts と、talk モジュールの adana・contextHook)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pickNickname, canBeName, NICKNAME_MAX_LENGTH, parseAdanaTarget, REROLL_WORDS, ADANA_REFUSE_WORDS, YES_WORDS, NO_WORDS, isChatReplyExpired, startsWithReplyWord, CHAT_REPLY_TTL } from '../built/modules/talk/nickname.js';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');

const sequence = items => { let i = 0; return () => items[i++ % items.length]; };

test('呼び名にできるのは、15文字以下で、記号を含まないあだ名', () => {
	assert.equal(NICKNAME_MAX_LENGTH, 15);
	assert.equal(canBeName('伝説のカード'), true);
	assert.equal(canBeName('あ'.repeat(15)), true);
	assert.equal(canBeName('あ'.repeat(16)), false);
	assert.equal(canBeName('@user'), false);
	assert.equal(canBeName('ふたつ 空白'), false);
});

test('呼び名にできないあだ名と、すでに出したあだ名は飛ばして、次の候補を選ぶ', () => {
	const gen = sequence(['@mention', 'あ'.repeat(16), '出したやつ', '新しいやつ']);
	assert.equal(pickNickname(gen, ['出したやつ']), '新しいやつ');
});

test('10回考えても出なければ null', () => {
	let calls = 0;
	assert.equal(pickNickname(() => { calls++; return '出したやつ'; }, ['出したやつ']), null);
	assert.equal(calls, 10);
	assert.equal(pickNickname(() => '@mention'), null);
});

test('引き直しの言葉を含む返事を見分ける', () => {
	const hit = text => REROLL_WORDS.some(word => text.includes(word));
	for (const text of ['別のがいい', 'ほかのは？', '他のあだ名', 'もう一回', 'もう一度お願い', '引き直して', 'やり直し', '違うのがいい']) assert.ok(hit(text), text);
	for (const text of ['はい', 'いいよ', 'いいえ', 'ううん', 'やだ', 'こんにちは']) assert.ok(!hit(text), text);
});

test('「〇〇さんのあだ名」のように敬称が付いていれば、ほかの人のあだ名', () => {
	const other = name => ({ kind: 'other', name });
	assert.deepEqual(parseAdanaTarget('田中さんのあだ名考えて'), other('田中さん'));
	assert.deepEqual(parseAdanaTarget('ねえ、のび太くんのあだ名は？'), other('のび太くん'));
	assert.deepEqual(parseAdanaTarget('はなこちゃんの渾名'), other('はなこちゃん'));
	assert.deepEqual(parseAdanaTarget('鈴木様のあだな'), other('鈴木様'));
	assert.deepEqual(parseAdanaTarget('鈴木の弟さんのあだ名'), other('鈴木の弟さん'));
});

test('敬称もメンションも無ければ、送った本人のあだ名(一人称のリストは要らない)', () => {
	for (const text of [
		'あだ名', 'あだ名つけて', '新しいあだ名', '田中のあだ名', 'わたしのあだ名', '私の渾名', '僕のあだ名', 'うちのあだ名', '自分のあだ名', 'ワイのあだな', 'ねえ、俺のあだにゃ',
		'このあだ名', 'そのあだ名はやだ', '別のあだ名', 'ほかのあだ名がいい', '違うのあだ名', '誰のあだ名？', '何のあだ名', '彼のあだ名',
		'さんのあだ名', // 敬称だけで、名前が無い
		'あ'.repeat(21) + 'さんのあだ名', // 長すぎるものは、文の一部を拾ったとみなす
	]) {
		assert.deepEqual(parseAdanaTarget(text), { kind: 'self' }, text);
	}
});

test('敬称に、君・先輩・先生も使う。「君のあだ名」は、これまでどおり藍', () => {
	const other = name => ({ kind: 'other', name });
	assert.deepEqual(parseAdanaTarget('田中君のあだ名'), other('田中君'));
	assert.deepEqual(parseAdanaTarget('山田先生のあだ名'), other('山田先生'));
	assert.deepEqual(parseAdanaTarget('部活の先輩のあだ名'), other('部活の先輩'));
	assert.deepEqual(parseAdanaTarget('はなこせんぱいのあだ名'), other('はなこせんぱい'));
	assert.deepEqual(parseAdanaTarget('君のあだ名'), { kind: 'ai' });
	assert.deepEqual(parseAdanaTarget('先生のあだ名'), { kind: 'self' }, '名前が無い');
});

test('「あだ名」がカタカナでも、〇〇を取り出す(反応の判定と同じにする)', () => {
	const other = name => ({ kind: 'other', name });
	assert.deepEqual(parseAdanaTarget('田中さんのアダナ'), other('田中さん'));
	assert.deepEqual(parseAdanaTarget('田中さんのアダ名'), other('田中さん'));
	assert.deepEqual(parseAdanaTarget('田中さんのあだニャ'), other('田中さん'));
	assert.deepEqual(parseAdanaTarget('@bob のアダナ'), other('bobさん'));
});

test('マスターのあだ名を使わないとき、マスターの名前は、送った本人のあだ名にせず、ほかの人にする', () => {
	const names = ['マスター', 'ご主人'];
	assert.deepEqual(parseAdanaTarget('マスターのあだ名', { otherNames: names }), { kind: 'other', name: 'マスター' });
	assert.deepEqual(parseAdanaTarget('ご主人のあだ名', { otherNames: names }), { kind: 'other', name: 'ご主人' });
	assert.deepEqual(parseAdanaTarget('ご主人様のあだ名', { otherNames: names }), { kind: 'other', name: 'ご主人様' });
	assert.deepEqual(parseAdanaTarget('田中のあだ名', { otherNames: names }), { kind: 'self' });
	assert.deepEqual(parseAdanaTarget('マスターのあだ名'), { kind: 'self' }, '名前を渡さなければ、これまでどおり');
	assert.deepEqual(parseAdanaTarget('@ご主人 のあだ名', { otherNames: names }), { kind: 'other', name: 'ご主人さん' });
});

test('「はい」「いいえ」の言葉: いいね・OK・気に入ったは承諾、いや・いやですは断り', () => {
	const hit = (words, text) => words.some(word => text.toLowerCase().includes(word.toLowerCase()));
	for (const text of ['はい', 'いいね！', 'いいですね', 'OK', 'ok!', 'オーケー', '気に入った', 'うん', 'それで', 'お願いします']) assert.ok(hit(YES_WORDS, text), text);
	for (const text of ['いいえ', 'ううん', 'いや', 'いやです', 'いやいや', 'いいや', 'やだ', '嫌', 'だめ', 'やめて']) assert.ok(hit(NO_WORDS, text), text);
	for (const text of ['いいです']) assert.ok(!hit(YES_WORDS, text) && !hit(NO_WORDS, text), `${text}: どちらにもとれるので、どちらにも入れない`);
});

test('チャットの待ち受けは、10分を過ぎたら期限切れ。時刻の記録が無い以前の形は、期限切れにしない', () => {
	const now = 1_000_000_000;
	assert.equal(isChatReplyExpired(now - CHAT_REPLY_TTL, now), false);
	assert.equal(isChatReplyExpired(now - CHAT_REPLY_TTL - 1, now), true);
	assert.equal(isChatReplyExpired(undefined, now), false);
});

test('返事の言葉が文の頭にあるかを見る(頭の句読点・空白は読み飛ばす)', () => {
	for (const text of ['はい', 'はい、おやすみ', '、はい', '  うん！', 'ううん', 'やだ、別の', '別のがいい', 'もう一回', 'OK', 'オーケー', 'いやです']) assert.ok(startsWithReplyWord(text), text);
	for (const text of ['ところで、はい', 'おはよう', '今日はいい天気ですね', 'ありがとう', 'さっきの話だけど、別の']) assert.ok(!startsWithReplyWord(text), text);
	// 「別の話だけど」は、引き直しの言葉で始まるので返事とみなす(言葉の判定は部分一致のため。チャットの誤爆は、期限と合わせて減らす)
	assert.ok(startsWithReplyWord('別の話だけど'));
});

test('藍のあだ名: 二人称は敬称が無くても、藍の名前は敬称かメンションが付いたときだけ', () => {
	for (const text of ['あなたのあだ名', '君のあだ名', 'おまえのあだ名', 'あなたさんのあだ名', '藍ちゃんのあだ名', '藍さんのあだ名', 'AIさんのあだ名', 'アイちゃんのあだ名', '@ai のあだ名', '@ai@misskey.example のあだ名']) {
		assert.deepEqual(parseAdanaTarget(text), { kind: 'ai' }, text);
	}
	for (const text of ['藍のあだ名', 'あいのあだ名']) {
		assert.deepEqual(parseAdanaTarget(text), { kind: 'self' }, `${text}: 友達の名前かもしれない`);
	}
});

test('メンションは、敬称が無くても、ほかの人。「@」とサーバーの部分を外す(返信で通知が届かないようにする)', () => {
	assert.deepEqual(parseAdanaTarget('@bob のあだ名'), { kind: 'other', name: 'bobさん' });
	assert.deepEqual(parseAdanaTarget('@bob@misskey.example のあだ名'), { kind: 'other', name: 'bobさん' });
	assert.deepEqual(parseAdanaTarget('@bobのあだ名'), { kind: 'other', name: 'bobさん' });
});

test('〇〇の前の呼びかけ(ねえ・ところで)と、一人称の「の」は、名前に含めない', () => {
	const other = name => ({ kind: 'other', name });
	assert.deepEqual(parseAdanaTarget('ねえ田中さんのあだ名'), other('田中さん'));
	assert.deepEqual(parseAdanaTarget('ねえねえ、私の田中さんのあだ名'), other('田中さん'));
	assert.deepEqual(parseAdanaTarget('ところで山田先生のあだ名'), other('山田先生'));
	assert.deepEqual(parseAdanaTarget('私の友達の田中さんのあだ名'), other('友達の田中さん'));
	assert.deepEqual(parseAdanaTarget('僕の弟さんのあだ名'), other('弟さん'));
	assert.deepEqual(parseAdanaTarget('鈴木の弟さんのあだ名'), other('鈴木の弟さん'), '一人称でない「の」は、名前の一部');
	// 外すと敬称だけになるものは、名前の一部
	assert.deepEqual(parseAdanaTarget('ねえさんのあだ名'), other('ねえさん'));
	assert.deepEqual(parseAdanaTarget('おいちゃんのあだ名'), other('おいちゃん'));
	// 敬称が無ければ、外しても本人のあだ名のまま
	assert.deepEqual(parseAdanaTarget('ねえ田中のあだ名'), { kind: 'self' });
	assert.deepEqual(parseAdanaTarget('私の田中のあだ名'), { kind: 'self' });
});

test('「@bob さんのあだ名」のように、メンションと敬称のあいだに空白があっても、ひとまとまりにする', () => {
	const other = name => ({ kind: 'other', name });
	assert.deepEqual(parseAdanaTarget('@bob さんのあだ名'), other('bobさん'));
	assert.deepEqual(parseAdanaTarget('@bob　ちゃんのあだ名'), other('bobちゃん'), '全角の空白');
	assert.deepEqual(parseAdanaTarget('@bob@misskey.example さんのあだ名'), other('bobさん'), 'サーバー名は外す');
	assert.deepEqual(parseAdanaTarget('@alice @bob さんのあだ名'), other('bobさん'), '前にメンションがあっても、敬称の直前のもの');
	assert.deepEqual(parseAdanaTarget('@ai さんのあだ名'), { kind: 'ai' }, '藍の名前');
	assert.deepEqual(parseAdanaTarget('@bob 田中さんのあだ名'), other('田中さん'), '敬称の前に名前があれば、その名前');
});

test('自分へのメンションは、本人のあだ名。サーバーが違う同じユーザー名は、ほかの人', () => {
	const sender = { username: 'alice', host: null, localHost: 'misskey.example' };
	const parse = text => parseAdanaTarget(text, { sender: sender });
	for (const text of ['@alice のあだ名', '@Alice のあだ名', '@alice さんのあだ名', '@alice@misskey.example のあだ名']) assert.deepEqual(parse(text), { kind: 'self' }, text);
	assert.deepEqual(parse('@alice@remote.example のあだ名'), { kind: 'other', name: 'aliceさん' });
	assert.deepEqual(parse('@bob のあだ名'), { kind: 'other', name: 'bobさん' });

	const remote = { username: 'alice', host: 'remote.example', localHost: 'misskey.example' };
	assert.deepEqual(parseAdanaTarget('@alice@remote.example のあだ名', { sender: remote }), { kind: 'self' });
	assert.deepEqual(parseAdanaTarget('@alice のあだ名', { sender: remote }), { kind: 'other', name: 'aliceさん' }, 'このサーバーの alice は別の人');
	assert.deepEqual(parseAdanaTarget('@alice のあだ名'), { kind: 'other', name: 'aliceさん' }, '送った人を渡さなければ、これまでどおり');
});

test('メンションは、敬称が無ければ「さん」を付けた名前で返す(呼び捨てにしない)。敬称が付いていれば、そのまま', () => {
	assert.deepEqual(parseAdanaTarget('@bob のあだ名'), { kind: 'other', name: 'bobさん' });
	assert.deepEqual(parseAdanaTarget('@bob@remote.example のあだ名'), { kind: 'other', name: 'bobさん' });
	assert.deepEqual(parseAdanaTarget('@bobちゃんのあだ名'), { kind: 'other', name: 'bobちゃん' });
	assert.deepEqual(parseAdanaTarget('@bob さんのあだ名'), { kind: 'other', name: 'bobさん' }, '二重にしない');
	assert.deepEqual(parseAdanaTarget('田中さんのあだ名'), { kind: 'other', name: '田中さん' });
});

test('藍のメンションは、藍のユーザー名(このサーバー)のときだけ。ほかのサーバーの同じユーザー名は、ほかの人', () => {
	const ai = { username: 'ai_bot', localHost: 'misskey.example' };
	const parse = text => parseAdanaTarget(text, { ai });
	for (const text of ['@ai_bot のあだ名', '@AI_BOT のあだ名', '@ai_bot@misskey.example のあだ名', '@ai_bot さんのあだ名', 'あなたのあだ名', '藍ちゃんのあだ名', 'AIさんのあだ名', 'ai_botさんのあだ名']) {
		assert.deepEqual(parse(text), { kind: 'ai' }, text);
	}
	assert.deepEqual(parse('@ai_bot@remote.example のあだ名'), { kind: 'other', name: 'ai_botさん' }, 'ほかのサーバー');
	assert.deepEqual(parse('@ai のあだ名'), { kind: 'other', name: 'aiさん' }, '藍のユーザー名ではない「ai」さん');
	assert.deepEqual(parse('藍のあだ名'), { kind: 'self' }, '敬称もメンションも無いものは、これまでどおり本人');
	// 藍のアカウントを渡さないときは、これまでどおり固定の名前で見る
	assert.deepEqual(parseAdanaTarget('@ai のあだ名'), { kind: 'ai' });
});

test('「あだ名はいらない」の言葉: あだ名で呼ばないで・やめて・いらない。ふつうの依頼は含まない', () => {
	const hit = text => ADANA_REFUSE_WORDS.some(word => text.includes(word));
	for (const text of ['あだ名で呼ばないで', 'あだ名やめて', 'あだ名はいらない', 'あだ名つけないで', 'あだ名を付けないで', 'あだ名は要らない', 'あだ名はもう不要です', 'あだ名で呼ぶのをやめて', 'あだ名禁止']) assert.ok(hit(text), text);
	for (const text of ['あだ名', 'あだ名つけて', 'あだ名を考えて', '田中さんのあだ名は？', '新しいあだ名', 'あだ名ちょうだい']) assert.ok(!hit(text), text);
});

test('ほかの人の名前は、メンション・MFM・リンク・ハッシュタグにならないようにして返す', () => {
	for (const text of ['[ここ](https://e.x)さんのあだ名', '?[a](https://e.x)さんのあだ名', '**太字**さんのあだ名', '<center>大</center>さんのあだ名', '$[x4.a]さんのあだ名', '#タグさんのあだ名', 'http://e.x/さんのあだ名', '~~消~~さんのあだ名', '`code`さんのあだ名']) {
		const target = parseAdanaTarget(text);
		assert.equal(target.kind, 'other', text);
		assert.ok(!/[@$<>`*~#:\\[\]()]/.test(target.name), `${text} → ${target.name}`);
	}
	assert.deepEqual(parseAdanaTarget('[ここ](https://e.x)さんのあだ名'), { kind: 'other', name: '［ここ］（https：//e.x）さん' });
	assert.deepEqual(parseAdanaTarget('田中さんのあだ名'), { kind: 'other', name: '田中さん' }, 'ふつうの名前は変わらない');
	assert.deepEqual(parseAdanaTarget('a_bさんのあだ名'), { kind: 'other', name: 'a_bさん' });
});

async function setup() {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const serifs = (await import('../built/serifs.js')).default;
	const Talk = (await import('../built/modules/talk/index.js')).default;

	const db = new loki('test.json');
	const cols = {};
	const getCollection = name => cols[name] ?? (cols[name] = db.addCollection(name));
	const subscribed = [];
	const unsubscribed = [];
	const ai = {
		moduleData: getCollection('moduleData'),
		getCollection,
		log: () => {},
		subscribeReply: (module, key, isChat, id, data) => subscribed.push({ key, isChat, id, data }),
		unsubscribeReply: (module, key) => unsubscribed.push(key),
	};
	const mod = new Talk();
	mod.init(ai);

	return { serifs, mod, subscribed, unsubscribed };
}

const stripMention = t => t.replace(/^@\w+ /, '');

const withoutAt = ({ at, ...rest }) => rest;

const message = (text, replies, love = 0) => ({
	text,
	extractedText: text,
	userId: 'u1',
	user: { username: 'alice', host: null },
	isChat: false,
	includes: words => words.some(word => text.includes(word)),
	friend: { love, name: 'テスト', updateName(name) { this.name = name; } },
	// 投稿への返信は、頭に送った人へのメンションが付く。中身を比べやすいように、記録からは外す(付くことは、別のテストで確かめる)
	reply: t => { replies.push(stripMention(t)); return Promise.resolve({ id: 'reply' + replies.length }); },
});

test('チャット: 待ち受けが期限切れなら、返事とみなさず、待ち受けをやめて普段の会話として扱う', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, subscribed, unsubscribed } = await setup();
	const replies = [];
	const msg = { ...message('はい', replies), isChat: true };
	const data = { name: '古いやつ', seen: ['古いやつ'], rerolls: 0, at: Date.now() - CHAT_REPLY_TTL - 1000 };

	assert.equal(await mod.contextHook('u1', msg, data), false);
	assert.equal(msg.friend.name, 'テスト', '呼び名は変えない');
	assert.deepEqual(replies, []);
	assert.deepEqual(unsubscribed, ['u1']);
	assert.deepEqual(subscribed, []);
});

test('チャット: 期限内でも、文の頭に返事の言葉が無ければ返事とみなさない。あれば、これまでどおり', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, unsubscribed } = await setup();
	const data = { name: '決めるやつ', seen: ['決めるやつ'], rerolls: 0, at: Date.now() - 60 * 1000 };

	const otherReplies = [];
	const other = { ...message('今日はいい天気ですね。はい、散歩します', otherReplies), isChat: true };
	assert.equal(await mod.contextHook('u1', other, data), false);
	assert.equal(other.friend.name, 'テスト');
	assert.deepEqual(unsubscribed, ['u1']);

	const yesReplies = [];
	const yes = { ...message('はい、お願いします', yesReplies), isChat: true };
	assert.deepEqual(await mod.contextHook('u1', yes, data), { reaction: '🙌' });
	assert.equal(yes.friend.name, '決めるやつ');
	assert.deepEqual(yesReplies, [serifs.core.setNameOk('決めるやつ')]);
});

test('投稿への返信なら、時間がたっていても返事とみなす(返信先がはっきりしているため)', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs } = await setup();
	const replies = [];
	const msg = message('いいね！', replies);
	const data = { name: '決めるやつ', seen: ['決めるやつ'], rerolls: 0, at: Date.now() - 24 * 60 * 60 * 1000 };

	assert.deepEqual(await mod.contextHook('u1', msg, data), { reaction: '🙌' });
	assert.equal(msg.friend.name, '決めるやつ');
	assert.deepEqual(replies, [serifs.core.setNameOk('決めるやつ')]);
});

test('引き直すと、別のあだ名を提案し、出したあだ名と回数を引き継いで待ち受ける', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, subscribed, unsubscribed } = await setup();
	const replies = [];
	const data = { name: '最初のやつ', seen: ['最初のやつ'], rerolls: 0 };

	const result = await mod.contextHook('u1', message('別のがいい', replies), data);
	await new Promise(r => setTimeout(r, 0));

	assert.deepEqual(result, { reaction: '🙌' });
	assert.deepEqual(unsubscribed, ['u1'], '古い待ち受けは解除する');
	assert.equal(replies.length, 1);
	const proposed = replies[0].match(/「(.+)」はどうでしょうか/)?.[1];
	assert.ok(proposed && proposed !== '最初のやつ', replies[0]);
	assert.equal(replies[0], serifs.core.adanaAgain(proposed, 'テスト'));
	assert.equal(subscribed.length, 1);
	assert.deepEqual(withoutAt(subscribed[0].data), { name: proposed, seen: ['最初のやつ', proposed], rerolls: 1 });
	assert.ok(Math.abs(subscribed[0].data.at - Date.now()) < 5000, '待ち受けた時刻を持つ');
	assert.equal(subscribed[0].id, 'reply1');
});

test('もう出せるあだ名がなければ、思い浮かばないと答えて、待ち受けをやめる', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, subscribed, unsubscribed } = await setup();
	const { genItemWithKeyword } = await import('../built/utils/gen-item-with-keyword.js');
	const { safeForInterpolate } = await import('../built/utils/safe-for-interpolate.js');
	const random = Math.random;
	try {
		// 乱数を固定すると、いつも同じあだ名しか出ない。それをすでに出したことにする
		Math.random = () => 0.5;
		const only = genItemWithKeyword([], Math.random, [], { maxLength: NICKNAME_MAX_LENGTH, filter: safeForInterpolate });
		const replies = [];

		const result = await mod.contextHook('u1', message('別の', replies), { name: only, seen: [only], rerolls: 4 });

		assert.deepEqual(result, { reaction: 'confused' });
		assert.deepEqual(replies, [serifs.core.adana('', 'テスト')]);
		assert.deepEqual(unsubscribed, ['u1']);
		assert.deepEqual(subscribed, []);
	} finally {
		Math.random = random;
	}
});

test('「はい」で決め、「いいえ」で断り、「やだ、別の」は引き直し。関係ない返事は待ち受けをやめる', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, subscribed, unsubscribed } = await setup();
	const data = { name: '決めるやつ', seen: ['決めるやつ'], rerolls: 2 };

	const yes = [];
	const yesMsg = message('はい', yes);
	assert.deepEqual(await mod.contextHook('u1', yesMsg, data), { reaction: '🙌' });
	assert.equal(yesMsg.friend.name, '決めるやつ');
	assert.deepEqual(yes, [serifs.core.setNameOk('決めるやつ')]);

	const no = [];
	const noMsg = message('ううん', no);
	assert.deepEqual(await mod.contextHook('u1', noMsg, data), { reaction: '🙌' });
	assert.equal(noMsg.friend.name, 'テスト', '呼び名は変えない');
	assert.deepEqual(no, [serifs.core.adanaNo('テスト')]);

	const other = [];
	assert.equal(await mod.contextHook('u1', message('こんにちは', other), data), false);
	assert.deepEqual(other, []);

	const both = [];
	await mod.contextHook('u1', message('やだ、別のがいい', both), data);
	await new Promise(r => setTimeout(r, 0));
	assert.match(both[0], /はどうでしょうか/);
	assert.equal(subscribed.at(-1).data.rerolls, 3, '引き直した回数は引き継ぐ');
	assert.equal(unsubscribed.length, 4);
});

test('以前の形(name だけ)の待ち受けでも、引き直せる', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, subscribed } = await setup();
	const replies = [];
	await mod.contextHook('u1', message('もう一回', replies), { name: '前のやつ' });
	await new Promise(r => setTimeout(r, 0));
	assert.deepEqual(subscribed[0].data.seen[0], '前のやつ');
	assert.equal(subscribed[0].data.rerolls, 1);
	assert.notEqual(subscribed[0].data.name, '前のやつ');
});

test('ほかの人のあだ名は、その人のあだ名として提案し、誰のものかを持って待ち受ける', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, subscribed } = await setup();
	const replies = [];
	const msg = message('@bob@misskey.example のあだ名考えて', replies);

	assert.deepEqual(mod.adana(msg), { reaction: '🙌' });
	await new Promise(r => setTimeout(r, 0));

	const proposed = replies[0].match(/「(.+)」とかいかがでしょうか/)?.[1];
	assert.ok(proposed, replies[0]);
	assert.equal(replies[0], serifs.core.adanaOther('bobさん', proposed));
	assert.ok(!replies[0].includes('テスト'), '送った本人の呼び名では呼ばない');
	assert.ok(!replies[0].includes('@'), 'メンションを書かない');
	assert.deepEqual(withoutAt(subscribed[0].data), { name: proposed, seen: [proposed], rerolls: 0, target: 'bobさん' });
});

test('ほかの人のあだ名に「はい」と言われても、送った本人の呼び名は変えない。引き直しでは誰のものかを引き継ぐ', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, subscribed } = await setup();
	const data = { name: '決めるやつ', seen: ['決めるやつ'], rerolls: 0, target: '田中' };

	const yes = [];
	const yesMsg = message('はい', yes);
	assert.deepEqual(await mod.contextHook('u1', yesMsg, data), { reaction: '🙌' });
	assert.equal(yesMsg.friend.name, 'テスト', '呼び名は変えない');
	assert.deepEqual(yes, [serifs.core.adanaOtherOk('田中')]);

	const no = [];
	const noMsg = message('いいえ', no);
	await mod.contextHook('u1', noMsg, data);
	assert.equal(noMsg.friend.name, 'テスト');
	assert.deepEqual(no, [serifs.core.adanaOtherNo('田中')]);

	const again = [];
	await mod.contextHook('u1', message('別のがいい', again), data);
	await new Promise(r => setTimeout(r, 0));
	const proposed = subscribed[0].data.name;
	assert.equal(again[0], serifs.core.adanaOtherAgain('田中', proposed));
	assert.deepEqual(withoutAt(subscribed[0].data), { name: proposed, seen: ['決めるやつ', proposed], rerolls: 1, target: '田中' });
});

test('自分のあだ名(一人称)は、これまでどおり本人の呼び名として聞く', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, subscribed } = await setup();
	const replies = [];
	mod.adana(message('わたしのあだ名考えて', replies));
	await new Promise(r => setTimeout(r, 0));
	assert.match(replies[0], /^テスト、「.+」とお呼びしてもいいですか？$/);
	assert.equal(subscribed[0].data.target, undefined);
});

test('藍のあだ名は、親愛度に応じてやんわり断り、待ち受けない', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, subscribed } = await setup();
	for (const [love, serif] of [[0, serifs.core.adanaForAi.normal], [5, serifs.core.adanaForAi.love('テスト')], [-3, [serifs.core.adanaForAi.hate]]]) {
		const replies = [];
		assert.deepEqual(mod.adana(message('藍ちゃんのあだ名は？', replies, love)), { reaction: 'confused' });
		assert.ok(serif.includes(replies[0]), `${love}: ${replies[0]}`);
	}
	assert.deepEqual(subscribed, []);
});

test('マスターのあだ名を使わない設定でも、マスターの名前は、送った本人のあだ名にしない', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, subscribed } = await setup();
	const config = (await import('../built/config.js')).default;
	const saved = { ...config };
	try {
		Object.assign(config, { master: 'boss', masterNicknameNames: ['マスター'], masterNicknameNotify: 'off', masterNicknameUpdateName: false });
		const replies = [];
		const msg = { ...message('マスターのあだ名考えて', replies), user: { username: 'alice', host: null } };
		mod.adana(msg);
		await new Promise(r => setTimeout(r, 0));
		assert.match(replies[0], /^マスターのあだ名は、「.+」とかいかがでしょうか？$/);
		assert.equal(subscribed[0].data.target, 'マスター', '送った本人の呼び名は変えない');

		const own = [];
		mod.adana({ ...message('マスターのあだ名考えて', own), user: { username: 'boss', host: null } });
		await new Promise(r => setTimeout(r, 0));
		assert.match(own[0], /^テスト、「.+」とお呼びしてもいいですか？$/, 'マスター本人が言ったときは、本人のあだ名');
	} finally {
		for (const key of Object.keys(config)) delete config[key];
		Object.assign(config, saved);
	}
});

test('自分へのメンションは、本人のあだ名として聞き、呼び名は変えない対象(target)にしない', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, subscribed } = await setup();
	const replies = [];
	mod.adana(message('@alice のあだ名考えて', replies));
	await new Promise(r => setTimeout(r, 0));
	assert.match(replies[0], /^テスト、「.+」とお呼びしてもいいですか？$/);
	assert.equal(subscribed[0].data.target, undefined);
});

test('藍のあだ名: 藍のユーザー名へのメンションを、藍の本当のアカウントで見分ける', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, subscribed } = await setup();
	mod.ai.account = { username: 'ai_bot' };
	const real = [];
	assert.deepEqual(mod.adana(message('@ai_bot のあだ名は？', real)), { reaction: 'confused' });
	assert.equal(subscribed.length, 0);

	const other = [];
	mod.adana(message('@ai のあだ名は？', other));
	await new Promise(r => setTimeout(r, 0));
	assert.match(other[0], /^aiさんのあだ名は、「.+」とかいかがでしょうか？$/, '別の人の ai さんは、ほかの人');
	assert.equal(subscribed[0].data.target, 'aiさん');
});

test('「あだ名で呼ばないで」には、あだ名を提案せず、待ち受けもしない', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, serifs, subscribed } = await setup();
	const replies = [];
	const msg = message('あだ名で呼ばないで', replies);
	msg.includes = words => words.some(word => msg.text.includes(word));
	assert.deepEqual(mod.adana(msg), { reaction: '🙌' });
	await new Promise(r => setTimeout(r, 0));
	assert.deepEqual(replies, [serifs.core.adanaStop('テスト')]);
	assert.equal(replies[0], 'わかりました、あだ名はやめて、これからもテストとお呼びしますね！');
	assert.deepEqual(subscribed, []);
	assert.equal(msg.friend.name, 'テスト', '呼び名は変えない');

	const noName = [];
	const msg2 = { ...message('田中さんのあだ名やめて', noName), friend: { love: 0, name: null } };
	msg2.includes = words => words.some(word => msg2.text.includes(word));
	mod.adana(msg2);
	assert.deepEqual(noName, ['わかりました、あだ名はやめておきますね！'], 'ほかの人の話でも提案しない');
});

test('提案の返信に失敗しても、未処理のエラーにしない(待ち受けもしない)', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod, subscribed } = await setup();
	const unhandled = [];
	const onUnhandled = err => unhandled.push(err);
	process.on('unhandledRejection', onUnhandled);
	try {
		for (const text of ['あだ名', '田中さんのあだ名']) {
			const msg = message(text, []);
			msg.reply = async () => { throw new Error('reply failed'); };
			mod.adana(msg);
		}
		const reroll = message('別の', []);
		reroll.reply = async () => { throw new Error('reply failed'); };
		await mod.contextHook('u1', reroll, { name: '前のやつ', seen: ['前のやつ'], rerolls: 0 });
		await new Promise(r => setTimeout(r, 10));
		assert.deepEqual(unhandled, []);
		assert.deepEqual(subscribed, []);
	} finally { process.off('unhandledRejection', onUnhandled); }
});

test('あだ名の返信は、投稿なら頭に送った人へのメンションを付け、チャットには付けない', { skip: !hasConfig && 'config.json がない' }, async () => {
	const { mod } = await setup();
	const raw = [];
	const mk = isChat => ({ ...message('あだ名で呼ばないで', []), isChat, reply: t => { raw.push(t); return Promise.resolve({ id: 'r' }); } });

	mod.adana(mk(false));
	mod.adana({ ...mk(false), user: { username: 'bob', host: 'remote.example' } });
	mod.adana(mk(true));
	await new Promise(r => setTimeout(r, 0));

	const body = 'わかりました、あだ名はやめて、これからもテストとお呼びしますね！';
	assert.deepEqual(raw, [`@alice ${body}`, `@bob@remote.example ${body}`, body]);
});
