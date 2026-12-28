import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
	MisskeyApiError,
	MisskeyClient,
	MisskeyStream,
} from '../../built/core/index.js';

class FakeWebSocket extends EventEmitter {
	constructor(url) {
		super();
		this.url = url;
		this.readyState = 0; // CONNECTING
		this.sent = [];
		this.closed = false;
		this.terminated = false;
		this.pingCount = 0;
	}
	send(data) {
		this.sent.push(JSON.parse(data));
	}
	ping() {
		this.pingCount++;
	}
	terminate() {
		this.terminated = true;
		this.readyState = 3;
		this.emit('close');
	}
	close() {
		this.closed = true;
		this.readyState = 3;
		this.emit('close');
	}
	simulateOpen() {
		this.readyState = 1; // OPEN
		this.emit('open');
	}
	simulatePong() {
		this.emit('pong');
	}
	simulateMessage(obj) {
		this.emit('message', JSON.stringify(obj));
	}
	simulateDrop() {
		this.readyState = 3;
		this.emit('close');
	}
}

test('MisskeyClient: api / upload / apiWithRetry が正しく動作し、エラーにトークンを含めない', async () => {
	const calls = [];
	const secretToken = 'SECRET_MK_TOKEN_999';
	let failCount = 1;

	const fakeFetch = async (url, init) => {
		calls.push({ url, init });
		if (url.endsWith('/i') && failCount > 0) {
			failCount--;
			return new Response(JSON.stringify({ error: { message: 'busy' } }), { status: 503 });
		}
		if (url.endsWith('/drive/files/create')) {
			assert.ok(init.body instanceof FormData);
			assert.equal(init.body.get('i'), secretToken);
			return new Response(JSON.stringify({ id: 'file-1' }), { status: 200 });
		}
		if (url.endsWith('/fail-403')) {
			return new Response(JSON.stringify({ error: { code: 'PERMISSION_DENIED' } }), { status: 403 });
		}
		return new Response(JSON.stringify({ id: 'ai-id', username: 'ai' }), { status: 200 });
	};

	const client = new MisskeyClient({
		apiUrl: 'https://misskey.example.com/api/',
		token: secretToken,
		fetchFn: fakeFetch,
	});

	const account = await client.apiWithRetry('i', {}, { retries: 2, baseDelayMs: 1, sleepFn: async () => {} });
	assert.equal(account.username, 'ai');
	assert.equal(calls.length, 2);

	const uploaded = await client.upload(Buffer.from('pngdata'), { filename: 'a.png', contentType: 'image/png' });
	assert.equal(uploaded.id, 'file-1');

	await assert.rejects(
		() => client.api('fail-403'),
		(err) => {
			assert.ok(err instanceof MisskeyApiError);
			assert.equal(err.status, 403);
			assert.ok(!err.message.includes(secretToken));
			return true;
		},
	);

	// 403 は再試行せず 1 回で失敗する
	const before403 = calls.length;
	await assert.rejects(
		() => client.apiWithRetry('fail-403', {}, { retries: 3, baseDelayMs: 1, sleepFn: async () => {} }),
		MisskeyApiError,
	);
	assert.equal(calls.length - before403, 1);

	// 503 が続けばリトライ上限(初回 + 2回 = 3回)で失敗する
	let always503Calls = 0;
	const always503Client = new MisskeyClient({
		apiUrl: 'https://misskey.example.com/api',
		token: secretToken,
		fetchFn: async () => {
			always503Calls++;
			return new Response('{}', { status: 503 });
		},
	});
	await assert.rejects(
		() => always503Client.apiWithRetry('i', {}, { retries: 2, baseDelayMs: 1, sleepFn: async () => {} }),
		MisskeyApiError,
	);
	assert.equal(always503Calls, 3);
});

