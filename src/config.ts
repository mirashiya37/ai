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
	pLaMoApiKey?: string;
	prompt?: string;
	aichatRandomTalkEnabled?: boolean;
	aichatRandomTalkProbability?: string;
	aichatRandomTalkIntervalMinutes?: string;
	aichatGroundingWithGoogleSearchAlwaysEnabled?: boolean;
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

config.wsUrl = config.host.replace('http', 'ws');
config.apiUrl = config.host + '/api';

export default config as Config;
