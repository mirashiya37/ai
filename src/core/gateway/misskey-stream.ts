import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { LogFn } from '../types/common.js';

export interface WebSocketLike {
	readonly readyState: number;
	send(data: string): void;
	close(): void;
	ping?(): void;
	terminate?(): void;
	on(event: 'open', listener: () => void): unknown;
	on(event: 'close', listener: () => void): unknown;
	on(event: 'error', listener: (err: Error) => void): unknown;
	on(event: 'message', listener: (data: WebSocket.RawData) => void): unknown;
	on(event: 'pong', listener: () => void): unknown;
}

export interface MisskeyStreamStats {
	readonly state: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';
	readonly reconnectCount: number;
	readonly lastConnectedAt: number | null;
	readonly sendBufferLength: number;
	readonly droppedSendCount: number;
}

export interface MisskeyStreamOptions {
	wsUrl: string;
	token: string;
	reconnectBaseMs?: number | undefined;
	reconnectMaxMs?: number | undefined;
	reconnectJitterRatio?: number | undefined;
	heartbeatIntervalMs?: number | undefined;
	heartbeatTimeoutMs?: number | undefined;
	maxSendBufferSize?: number | undefined;
	randomFn?: (() => number) | undefined;
	webSocketFactory?: ((url: string) => WebSocketLike) | undefined;
	logger?: LogFn | undefined;
}

export interface ChannelConnection extends EventEmitter {
	readonly id: string;
	readonly channel: string;
	send(type: string, body?: unknown): void;
	dispose(): void;
}

interface InternalPool {
	readonly id: string;
	readonly channel: string;
	refCount: number;
}

class ManagedChannelConnection extends EventEmitter implements ChannelConnection {
	public readonly id: string;
	public readonly channel: string;
	private readonly onSend: (type: string, body?: unknown) => void;
	private readonly onDispose: () => void;
	private disposed = false;

	constructor(
		id: string,
		channel: string,
		onSend: (type: string, body?: unknown) => void,
		onDispose: () => void,
	) {
		super();
		this.id = id;
		this.channel = channel;
		this.onSend = onSend;
		this.onDispose = onDispose;
	}

	send(type: string, body?: unknown): void {
		if (this.disposed) return;
		this.onSend(type, body);
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.removeAllListeners();
		this.onDispose();
	}
}

interface NonSharedRecord {
	readonly id: string;
	readonly channel: string;
	readonly params: Record<string, unknown> | undefined;
	readonly connection: ManagedChannelConnection;
}

/**
 * ws ベースの自動再接続・チャンネル多重化 Misskey Streaming クライアント。
 */
export class MisskeyStream extends EventEmitter {
	private readonly wsUrl: string;
	private readonly token: string;
	private readonly reconnectBaseMs: number;
	private readonly reconnectMaxMs: number;
	private readonly reconnectJitterRatio: number;
	private readonly heartbeatIntervalMs: number;
	private readonly heartbeatTimeoutMs: number;
	private readonly maxSendBufferSize: number;
	private readonly randomFn: () => number;
	private readonly webSocketFactory: (url: string) => WebSocketLike;
	private readonly logger: LogFn;

	private ws: WebSocketLike | null = null;
	private state: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed' = 'idle';
	private reconnectAttempt = 0;
	private reconnectCount = 0;
	private lastConnectedAt: number | null = null;
	private droppedSendCount = 0;
	private hasConnectedOnce = false;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	private heartbeatTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly sendBuffer: string[] = [];

	private readonly sharedPools = new Map<string, InternalPool>();
	private readonly sharedConnections = new Map<string, Set<ManagedChannelConnection>>();
	private readonly nonSharedConnections = new Map<string, NonSharedRecord>();

	constructor(options: MisskeyStreamOptions) {
		super();
		this.wsUrl = options.wsUrl.replace(/\/+$/, '');
		this.token = options.token;
		this.reconnectBaseMs = options.reconnectBaseMs ?? 1_000;
		this.reconnectMaxMs = options.reconnectMaxMs ?? 30_000;
		this.reconnectJitterRatio = Math.min(1, Math.max(0, options.reconnectJitterRatio ?? 0.2));
		this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;
		this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 10_000;
		this.maxSendBufferSize = Math.max(1, options.maxSendBufferSize ?? 100);
		this.randomFn = options.randomFn ?? Math.random;
		this.webSocketFactory = options.webSocketFactory ?? ((url) => new WebSocket(url));
		this.logger = options.logger ?? (() => {});
	}

