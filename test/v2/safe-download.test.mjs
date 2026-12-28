import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {
	downloadBuffer,
	url2base64,
	url2json,
} from '../../built/builtin/runtime/index.js';

function startTestServer() {
	const timers = new Set();
	let port = 0;

	const server = http.createServer((req, res) => {
		const path = req.url ?? '/';
		switch (path) {
			case '/ok': {
				res.writeHead(200, { 'Content-Type': 'text/plain' });
				res.end('hello-safe-download');
				return;
			}
			case '/json': {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ ok: true, n: 42 }));
				return;
			}
			case '/redirect-ok': {
				res.writeHead(302, { Location: `http://127.0.0.1:${port}/ok` });
				res.end();
				return;
			}
			case '/redirect-blocked-ip': {
				res.writeHead(302, { Location: `http://127.0.0.2:${port}/ok` });
				res.end();
				return;
			}
			case '/redirect-blocked-proto': {
				res.writeHead(302, { Location: 'file:///etc/passwd' });
				res.end();
				return;
			}
			case '/large-header': {
				const body = Buffer.alloc(100, 0x61);
				res.writeHead(200, {
					'Content-Type': 'application/octet-stream',
					'Content-Length': String(body.length),
				});
				res.end(body);
				return;
			}
			case '/large-stream': {
				res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
				let sent = 0;
				const push = () => {
					if (res.destroyed || res.writableEnded) return;
					res.write(Buffer.alloc(32, 0x62));
					sent += 1;
					if (sent >= 4) {
						res.end();
						return;
					}
					const t = setTimeout(push, 5);
					t.unref();
					timers.add(t);
				};
				push();
				return;
			}
			case '/slow': {
				const t = setTimeout(() => {
					timers.delete(t);
					if (!res.destroyed && !res.writableEnded) {
						res.writeHead(200, { 'Content-Type': 'text/plain' });
						res.end('too-late');
					}
				}, 5000);
				t.unref();
				timers.add(t);
				req.on('close', () => {
					clearTimeout(t);
					timers.delete(t);
				});
				return;
			}
			default: {
				res.writeHead(404);
				res.end('not found');
			}
		}
	});

	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const addr = server.address();
			if (!addr || typeof addr === 'string') {
				reject(new Error('unexpected server address'));
				return;
			}
			port = addr.port;
			const close = () =>
				new Promise((resClose) => {
					for (const t of timers) clearTimeout(t);
					timers.clear();
					server.closeAllConnections?.();
					server.close(() => resClose());
				});
			resolve({ port, close });
		});
	});
}

test('safe-download: 正常取得 (trustedHosts / 空 blockList / url2base64 / url2json)', async () => {
	const { port, close } = await startTestServer();
	try {
		const bufTrusted = await downloadBuffer(`http://127.0.0.1:${port}/ok`, {
			trustedHosts: ['127.0.0.1'],
		});
		assert.equal(bufTrusted.toString('utf8'), 'hello-safe-download');

		const bufEmptyBlock = await downloadBuffer(`http://127.0.0.1:${port}/ok`, {
			blockList: new net.BlockList(),
		});
		assert.equal(bufEmptyBlock.toString('utf8'), 'hello-safe-download');

		const b64 = await url2base64(`http://127.0.0.1:${port}/ok`, {
			trustedHosts: ['127.0.0.1'],
		});
		assert.equal(b64, Buffer.from('hello-safe-download').toString('base64'));

		const json = await url2json(`http://127.0.0.1:${port}/json`, {
			trustedHosts: ['127.0.0.1'],
		});
		assert.deepEqual(json, { ok: true, n: 42 });
	} finally {
		await close();
	}
});

test('safe-download: ブロック対象 IP・DNS 解決後アドレス・プロトコルを拒否する', async () => {
	const { port, close } = await startTestServer();
	try {
		await assert.rejects(
			() => downloadBuffer(`http://127.0.0.1:${port}/ok`),
			/Blocked address: 127\.0\.0\.1/,
		);

		await assert.rejects(
			() => downloadBuffer(`http://[::1]:${port}/ok`),
			/Blocked address: ::1/,
		);

		await assert.rejects(
			() => downloadBuffer(`http://[::ffff:127.0.0.1]:${port}/ok`),
			/Blocked address: ::ffff:(?:127\.0\.0\.1|7f00:1)/,
		);

		await assert.rejects(
			() => downloadBuffer(`http://localhost:${port}/ok`),
			/Blocked address: localhost ->/,
		);

		await assert.rejects(
			() => downloadBuffer('file:///etc/passwd'),
			/Blocked protocol: file:/,
		);
	} finally {
		await close();
	}
});

test('safe-download: hooks.beforeRedirect でリダイレクト先を検証する', async () => {
	const { port, close } = await startTestServer();
	try {
		const buf = await downloadBuffer(`http://127.0.0.1:${port}/redirect-ok`, {
			trustedHosts: ['127.0.0.1'],
		});
		assert.equal(buf.toString('utf8'), 'hello-safe-download');

		await assert.rejects(
			() =>
				downloadBuffer(`http://127.0.0.1:${port}/redirect-blocked-ip`, {
					trustedHosts: ['127.0.0.1'],
				}),
			/Blocked address: 127\.0\.0\.2/,
		);

		await assert.rejects(
			() =>
				downloadBuffer(`http://127.0.0.1:${port}/redirect-blocked-proto`, {
					trustedHosts: ['127.0.0.1'],
				}),
			/(?:Blocked|Unsupported) protocol: file:/,
		);
	} finally {
		await close();
	}
});

test('safe-download: Content-Length およびストリーム実受信のサイズ上限を強制する', async () => {
	const { port, close } = await startTestServer();
	try {
		await assert.rejects(
			() =>
				downloadBuffer(`http://127.0.0.1:${port}/large-header`, {
					trustedHosts: ['127.0.0.1'],
					maxBytes: 16,
				}),
			/Too large: 100 bytes \(max 16\)/,
		);

		await assert.rejects(
			() =>
				downloadBuffer(`http://127.0.0.1:${port}/large-stream`, {
					trustedHosts: ['127.0.0.1'],
					maxBytes: 16,
				}),
			/Too large: over 16 bytes/,
		);
	} finally {
		await close();
	}
});

test('safe-download: timeout.request で応答遅延リクエストを打ち切る', async () => {
	const { port, close } = await startTestServer();
	const startedAt = Date.now();
	try {
		await assert.rejects(
			() =>
				downloadBuffer(`http://127.0.0.1:${port}/slow`, {
					trustedHosts: ['127.0.0.1'],
					timeout: 120,
				}),
			(err) => {
				assert.ok(err instanceof Error);
				assert.match(err.message, /Timeout awaiting 'request'/i);
				return true;
			},
		);
		const elapsed = Date.now() - startedAt;
		assert.ok(elapsed < 2000, `expected fast timeout, got ${elapsed}ms`);
	} finally {
		await close();
	}
});
