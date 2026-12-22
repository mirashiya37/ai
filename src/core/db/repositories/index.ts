import type { AiDatabase } from '../database.js';
import { AiChatRepository } from './aichat-repository.js';
import { ContextsRepository } from './contexts-repository.js';
import { FriendsRepository } from './friends-repository.js';
import { GameSessionsRepository } from './game-sessions-repository.js';
import { KeywordsRepository } from './keywords-repository.js';
import { KvRepository } from './kv-repository.js';
import { RemindersRepository } from './reminders-repository.js';
import { TimersRepository } from './timers-repository.js';
import { TrendRepository } from './trend-repository.js';

export interface Repositories {
	readonly transaction: <T>(fn: () => T) => T;
	readonly kv: KvRepository;
	readonly friends: FriendsRepository;
	readonly keywords: KeywordsRepository;
	readonly trend: TrendRepository;
	readonly reminders: RemindersRepository;
	readonly timers: TimersRepository;
	readonly contexts: ContextsRepository;
	readonly gameSessions: GameSessionsRepository;
	readonly aichat: AiChatRepository;
}

export function createRepositories(db: AiDatabase): Repositories {
	return {
		transaction: <T>(fn: () => T) => db.transaction(fn),
		kv: new KvRepository(db),
		friends: new FriendsRepository(db),
		keywords: new KeywordsRepository(db),
		trend: new TrendRepository(db),
		reminders: new RemindersRepository(db),
		timers: new TimersRepository(db),
		contexts: new ContextsRepository(db),
		gameSessions: new GameSessionsRepository(db),
		aichat: new AiChatRepository(db),
	};
}

export * from './kv-repository.js';
export * from './friends-repository.js';
export * from './keywords-repository.js';
export * from './trend-repository.js';
export * from './reminders-repository.js';
export * from './timers-repository.js';
export * from './contexts-repository.js';
export * from './game-sessions-repository.js';
export * from './aichat-repository.js';