	connect(): void {
		if (this.state === 'connected' || this.state === 'connecting' || this.state === 'reconnecting') return;
		this.state = 'connecting';
		this.openSocket();
	}

	close(): void {
		this.state = 'closed';
		this.stopHeartbeat();
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		if (this.ws) {
			try {
				this.ws.close();
			} catch {
				// ignore close errors
			}
			this.ws = null;
		}
	}

	useSharedConnection(channel: string): ChannelConnection {
		let pool = this.sharedPools.get(channel);
		if (!pool) {
			pool = { id: randomUUID(), channel, refCount: 0 };
			this.sharedPools.set(channel, pool);
			this.sharedConnections.set(pool.id, new Set());
			this.sendIfConnected({ type: 'connect', body: { channel, id: pool.id } });
		}
		pool.refCount++;

		const poolId = pool.id;
		const conn = new ManagedChannelConnection(
			poolId,
			channel,
			(type, body) => this.sendChannelMessage({ type: 'ch', body: { id: poolId, type, body } }),
			() => {
				const set = this.sharedConnections.get(poolId);
				set?.delete(conn);
				const currentPool = this.sharedPools.get(channel);
				if (currentPool) {
					currentPool.refCount--;
					if (currentPool.refCount <= 0) {
						this.sharedPools.delete(channel);
						this.sharedConnections.delete(poolId);
						this.sendIfConnected({ type: 'disconnect', body: { id: poolId } });
					}
				}
			},
		);
		this.sharedConnections.get(poolId)?.add(conn);
		return conn;
	}

	connectToChannel(channel: string, params?: Record<string, unknown>): ChannelConnection {
		const id = randomUUID();
		const conn = new ManagedChannelConnection(
			id,
			channel,
			(type, body) => this.sendChannelMessage({ type: 'ch', body: { id, type, body } }),
			() => {
				this.nonSharedConnections.delete(id);
				this.sendIfConnected({ type: 'disconnect', body: { id } });
			},
		);
		this.nonSharedConnections.set(id, { id, channel, params, connection: conn });
		this.sendIfConnected({ type: 'connect', body: { channel, id, ...(params ? { params } : {}) } });
		return conn;
	}

	private openSocket(): void {
		if (this.state === 'closed') return;
		this.stopHeartbeat();
		if (this.ws) {
			try {
				this.ws.close();
			} catch {
				// ignore close errors
			}
			this.ws = null;
		}
		const url = `${this.wsUrl}/streaming?i=${encodeURIComponent(this.token)}`;
		let ws: WebSocketLike;
		try {
			ws = this.webSocketFactory(url);
		} catch (err) {
			this.logger(`[stream] Failed to create WebSocket: ${String(err)}`);
			this.state = 'reconnecting';
			this.scheduleReconnect();
			return;
		}
		this.ws = ws;

		ws.on('open', () => {
			if (this.ws !== ws) return;
			this.state = 'connected';
			this.reconnectAttempt = 0;
			if (this.hasConnectedOnce) {
				this.reconnectCount++;
			}
			this.hasConnectedOnce = true;
			this.lastConnectedAt = Date.now();
			this.startHeartbeat(ws);
			this.emit('_connected_');

			// 先に全共有/非共有チャンネルを購読(connect)してから、溜めていた ch メッセージを送る
			for (const pool of this.sharedPools.values()) {
				ws.send(JSON.stringify({ type: 'connect', body: { channel: pool.channel, id: pool.id } }));
			}
			for (const rec of this.nonSharedConnections.values()) {
				ws.send(
					JSON.stringify({
						type: 'connect',
						body: { channel: rec.channel, id: rec.id, ...(rec.params ? { params: rec.params } : {}) },
					}),
				);
			}

			const queued = this.sendBuffer.splice(0, this.sendBuffer.length);
			for (const payload of queued) {
				ws.send(payload);
			}
		});

		ws.on('pong', () => {
			if (this.ws !== ws) return;
			this.clearHeartbeatTimeout();
		});

		ws.on('message', (raw) => {
			if (this.ws !== ws) return;
			this.clearHeartbeatTimeout();
			try {
				const text = typeof raw === 'string' ? raw : raw.toString('utf8');
				const parsed = JSON.parse(text) as { type?: string; body?: unknown };
				if (typeof parsed.type !== 'string') return;

				if (parsed.type === 'channel' && parsed.body && typeof parsed.body === 'object') {
					const chBody = parsed.body as { id?: string; type?: string; body?: unknown };
					if (typeof chBody.id === 'string' && typeof chBody.type === 'string') {
						const shared = this.sharedConnections.get(chBody.id);
						if (shared) {
							for (const c of shared) {
								c.emit(chBody.type, chBody.body);
								c.emit('*', { type: chBody.type, body: chBody.body });
							}
						} else {
							const nonShared = this.nonSharedConnections.get(chBody.id);
							if (nonShared) {
								nonShared.connection.emit(chBody.type, chBody.body);
								nonShared.connection.emit('*', { type: chBody.type, body: chBody.body });
							}
						}
					}
				} else {
					this.emit(parsed.type, parsed.body);
					this.emit('*', { type: parsed.type, body: parsed.body });
				}
			} catch (err) {
				this.logger(`[stream] Failed to parse message: ${String(err)}`);
			}
		});

		ws.on('error', (err) => {
			if (this.ws !== ws) return;
			this.logger(`[stream] WebSocket error: ${err.message}`);
		});

		ws.on('close', () => {
			if (this.ws !== ws) return;
			this.stopHeartbeat();
			this.ws = null;
			if (this.state === 'closed') return;
			this.state = 'reconnecting';
			this.emit('_disconnected_');
			this.scheduleReconnect();
		});
	}

