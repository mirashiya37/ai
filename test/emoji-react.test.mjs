// リアクション: 存在するカスタム絵文字の判定(src/modules/emoji-react)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	buildEmojiIndex,
	extractCustomEmojiNames,
	pickCustomEmojiReaction,
} from '../built/modules/emoji-react/custom-emoji.js';

test('buildEmojiIndex: 有効な絵文字名だけを登録し、不正な要素は無視する', () => {
	const index = buildEmojiIndex([
		{ name: 'meow_sushi' },
		{ name: 'Meow_Pizza' },
		{ name: '' },
		{ name: 123 },
		{},
		null,
	]);
	assert.equal(index.exact.size, 2);
	assert.equal(index.lower.get('meow_sushi'), 'meow_sushi');
	assert.equal(index.lower.get('meow_pizza'), 'Meow_Pizza');
});

test('extractCustomEmojiNames: MFM の絵文字コードだけを抜き出す', () => {
	assert.deepEqual(extractCustomEmojiNames(':meow_sushi:'), ['meow_sushi']);
	assert.deepEqual(extractCustomEmojiNames('あ:Meow_Sushi:い'), ['Meow_Sushi']);
	assert.deepEqual(extractCustomEmojiNames('$[tada :meow_sushi:]'), ['meow_sushi']);
	assert.deepEqual(extractCustomEmojiNames('https://example.com/:meow_sushi:'), []);
	assert.deepEqual(extractCustomEmojiNames('`:meow_sushi:`'), []);
	assert.deepEqual(extractCustomEmojiNames('<plain>:meow_sushi:</plain>'), []);
	assert.deepEqual(extractCustomEmojiNames('12:34:56'), []);
	assert.deepEqual(extractCustomEmojiNames('foo:meow_sushi:bar'), []);
	assert.deepEqual(extractCustomEmojiNames(':meow_sushi@example.com:'), []);
});

test('pickCustomEmojiReaction: 存在するショートコードに大文字小文字を無視して一致し、サーバ登録名で返す', () => {
	const index = buildEmojiIndex([{ name: 'meow_sushi' }, { name: 'Meow_Pizza' }]);

	assert.deepEqual(pickCustomEmojiReaction(':meow_sushi:', index), {
		kind: 'single',
		reaction: ':meow_sushi:',
	});
	assert.deepEqual(pickCustomEmojiReaction(':MEOW_SUSHI:', index), {
		kind: 'single',
		reaction: ':meow_sushi:',
	});
	assert.deepEqual(pickCustomEmojiReaction(':meow_pizza:', index), {
		kind: 'single',
		reaction: ':Meow_Pizza:',
	});
});

test('pickCustomEmojiReaction: 大文字小文字違いの同じ絵文字が複数あっても 1 種類として扱う', () => {
	const index = buildEmojiIndex([{ name: 'meow_sushi' }]);

	assert.deepEqual(pickCustomEmojiReaction(':MEOW_SUSHI: :meow_sushi:', index), {
		kind: 'single',
		reaction: ':meow_sushi:',
	});
});

test('pickCustomEmojiReaction: 大文字小文字違いの両方が登録されていれば完全一致を優先する', () => {
	const index = buildEmojiIndex([{ name: 'foo' }, { name: 'Foo' }]);

	assert.deepEqual(pickCustomEmojiReaction(':Foo:', index), {
		kind: 'single',
		reaction: ':Foo:',
	});
	assert.deepEqual(pickCustomEmojiReaction(':foo:', index), {
		kind: 'single',
		reaction: ':foo:',
	});
});

test('pickCustomEmojiReaction: 存在しないショートコードは無視する', () => {
	const index = buildEmojiIndex([{ name: 'meow_sushi' }]);

	assert.deepEqual(pickCustomEmojiReaction(':unknown:', index), { kind: 'none' });
	assert.deepEqual(pickCustomEmojiReaction(':meow_sushi: :unknown:', index), {
		kind: 'single',
		reaction: ':meow_sushi:',
	});
});

test('pickCustomEmojiReaction: 存在するカスタム絵文字が 2 種類以上なら multiple を返す', () => {
	const index = buildEmojiIndex([{ name: 'meow_sushi' }, { name: 'meow_pizza' }]);

	assert.deepEqual(pickCustomEmojiReaction(':meow_sushi: :meow_pizza:', index), {
		kind: 'multiple',
	});
});

test('pickCustomEmojiReaction: 一覧未取得(null)のときは安全側に倒して none を返す', () => {
	assert.deepEqual(pickCustomEmojiReaction(':meow_sushi:', null), { kind: 'none' });
});

