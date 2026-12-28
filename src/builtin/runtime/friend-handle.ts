import type { FriendRecord, FriendsRepository, JstClock, LogFn, User } from '../../core/index.js';
import { genItem } from '../vocabulary.js';
import { isSameJstDay } from './helpers.js';

export const TRANSFER_CODE_TTL_MS = 24 * 60 * 60 * 1000;

export interface FriendHandleDeps {
	readonly friends: FriendsRepository;
	readonly clock: JstClock;
	readonly logger?: LogFn | undefined;
	readonly resolveFriendName?: ((friend: FriendHandle) => string | null | undefined) | undefined;
}

/**
 * patch の各プロパティが既存の userCache と実質的に一致するかを判定する(不要 upsert 抑止用)。
 */
function isUserCacheUnchanged(existing: Record<string, unknown>, patch: Partial<User>): boolean {
	for (const key of Object.keys(patch)) {
		const nextVal = (patch as Record<string, unknown>)[key];
		if (!(key in existing)) return false;
		const prevVal = existing[key];
		if (Object.is(prevVal, nextVal)) continue;
		if (
			prevVal != null &&
			nextVal != null &&
			typeof prevVal === 'object' &&
			typeof nextVal === 'object'
		) {
			if (JSON.stringify(prevVal) === JSON.stringify(nextVal)) continue;
		}
		return false;
	}
	return true;
}

/**
 * FriendsRepository のラッパー。
 * 親愛度上限(1日最大+3、範囲 -30..100)、引き継ぎコード(genItem() 固定)、
 * モジュール別データ、新旧日付形式互換(YYYY-MM-DD / Y/M1/D)を提供する。
 */
export class FriendHandle {
	private record: FriendRecord;
	private readonly deps: FriendHandleDeps;

	constructor(record: FriendRecord, deps: FriendHandleDeps) {
		this.record = record;
		this.deps = deps;
	}

	static getOrCreate(user: User, deps: FriendHandleDeps): FriendHandle {
		const existing = deps.friends.getByUserId(user.id);
		const now = deps.clock.nowMs();
		if (!existing) {
			const created: FriendRecord = {
				userId: user.id,
				name: null,
				love: 0,
				reversiStrength: null,
				married: false,
				perModulesData: {},
				userCache: { ...user },
				extra: {},
				updatedAt: now,
			};
			deps.friends.upsert(created);
			return new FriendHandle(created, deps);
		}

		if (isUserCacheUnchanged(existing.userCache, user)) {
			return new FriendHandle(existing, deps);
		}

		const merged: FriendRecord = {
			...existing,
			userCache: { ...existing.userCache, ...user },
			updatedAt: now,
		};
		deps.friends.upsert(merged);
		return new FriendHandle(merged, deps);
	}

	static lookup(userId: string, deps: FriendHandleDeps): FriendHandle | null {
		const existing = deps.friends.getByUserId(userId);
		return existing ? new FriendHandle(existing, deps) : null;
	}

	get userId(): string {
		return this.record.userId;
	}

	/** DB から最新レコードを読み直して他ハンドルからの更新を取り込む */
	private reload(): void {
		const latest = this.deps.friends.getByUserId(this.record.userId);
		if (latest) {
			this.record = latest;
		}
	}

	/** 拡張の resolveFriendName があればそれを優先した呼び名 */
	get name(): string | null {
		this.reload();
		if (this.deps.resolveFriendName) {
			const resolved = this.deps.resolveFriendName(this);
			if (resolved !== undefined) return resolved;
		}
		return this.record.name;
	}

	/** DB に保存されている生の呼び名 */
	get rawName(): string | null {
		this.reload();
		return this.record.name;
	}

	get love(): number {
		this.reload();
		return this.record.love || 0;
	}

	get married(): boolean {
		this.reload();
		return this.record.married;
	}

	get reversiStrength(): number | null {
		this.reload();
		return this.record.reversiStrength;
	}

	get user(): User {
		this.reload();
		return this.record.userCache as unknown as User;
	}

	get doc(): FriendRecord {
		return this.record;
	}

	updateUser(user: Partial<User>): void {
		this.reload();
		if (isUserCacheUnchanged(this.record.userCache, user)) return;
		this.record.userCache = { ...this.record.userCache, ...user };
		this.save();
	}

	getPerModulesData<T extends Record<string, unknown> = Record<string, unknown>>(moduleName: string): T {
		this.reload();
		const existing = this.record.perModulesData[moduleName];
		if (existing == null || typeof existing !== 'object' || Array.isArray(existing)) {
			const created: Record<string, unknown> = {};
			this.record.perModulesData[moduleName] = created;
			this.save();
			return created as T;
		}
		return existing as T;
	}