	private startHeartbeat(ws: WebSocketLike): void {
		this.stopHeartbeat();
		if (this.heartbeatIntervalMs <= 0 || typeof ws.ping !== 'function') return;
		this.heartbeatTimer = setInterval(() => {
			if (this.ws !== ws || this.state !== 'connected') return;
			if (this.heartbeatTimeoutTimer) return;
			try {
				ws.ping?.();
			} catch {
				// ignore ping errors; timeout will terminate
			}
			this.heartbeatTimeoutTimer = setTimeout(() => {
				this.heartbeatTimeoutTimer = null;
				if (this.ws !== ws || this.state !== 'connected') return;
				this.logger('[stream] WebSocket heartbeat timed out; terminating connection');
				if (typeof ws.terminate === 'function') {
					ws.terminate();
				} else {
					ws.close();
				}
			}, this.heartbeatTimeoutMs);
		}, this.heartbeatIntervalMs);
		this.heartbeatTimer.unref?.();
	}

	private clearHeartbeatTimeout(): void {
		if (this.heartbeatTimeoutTimer) {
			clearTimeout(this.heartbeatTimeoutTimer);
			this.heartbeatTimeoutTimer = null;
		}
	}

	private stopHeartbeat(): void {
		this.clearHeartbeatTimeout();
		if (this.heartbeatTimer) {
			clearInterval(this.heartbeatTimer);
			this.heartbeatTimer = null;
		}
	}

	private scheduleReconnect(): void {
		if (this.state === 'closed' || this.reconnectTimer) return;
		const baseDelay = Math.min(this.reconnectBaseMs * Math.pow(2, this.reconnectAttempt), this.reconnectMaxMs);
		const jitterFactor = 1 + (this.randomFn() * 2 - 1) * this.reconnectJitterRatio;
		const delay = Math.min(
			this.reconnectMaxMs,
			Math.max(1, Math.round(baseDelay * jitterFactor)),
		);
		this.reconnectAttempt++;
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.openSocket();
		}, delay);
	}

	private sendIfConnected(payload: unknown): void {
		if (this.state === 'connected' && this.ws && this.ws.readyState === WebSocket.OPEN) {
			this.ws.send(JSON.stringify(payload));
		}
	}

	getStats(): MisskeyStreamStats {
		return {
			state: this.state,
			reconnectCount: this.reconnectCount,
			lastConnectedAt: this.lastConnectedAt,
			sendBufferLength: this.sendBuffer.length,
			droppedSendCount: this.droppedSendCount,
		};
	}

	private sendChannelMessage(payload: unknown): void {
		const serialized = JSON.stringify(payload);
		if (this.state === 'connected' && this.ws && this.ws.readyState === WebSocket.OPEN) {
			this.ws.send(serialized);
		} else if (this.state !== 'closed') {
			if (this.sendBuffer.length >= this.maxSendBufferSize) {
				this.sendBuffer.shift();
				this.droppedSendCount++;
			}
			this.sendBuffer.push(serialized);
		}
	}
}
