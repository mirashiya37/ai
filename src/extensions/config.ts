/**
 * Extensions 独自拡張の設定構造型。
 * src/config.ts の extensionsConfigSchema と同形を維持する
 * (v2-base の独立性を保つため config.ts 側からは参照せず、構成ルート src/index.ts で代入互換を検証する)。
 */
export interface ExtensionsConfig {
	readonly keywordProperRate: number;
	readonly trendIgnoredKeywords: readonly string[];
	readonly geminiModel: string;
	readonly geminiProModel: string;
	readonly geminiCustomEmojiEnabled: boolean;
	readonly geminiCustomEmojiCategories: readonly string[];
	readonly geminiCustomEmojiIgnoredCategories: readonly string[];
	readonly promptFile?: string | undefined;
	readonly aichatLocalOnly: boolean;
	readonly notingGeminiEnabled: boolean;
	readonly notingGeminiRate: number;
	readonly notingGeminiPrompt?: string | undefined;
	readonly notingGeminiPromptFile?: string | undefined;
	readonly notingTipsEnabled: boolean;
	readonly notingTipsRate: number;
	readonly masterNicknameNames: readonly string[];
	readonly masterNicknameNotify: 'off' | 'mention' | 'chat';
	readonly masterNicknameMentionVisibility: 'public' | 'home' | 'specified';
	readonly masterNicknameUpdateName: boolean;
	readonly masterNicknamePerUserDaily: number;
	readonly masterNicknameIntervalMinutes: number;
	readonly masterRenameEnabled: boolean;
	readonly masterRenameMode: 'approval' | 'immediate';
	readonly masterRenameApprovalMinutes: number;
}