	setPerModulesData(moduleName: string, data: Record<string, unknown>): void {
		this.reload();
		this.record.perModulesData[moduleName] = data;
		this.save();
	}

	incLove(amount = 1): void {
		this.reload();
		const today = this.deps.clock.jstDateKey();
		const lastAt = this.record.extra.lastLoveIncrementedAt;
		const sameDay = isSameJstDay(lastAt, this.deps.clock, { legacyFormat: 'slash' });

		if (!sameDay) {
			this.record.extra.todayLoveIncrements = 0;
		}

		const todayIncrements =
			typeof this.record.extra.todayLoveIncrements === 'number' ? this.record.extra.todayLoveIncrements : 0;

		// 1日に上げられる親愛度は最大3
		if (sameDay && todayIncrements >= 3) return;

		this.record.love = Math.min(100, (this.record.love || 0) + amount);
		this.record.extra.lastLoveIncrementedAt = today;
		this.record.extra.todayLoveIncrements = todayIncrements + amount;
		this.save();

		this.deps.logger?.(`💗 ${this.userId} +${amount}`);
	}

	decLove(amount = 1): void {
		this.reload();
		// 親愛度 MAX(100) なら下げない
		if (this.record.love === 100) return;

		this.record.love = Math.max(-30, (this.record.love || 0) - amount);

		// 親愛度マイナスなら名前を忘れる
		if (this.record.love < 0) {
			this.record.name = null;
		}

		this.save();
		this.deps.logger?.(`💢 ${this.userId} -${amount}`);
	}

	/**
	 * 親愛度を1日に1回だけ上げる(現行 incLoveOncePerDay(friend, module, key) 互換)。
	 * 旧 Y/M1/D・新 YYYY-MM-DD の両形式を比較し、新形式で保存する。
	 */
	incLoveOncePerDay(moduleName: string, key: string): boolean {
		const data = this.getPerModulesData<Record<string, unknown>>(moduleName);
		if (isSameJstDay(data[key], this.deps.clock, { legacyFormat: 'slash' })) {
			return false;
		}

		data[key] = this.deps.clock.jstDateKey();
		this.setPerModulesData(moduleName, data);
		this.incLove();
		return true;
	}

	updateName(name: string | null): void {
		this.reload();
		this.record.name = name;
		this.save();
	}

	updateMarried(married: boolean): void {
		this.reload();
		this.record.married = married;
		this.save();
	}

	updateReversiStrength(strength: number | null): void {
		this.reload();
		if (strength == null) {
			this.record.reversiStrength = null;
		} else {
			this.record.reversiStrength = Math.max(0, Math.min(5, strength));
		}
		this.save();
	}

	/**
	 * 引き継ぎコードを生成する。必ず vocabulary.ts の genItem() 固定。
	 */
	generateTransferCode(): string {
		this.reload();
		const code = genItem();
		this.record.extra.transferCode = code;
		this.record.extra.transferCodeIssuedAt = this.deps.clock.nowMs();
		this.save();
		return code;
	}

	transferMemory(code: string): boolean {
		if (!code) return false;
		this.reload();
		const all = this.deps.friends.listAll();
		const src = all.find((f) => f.extra.transferCode === code);
		if (!src) return false;

		const issuedAt = src.extra.transferCodeIssuedAt;
		const now = this.deps.clock.nowMs();
		const clearCode = (target: FriendRecord) => {
			delete target.extra.transferCode;
			delete target.extra.transferCodeIssuedAt;
		};

		if (
			typeof issuedAt !== 'number' ||
			!Number.isFinite(issuedAt) ||
			now - issuedAt > TRANSFER_CODE_TTL_MS
		) {
			if (src.userId === this.record.userId) {
				clearCode(this.record);
				this.save();
			} else {
				clearCode(src);
				src.updatedAt = now;
				this.deps.friends.upsert(src);
			}
			return false;
		}

		this.record.name = src.name;
		this.record.love = src.love;
		this.record.married = src.married;
		this.record.reversiStrength = src.reversiStrength;
		this.record.perModulesData = structuredClone(src.perModulesData);
		if (src.userId === this.record.userId) {
			clearCode(this.record);
		} else {
			clearCode(src);
			src.updatedAt = now;
			this.deps.friends.upsert(src);
		}
		this.save();
		return true;
	}

	save(): void {
		this.record.updatedAt = this.deps.clock.nowMs();
		this.deps.friends.upsert(this.record);
	}
}