async function setupModule({ emojisResponses = [{ emojis: [{ name: 'meow_sushi' }, { name: 'meow_pizza' }] }] } = {}) {
	const EmojiReact = (await import('../built/modules/emoji-react/index.js')).default;
	let noteHandler = null;
	const scheduled = [];
	const reactions = [];
	let emojisCallCount = 0;

	const ai = {
		moduleData: {
			findOne: () => null,
			insertOne: () => {},
			update: () => {},
		},
		connection: {
			useSharedConnection: () => ({
				on: (event, fn) => {
					if (event === 'note') noteHandler = fn;
				},
			}),
		},
		log: () => {},
		api: async (endpoint, param) => {
			if (endpoint === 'emojis') {
				const res = emojisResponses[Math.min(emojisCallCount, emojisResponses.length - 1)];
				emojisCallCount++;
				if (res instanceof Error) throw res;
				return res;
			}
			if (endpoint === 'notes/reactions/create') {
				reactions.push(param);
				return {};
			}
			throw new Error(`unexpected endpoint: ${endpoint}`);
		},
	};

	const mod = new EmojiReact();
	mod.init(ai);

	const withCapturedTimeout = async fn => {
		const realSetTimeout = globalThis.setTimeout;
		globalThis.setTimeout = (cb, ms) => {
			scheduled.push({ cb, ms });
			return { unref() {} };
		};
		try {
			await fn();
		} finally {
			globalThis.setTimeout = realSetTimeout;
		}
	};

	await withCapturedTimeout(async () => {
		mod.install();
		await new Promise(resolve => setImmediate(resolve));
	});

	return {
		mod,
		reactions,
		scheduled,
		triggerNote: text => noteHandler({
			id: 'note-1',
			userId: 'user-1',
			reply: null,
			cw: null,
			text,
		}),
		triggerRefresh: async () => {
			const next = scheduled.at(-1);
			await withCapturedTimeout(async () => {
				await next.cb();
			});
		},
	};
}

test('EmojiReact: 存在するカスタム絵文字には大文字小文字を無視して反応する', async t => {
	const { reactions, scheduled, triggerNote } = await setupModule();
	assert.equal(scheduled.at(-1)?.ms, 1000 * 60 * 30);
	t.mock.timers.enable({ apis: ['setTimeout'] });

	const p = triggerNote(':MEOW_SUSHI:');
	t.mock.timers.tick(1500);
	await p;

	assert.deepEqual(reactions, [{ noteId: 'note-1', reaction: ':meow_sushi:' }]);
});

test('EmojiReact: 存在しないショートコードだけなら反応せず、Unicode 絵文字や語句へフォールバックする', async t => {
	const { reactions, triggerNote } = await setupModule();
	t.mock.timers.enable({ apis: ['setTimeout'] });

	const p1 = triggerNote(':not_exists:');
	t.mock.timers.tick(1500);
	await p1;
	assert.deepEqual(reactions, []);

	const p2 = triggerNote(':not_exists: 🍮');
	t.mock.timers.tick(1500);
	await p2;
	assert.deepEqual(reactions, [{ noteId: 'note-1', reaction: '🍮' }]);

	const p3 = triggerNote(':not_exists: ぷりん');
	t.mock.timers.tick(1500);
	await p3;
	assert.deepEqual(reactions, [
		{ noteId: 'note-1', reaction: '🍮' },
		{ noteId: 'note-1', reaction: '🍮' },
	]);
});

test('EmojiReact: 存在するカスタム絵文字が複数種類あるときはキャンセルし、後続へ進まない', async t => {
	const { reactions, triggerNote } = await setupModule();
	t.mock.timers.enable({ apis: ['setTimeout'] });

	const p = triggerNote(':meow_sushi: :meow_pizza: ぷりん');
	t.mock.timers.tick(1500);
	await p;

	assert.deepEqual(reactions, []);
});

test('EmojiReact: 初回の emojis API 取得に失敗したときは安全側で反応せず、1分後の再試行で成功したら反応する', async t => {
	const { reactions, scheduled, triggerNote, triggerRefresh } = await setupModule({
		emojisResponses: [
			new Error('network error'),
			{ emojis: [{ name: 'meow_smile' }] },
		],
	});
	assert.equal(scheduled.at(-1)?.ms, 1000 * 60);

	t.mock.timers.enable({ apis: ['setTimeout'] });

	const p1 = triggerNote(':meow_smile:');
	t.mock.timers.tick(1500);
	await p1;
	assert.deepEqual(reactions, []);

	// 通常絵文字への反応は動く
	const p2 = triggerNote(':meow_smile: 🍮');
	t.mock.timers.tick(1500);
	await p2;
	assert.deepEqual(reactions, [{ noteId: 'note-1', reaction: '🍮' }]);

	// 再試行に成功すると、以降は30分間隔になりカスタム絵文字にも反応する
	t.mock.timers.reset();
	await triggerRefresh();
	assert.equal(scheduled.at(-1)?.ms, 1000 * 60 * 30);

	t.mock.timers.enable({ apis: ['setTimeout'] });
	const p3 = triggerNote(':MEOW_SMILE:');
	t.mock.timers.tick(1500);
	await p3;
	assert.deepEqual(reactions, [
		{ noteId: 'note-1', reaction: '🍮' },
		{ noteId: 'note-1', reaction: ':meow_smile:' },
	]);
});

test('EmojiReact: 定期更新の emojis API が失敗しても前回のキャッシュを維持する', async t => {
	const { reactions, scheduled, triggerNote, triggerRefresh } = await setupModule({
		emojisResponses: [
			{ emojis: [{ name: 'meow_sushi' }] },
			new Error('temporary error'),
		],
	});
	await triggerRefresh();
	assert.equal(scheduled.at(-1)?.ms, 1000 * 60 * 30);

	t.mock.timers.enable({ apis: ['setTimeout'] });
	const p = triggerNote(':meow_sushi:');
	t.mock.timers.tick(1500);
	await p;

	assert.deepEqual(reactions, [{ noteId: 'note-1', reaction: ':meow_sushi:' }]);
});
