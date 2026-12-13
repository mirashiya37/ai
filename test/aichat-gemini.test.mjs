// aichat: Gemini モデル解決とローカルユーザー限定判定
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
	DEFAULT_GEMINI_MODEL,
	DEFAULT_GEMINI_PRO_MODEL,
	normalizeGeminiModel,
	resolveGeminiModel,
	buildGeminiApiUrl,
	isLocalUser,
} from '../built/modules/aichat/gemini-model.js';

const ROOT = new URL('..', import.meta.url).pathname;
const hasConfig = existsSync(ROOT + 'config.json');

test('resolveGeminiModel は既定値と config 上書きを正しく返す', () => {
	assert.equal(resolveGeminiModel({ variant: 'default' }), DEFAULT_GEMINI_MODEL);
	assert.equal(resolveGeminiModel({ variant: 'flash' }), DEFAULT_GEMINI_MODEL);
	assert.equal(resolveGeminiModel({ variant: 'pro' }), DEFAULT_GEMINI_PRO_MODEL);

	assert.equal(
		resolveGeminiModel({ variant: 'default', configModel: 'gemini-custom-lite', configProModel: 'gemini-custom-pro' }),
		'gemini-custom-lite'
	);
	assert.equal(
		resolveGeminiModel({ variant: 'flash', configModel: 'gemini-custom-lite', configProModel: 'gemini-custom-pro' }),
		'gemini-custom-lite'
	);
	assert.equal(
		resolveGeminiModel({ variant: 'pro', configModel: 'gemini-custom-lite', configProModel: 'gemini-custom-pro' }),
		'gemini-custom-pro'
	);
});

test('normalizeGeminiModel は空文字や不正な文字を既定値に戻す', () => {
	assert.equal(normalizeGeminiModel('  gemini-3.5-flash-lite  ', DEFAULT_GEMINI_MODEL), 'gemini-3.5-flash-lite');
	assert.equal(normalizeGeminiModel('', DEFAULT_GEMINI_MODEL), DEFAULT_GEMINI_MODEL);
	assert.equal(normalizeGeminiModel('   ', DEFAULT_GEMINI_MODEL), DEFAULT_GEMINI_MODEL);
	assert.equal(normalizeGeminiModel('gemini/evil?key=1', DEFAULT_GEMINI_MODEL), DEFAULT_GEMINI_MODEL);
	assert.equal(normalizeGeminiModel(undefined, DEFAULT_GEMINI_PRO_MODEL), DEFAULT_GEMINI_PRO_MODEL);
});

test('buildGeminiApiUrl は正しい generateContent URL を組み立てる', () => {
	assert.equal(
		buildGeminiApiUrl('gemini-3.5-flash-lite'),
		'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent'
	);
	assert.equal(
		buildGeminiApiUrl('bad/model'),
		`https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent`
	);
});

test('isLocalUser はローカルユーザーのみ true を返す', () => {
	assert.equal(isLocalUser({ host: null }), true);
	assert.equal(isLocalUser({}), true);
	assert.equal(isLocalUser({ host: 'remote.example' }), false);
	assert.equal(isLocalUser({ host: '' }), false);
	assert.equal(isLocalUser(null), false);
	assert.equal(isLocalUser(undefined), false);
});

test('AiChat モジュールは aichatLocalOnly が true のときリモートユーザーのコマンドを断る', { skip: !hasConfig && 'config.json がない' }, async () => {
	const require = createRequire(ROOT);
	const loki = require('lokijs');
	const config = (await import('../built/config.js')).default;
	const serifs = (await import('../built/serifs.js')).default;
	const AiChat = (await import('../built/modules/aichat/index.js')).default;

	const origLocalOnly = config.aichatLocalOnly;
	const origApiKey = config.geminiProApiKey;
	const origRandom = config.aichatRandomTalkEnabled;

	try {
		config.aichatLocalOnly = undefined;
		config.geminiProApiKey = undefined;
		config.aichatRandomTalkEnabled = false;

		const db = new loki('aichat-test.json');
		const cols = {};
		const getCollection = (name, opts) => cols[name] ?? (cols[name] = db.addCollection(name, opts));
		const ai = {
			moduleData: getCollection('moduleData'),
			getCollection,
			log: () => {},
			api: async () => [],
			lookupFriend: () => null,
			subscribeReply: () => {},
			unsubscribeReply: () => {},
			setTimeoutWithPersistence: () => {},
		};

		const mod = new AiChat();
		mod.init(ai);
		const hooks = mod.install();

		const remoteMsg = {
			id: 'note-remote-1',
			userId: 'u-remote',
			user: { username: 'alice', host: 'remote.example' },
			text: '@ai aichat こんにちは',
			extractedText: 'aichat こんにちは',
			includes: words => words.some(w => '@ai aichat こんにちは'.includes(w)),
			reply: async () => {},
		};

		// 既定(未設定 = false)ではリモートユーザーもローカルチェックを通過する
		const defaultRemoteReplies = [];
		await hooks.mentionHook({
			...remoteMsg,
			reply: async text => { defaultRemoteReplies.push(text); },
		});
		assert.deepEqual(defaultRemoteReplies, [serifs.aichat.nothing('gemini')]);

		// aichatLocalOnly = true のとき、リモートユーザーの mentionHook は localOnly で断り true を返す
		config.aichatLocalOnly = true;
		const remoteReplies = [];
		const resRemote = await hooks.mentionHook({
			...remoteMsg,
			id: 'note-remote-2',
			reply: async text => { remoteReplies.push(text); },
		});
		assert.equal(resRemote, true);
		assert.deepEqual(remoteReplies, [serifs.aichat.localOnly]);

		// ローカルユーザーは aichatLocalOnly = true でも通過する(APIキー未設定なので nothing になる)
		const localReplies = [];
		const localMsg = {
			id: 'note-local-1',
			userId: 'u-local',
			user: { username: 'bob', host: null },
			text: '@ai aichat こんにちは',
			extractedText: 'aichat こんにちは',
			includes: words => words.some(w => '@ai aichat こんにちは'.includes(w)),
			reply: async text => { localReplies.push(text); },
		};
		await hooks.mentionHook(localMsg);
		assert.deepEqual(localReplies, [serifs.aichat.nothing('gemini')]);

		// contextHook にリモートユーザーが割り込んだ場合、履歴を消さずに断る
		const histCol = getCollection('aichatHist');
		histCol.insertOne({
			postId: 'reply-local-1',
			createdAt: Date.now(),
			type: 'gemini',
			fromMention: true,
			history: [{ role: 'user', content: 'hi' }],
		});
		ai.api = async endpoint => endpoint === 'notes/conversation' ? [{ id: 'reply-local-1' }] : [];
		let unsubscribed = false;
		ai.unsubscribeReply = () => { unsubscribed = true; };

		const ctxReplies = [];
		const resCtx = await hooks.contextHook('reply-local-1', {
			id: 'note-remote-3',
			userId: 'u-remote',
			user: { username: 'alice', host: 'remote.example' },
			text: '割り込み',
			extractedText: '割り込み',
			includes: () => false,
			reply: async text => { ctxReplies.push(text); },
		});
		assert.equal(resCtx, true);
		assert.deepEqual(ctxReplies, [serifs.aichat.localOnly]);
		assert.equal(unsubscribed, false);
		assert.ok(histCol.findOne({ postId: 'reply-local-1' }) != null);
	} finally {
		config.aichatLocalOnly = origLocalOnly;
		config.geminiProApiKey = origApiKey;
		config.aichatRandomTalkEnabled = origRandom;
	}
});
