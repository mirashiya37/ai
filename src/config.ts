type Config = {
	host: string;
	serverName?: string;
	i: string;
	master?: string;
	wsUrl: string;
	apiUrl: string;
	keywordEnabled: boolean;
	keywordProperRate?: number;
	/** よく見かけた言葉のランキング集計だけから除外する語句(学習には影響しない。既定は空) */
	trendIgnoredKeywords?: string[];
	reversiEnabled: boolean;
	notingEnabled: boolean;
	chartEnabled: boolean;
	serverMonitoring: boolean;
	checkEmojisEnabled?: boolean;
	checkEmojisAtOnce?: boolean;
	geminiProApiKey?: string;
	/** Gemini の通常・&gemini-flash で使うモデル ID(既定 gemini-3.5-flash-lite) */
	geminiModel?: string;
	/** Gemini の &gemini-pro で使うモデル ID(既定 gemini-3.8-flash) */
	geminiProModel?: string;
	/** Gemini を使った会話(aichat)・独り言(noting)でサーバーのカスタム絵文字を扱うか(既定 false) */
	geminiCustomEmojiEnabled?: boolean;
	/** 出力候補に含めるカスタム絵文字のカテゴリ(未指定・空なら全カテゴリ) */
	geminiCustomEmojiCategories?: string[];
	/** 出力候補から除外するカスタム絵文字のカテゴリ(既定空。許可カテゴリより優先) */
	geminiCustomEmojiIgnoredCategories?: string[];
	pLaMoApiKey?: string;
	prompt?: string;
	/** aichat のプロンプトを読み込むファイルパス(読み込み失敗・空のときは prompt にフォールバック) */
	promptFile?: string;
	/** aichat コマンドをローカルユーザーのみに限定するか(既定 false) */
	aichatLocalOnly?: boolean;
	aichatRandomTalkEnabled?: boolean;
	aichatRandomTalkProbability?: string;
	aichatRandomTalkIntervalMinutes?: string;
	aichatGroundingWithGoogleSearchAlwaysEnabled?: boolean;
	/** 独り言(noting)に Gemini で生成した投稿を混ぜるか(既定 false。geminiProApiKey が必要) */
	notingGeminiEnabled?: boolean;
	/** 独り言を Gemini で生成する確率(0〜1、既定 0.3) */
	notingGeminiRate?: number;
	/** Gemini 独り言用のプロンプト(省略時は内蔵の藍の独り言プロンプト) */
	notingGeminiPrompt?: string;
	/** Gemini 独り言用のプロンプトを読み込むファイルパス(読み込み失敗・空のときは notingGeminiPrompt にフォールバック) */
	notingGeminiPromptFile?: string;
	mecab?: string;
	mecabDic?: string;
	sudachi?: string;
	memoryDir?: string;
	masterNicknameNames?: string[];
	masterNicknameNotify?: 'off' | 'mention' | 'chat';
	masterNicknameMentionVisibility?: 'public' | 'home' | 'specified';
	masterNicknameUpdateName?: boolean;
	masterNicknamePerUserDaily?: number;
	masterNicknameIntervalMinutes?: number;
	/** マスターの表示名を、頼まれたあだ名に変える機能を使えるようにするか(既定 false。オンオフはコマンドで) */
	masterRenameEnabled?: boolean;
	/** 表示名を変える方式。approval(既定): 承認してから、immediate: すぐ */
	masterRenameMode?: 'approval' | 'immediate';
	/** 承認を待つ時間(分。既定 60) */
	masterRenameApprovalMinutes?: number;
};

import config from '../config.json' with { type: 'json' };
import { resolvePromptFromFile } from '@/utils/load-prompt-file.js';

config.wsUrl = config.host.replace('http', 'ws');
config.apiUrl = config.host + '/api';

// upstream の export 行を維持するため、同じ config オブジェクトを Config 型として書き換える
const resolvedConfig = config as unknown as Config;
resolvedConfig.prompt = resolvePromptFromFile(resolvedConfig.promptFile, resolvedConfig.prompt, { label: 'promptFile' });
resolvedConfig.notingGeminiPrompt = resolvePromptFromFile(resolvedConfig.notingGeminiPromptFile, resolvedConfig.notingGeminiPrompt, { label: 'notingGeminiPromptFile' });

export default config as Config;