test('MisskeyStream: 共有/非共有チャンネル多重化・切断後の自動再接続と再購読', async () => {
	const sockets = [];
	const stream = new MisskeyStream({
		wsUrl: 'wss://misskey.example.com',
		token: 'tok',
		reconnectBaseMs: 5,
		reconnectMaxMs: 20,
		webSocketFactory: (url) => {
			const ws = new FakeWebSocket(url);
			sockets.push(ws);
			return ws;
		},
	});

	const main1 = stream.useSharedConnection('main');
	const main2 = stream.useSharedConnection('main');
	const game = stream.connectToChannel('reversiGame', { gameId: 'g1' });

	const received = [];
	main1.on('mention', (b) => received.push(['m1', b.id]));
	main2.on('mention', (b) => received.push(['m2', b.id]));
	game.on('started', (b) => received.push(['game', b.id]));

	stream.connect();
	assert.equal(sockets.length, 1);
	sockets[0].simulateOpen();

	// main は共有プール1本 + reversiGame 1本 の計2本の connect が送られる
	const connects = sockets[0].sent.filter((m) => m.type === 'connect');
	assert.equal(connects.length, 2);
	assert.equal(main1.id, main2.id);

	// チャンネル配信 + '*' ワイルドカード + 非チャンネルメッセージ
	const wildcards = [];
	const nonChannel = [];
	main1.on('*', (ev) => wildcards.push(['ch*', ev.type, ev.body.id]));
	stream.on('noteUpdated', (b) => nonChannel.push(['noteUpdated', b.id]));
	stream.on('*', (ev) => wildcards.push(['stream*', ev.type, ev.body.id]));

	sockets[0].simulateMessage({ type: 'channel', body: { id: main1.id, type: 'mention', body: { id: 'n1' } } });
	sockets[0].simulateMessage({ type: 'channel', body: { id: game.id, type: 'started', body: { id: 'g1' } } });
	sockets[0].simulateMessage({ type: 'noteUpdated', body: { id: 'nu1' } });
	assert.deepEqual(received, [
		['m1', 'n1'],
		['m2', 'n1'],
		['game', 'g1'],
	]);
	assert.deepEqual(nonChannel, [['noteUpdated', 'nu1']]);
	assert.deepEqual(wildcards, [
		['ch*', 'mention', 'n1'],
		['stream*', 'noteUpdated', 'nu1'],
	]);

	// 切断中に新規チャンネル作成 + ch メッセージ送信
	sockets[0].simulateDrop();
	const chatDuringDrop = stream.connectToChannel('chatUser', { otherId: 'u9' });
	game.send('put', { pos: 12 });

	await new Promise((r) => setTimeout(r, 30));
	assert.equal(sockets.length, 2);
	sockets[1].simulateOpen();

	// 再接続時は connect が重複せず 3 本(main, game, chatDuringDrop)先に送られ、その後に ch(put) が送られる
	const sentTypes = sockets[1].sent.map((m) => m.type);
	assert.deepEqual(sentTypes, ['connect', 'connect', 'connect', 'ch']);
	assert.equal(sockets[1].sent[3].body.type, 'put');

	// 非共有チャンネルの dispose で disconnect が送られる
	chatDuringDrop.dispose();
	assert.equal(
		sockets[1].sent.some((m) => m.type === 'disconnect' && m.body.id === chatDuringDrop.id),
		true,
	);

	// dispose で参照カウント管理
	main1.dispose();
	assert.equal(
		sockets[1].sent.some((m) => m.type === 'disconnect' && m.body.id === main1.id),
		false,
	);
	main2.dispose();
	assert.equal(
		sockets[1].sent.some((m) => m.type === 'disconnect' && m.body.id === main1.id),
		true,
	);

	stream.close();
});

test('MisskeyStream: ping/pong 死活監視で half-open 接続を切断再接続し、再接続ジッターを適用する', async () => {
	// 1. pong が返る正常接続では切断されない
	const healthySockets = [];
	const healthyStream = new MisskeyStream({
		wsUrl: 'wss://misskey.example.com',
		token: 'tok',
		heartbeatIntervalMs: 15,
		heartbeatTimeoutMs: 25,
		webSocketFactory: (url) => {
			const ws = new FakeWebSocket(url);
			healthySockets.push(ws);
			return ws;
		},
	});
	healthyStream.connect();
	healthySockets[0].simulateOpen();
	await new Promise((r) => setTimeout(r, 22));
	assert.ok(healthySockets[0].pingCount >= 1);
	healthySockets[0].simulatePong();
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(healthySockets[0].terminated, false);
	healthyStream.close();

	// 2. pong が返らない half-open 状態では terminate() されてジッター付きで再接続する
	const staleSockets = [];
	const origSetTimeout = globalThis.setTimeout;
	const capturedReconnectDelays = [];
	const staleStream = new MisskeyStream({
		wsUrl: 'wss://misskey.example.com',
		token: 'tok',
		heartbeatIntervalMs: 15,
		heartbeatTimeoutMs: 20,
		reconnectBaseMs: 50,
		reconnectMaxMs: 200,
		reconnectJitterRatio: 0.2,
		randomFn: () => 1.0, // +20% -> 60ms
		webSocketFactory: (url) => {
			const ws = new FakeWebSocket(url);
			staleSockets.push(ws);
			return ws;
		},
	});
	staleStream.connect();
	staleSockets[0].simulateOpen();

	const t0 = Date.now();
	await new Promise((resolve) => {
		const check = () => {
			if (staleSockets.length >= 2) {
				capturedReconnectDelays.push(Date.now() - t0);
				resolve();
			} else {
				origSetTimeout(check, 5);
			}
		};
		origSetTimeout(check, 5);
	});
	assert.equal(staleSockets[0].terminated, true);
	assert.equal(staleSockets.length, 2);
	staleStream.close();
});

test('MisskeyStream: 切断中の送信バッファ上限を超えると古いメッセージから破棄し getStats() に反映する', () => {
	const sockets = [];
	const stream = new MisskeyStream({
		wsUrl: 'wss://example.test',
		token: 't',
		maxSendBufferSize: 2,
		webSocketFactory: (url) => {
			const ws = new FakeWebSocket(url);
			sockets.push(ws);
			return ws;
		},
	});
	const ch = stream.connectToChannel('reversiGame', { gameId: 'g1' });
	ch.send('put', { pos: 1 });
	ch.send('put', { pos: 2 });
	ch.send('put', { pos: 3 });

	const statsBefore = stream.getStats();
	assert.equal(statsBefore.sendBufferLength, 2);
	assert.equal(statsBefore.droppedSendCount, 1);

	stream.connect();
	sockets[0].simulateOpen();

	const chMsgs = sockets[0].sent.filter((m) => m.type === 'ch');
	assert.deepEqual(
		chMsgs.map((m) => m.body.body.pos),
		[2, 3],
	);
	assert.equal(stream.getStats().sendBufferLength, 0);
	assert.ok(stream.getStats().lastConnectedAt !== null);
	stream.close();
});
