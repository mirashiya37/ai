import type { AiModule } from '../core/index.js';
import type { BuiltinModuleContext } from './runtime/index.js';
import { createCoreModule } from './modules/core/index.js';
import { createPingModule } from './modules/ping/index.js';
import { createDiceModule } from './modules/dice/index.js';
import { createEmojiModule } from './modules/emoji/index.js';
import { createFollowModule } from './modules/follow/index.js';
import { createWelcomeModule } from './modules/welcome/index.js';
import { createServerModule } from './modules/server/index.js';
import { createSleepReportModule } from './modules/sleep-report/index.js';
import { createTalkModule } from './modules/talk/index.js';
import { createBirthdayModule } from './modules/birthday/index.js';
import { createValentineModule } from './modules/valentine/index.js';
import { createTimerModule } from './modules/timer/index.js';
import { createReminderModule } from './modules/reminder/index.js';
import { createNotingModule } from './modules/noting/index.js';
import { createPollModule } from './modules/poll/index.js';
import { createFortuneModule } from './modules/fortune/index.js';
import { createGuessingGameModule } from './modules/guessing-game/index.js';
import { createKazutoriModule } from './modules/kazutori/index.js';
import { createReversiModule } from './modules/reversi/index.js';
import { createMazeModule } from './modules/maze/index.js';
import { createChartModule } from './modules/chart/index.js';
import { createKeywordModule } from './modules/keyword/index.js';
import { createCheckCustomEmojisModule } from './modules/check-custom-emojis/index.js';
import { createEmojiReactModule } from './modules/emoji-react/index.js';
import { createAiChatModule } from './modules/aichat/index.js';

export * from './runtime/index.js';
export * from './vocabulary.js';
export * from './serifs.js';
export * from './modules/maze/gen-maze.js';
export * from './modules/maze/render-maze.js';
export * from './modules/chart/render-chart.js';
export * from './modules/reversi/engine.js';
export { startKazutoriGame, type KazutoriGameData, type StartKazutoriResult } from './modules/kazutori/index.js';

/**
 * 標準25モジュール(v2-base)を一括生成するファクトリ。
 * 登録順は AiRuntime.start(manifest) がマニフェスト順に正規化する。
 */
export function createBuiltinModules(): AiModule<BuiltinModuleContext>[] {
	return [
		createCoreModule(),
		createKeywordModule(),
		createAiChatModule(),
		createReminderModule(),
		createTalkModule(),
		createCheckCustomEmojisModule(),
		createEmojiModule(),
		createFortuneModule(),
		createGuessingGameModule(),
		createKazutoriModule(),
		createReversiModule(),
		createTimerModule(),
		createDiceModule(),
		createPingModule(),
		createFollowModule(),
		createMazeModule(),
		createChartModule(),
		createPollModule(),
		createEmojiReactModule(),
		createWelcomeModule(),
		createServerModule(),
		createBirthdayModule(),
		createValentineModule(),
		createSleepReportModule(),
		createNotingModule(),
	];
}
