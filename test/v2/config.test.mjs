import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	ConfigValidationError,
	CORE_ENV_MAP,
	coreConfigBaseSchema,
	loadMergedConfig,
	resolvePromptFromFile,
} from '../../built/core/index.js';
import { loadV2Config, V2_ENV_MAP } from '../../built/config.js';

function makeTempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'ai-v2-config-test-'));
}

test('loadV2Config: 環境変数のみで config.json 無しで読み込み・既定値と導出 URL を生成する', () => {
	const dir = makeTempDir();
	try {
		const cfg = loadV2Config({
			baseDir: dir,
			env: {
				AI_HOST: 'https://misskey.example.com/',
				AI_TOKEN: 'dummy-token-value',
			},
		});

		assert.equal(cfg.host, 'https://misskey.example.com');
		assert.equal(cfg.wsUrl, 'wss://misskey.example.com');
		assert.equal(cfg.apiUrl, 'https://misskey.example.com/api');
		assert.equal(cfg.i, 'dummy-token-value');
		assert.equal(cfg.memoryDir, 'data');
		assert.equal(cfg.serverName, 'このサーバー');
		assert.equal(cfg.sudachi, 'sudachipy');
		assert.equal(cfg.notingEnabled, true);
		assert.equal(cfg.chartEnabled, true);
		assert.equal(cfg.keywordEnabled, false);
		assert.equal(cfg.keywordProperRate, 0.6);
		assert.equal(cfg.notingGeminiRate, 0.3);
		assert.equal(cfg.notingTipsEnabled, true);
		assert.equal(cfg.notingTipsRate, 0.15);
		assert.deepEqual(cfg.trendIgnoredKeywords, []);
		assert.deepEqual(cfg.masterNicknameNames, []);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('loadV2Config: 優先順位は 環境変数 > config.json > 既定値。空文字の環境変数は未設定扱い', () => {
	const dir = makeTempDir();
	try {
		fs.writeFileSync(
			path.join(dir, 'config.json'),
			JSON.stringify({
				host: 'https://from-json.example.com',
				i: 'json-token',
				master: 'jsonmaster',
				serverName: 'JSON鯖',
				keywordEnabled: true,
				trendIgnoredKeywords: ['日本', '東京'],
				// 廃止キー・未知キーは無視される
				mecab: '/usr/bin/mecab',
				mecabDic: '/dic',
				checkEmojisAtOnce: true,
				morphAnalyzer: 'sudachi',
				unknownLegacyKey: 123,
			}),
		);

		const cfg = loadV2Config({
			baseDir: dir,
			env: {
				AI_HOST: 'https://from-env.example.com',
				AI_MASTER: '', // 空文字は config.json を上書きしない
				AI_SERVER_NAME: '   ', // 空白のみも未設定扱い
				AI_KEYWORD_ENABLED: 'false',
			},
		});

		assert.equal(cfg.host, 'https://from-env.example.com');
		assert.equal(cfg.i, 'json-token');
		assert.equal(cfg.master, 'jsonmaster');
		assert.equal(cfg.serverName, 'JSON鯖');
		assert.equal(cfg.keywordEnabled, false);
		assert.deepEqual(cfg.trendIgnoredKeywords, ['日本', '東京']);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('loadV2Config: Boolean 厳格パース("false"/"0" は false、不正文字列はエラー)', () => {
	const cfg = loadV2Config({
		configJsonPath: null,
		env: {
			AI_HOST: 'http://localhost:3000',
			AI_TOKEN: 'tok',
			AI_NOTING_ENABLED: 'FALSE',
			AI_CHART_ENABLED: '0',
			AI_KEYWORD_ENABLED: '1',
			AI_REVERSI_ENABLED: ' true ',
		},
	});
	assert.equal(cfg.wsUrl, 'ws://localhost:3000');
	assert.equal(cfg.notingEnabled, false);
	assert.equal(cfg.chartEnabled, false);
	assert.equal(cfg.keywordEnabled, true);
	assert.equal(cfg.reversiEnabled, true);

	assert.throws(
		() =>
			loadV2Config({
				configJsonPath: null,
				env: {
					AI_HOST: 'https://misskey.example.com',
					AI_TOKEN: 'tok',
					AI_KEYWORD_ENABLED: 'yes',
				},
			}),
		(err) => err instanceof ConfigValidationError && err.message.includes('keywordEnabled'),
	);
});

test('loadV2Config: 配列4項目のカンマ区切りパースと確率の範囲外フォールバック', () => {
	const cfg = loadV2Config({
		configJsonPath: null,
		env: {
			AI_HOST: 'https://misskey.example.com',
			AI_TOKEN: 'tok',
			AI_TREND_IGNORED_KEYWORDS: ' 日本, 東京 , , YouTube ',
			AI_GEMINI_CUSTOM_EMOJI_CATEGORIES: '猫,  挨拶,',
			AI_GEMINI_CUSTOM_EMOJI_IGNORED_CATEGORIES: 'NSFW, 管理',
			AI_MASTER_NICKNAME_NAMES: 'マスター, ご主人様',
			AI_KEYWORD_PROPER_RATE: '1.5',
			AI_NOTING_GEMINI_RATE: 'not-a-number',
			AI_NOTING_TIPS_RATE: '2.0',
		},
	});

	assert.deepEqual(cfg.trendIgnoredKeywords, ['日本', '東京', 'YouTube']);
	assert.deepEqual(cfg.geminiCustomEmojiCategories, ['猫', '挨拶']);
	assert.deepEqual(cfg.geminiCustomEmojiIgnoredCategories, ['NSFW', '管理']);
	assert.deepEqual(cfg.masterNicknameNames, ['マスター', 'ご主人様']);
	assert.equal(cfg.keywordProperRate, 0.6);
	assert.equal(cfg.notingGeminiRate, 0.3);
	assert.equal(cfg.notingTipsRate, 0.15);
});

test('loadV2Config: 秘密値(AI_TOKEN 等)はバリデーションエラーに含まれない', () => {
	const secretValue = 'SUPER_SECRET_DO_NOT_LEAK_12345';
	assert.throws(
		() =>
			loadV2Config({
				configJsonPath: null,
				env: {
					AI_HOST: 'not-a-url',
					AI_TOKEN: '',
					AI_GEMINI_API_KEY: secretValue,
				},
			}),
		(err) => {
			assert.ok(err instanceof ConfigValidationError);
			assert.ok(!err.message.includes(secretValue));
			assert.ok(err.message.includes('redacted'));
			return true;
		},
	);
});

test('loadV2Config: 外部プロンプトファイルが prompt より優先され、失敗時はフォールバックする', () => {
	const dir = makeTempDir();
	const logs = [];
	try {
		fs.writeFileSync(path.join(dir, 'prompt.txt'), '\uFEFF  ファイルからのプロンプト \n', 'utf-8');

		const cfg = loadV2Config({
			baseDir: dir,
			configJsonPath: null,
			logger: (m) => logs.push(m),
			env: {
				AI_HOST: 'https://misskey.example.com',
				AI_TOKEN: 'tok',
				AI_PROMPT: 'インラインプロンプト',
				AI_PROMPT_FILE: 'prompt.txt',
				AI_NOTING_GEMINI_PROMPT: '独り言インライン',
				AI_NOTING_GEMINI_PROMPT_FILE: 'missing.txt',
			},
		});

		assert.equal(cfg.prompt, 'ファイルからのプロンプト');
		assert.equal(cfg.notingGeminiPrompt, '独り言インライン');
		assert.equal(logs.length, 1);
		assert.ok(logs[0].includes('notingGeminiPromptFile'));
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('coreConfigBaseSchema: extensions なしで Core 設定のみ独立ロードできる', () => {
	const core = loadMergedConfig(coreConfigBaseSchema, CORE_ENV_MAP, {
		configJsonPath: null,
		env: {
			AI_HOST: 'https://misskey.example.com',
			AI_TOKEN: 'tok',
		},
	});
	assert.equal(core.host, 'https://misskey.example.com');
	assert.equal(core.memoryDir, 'data');
	assert.equal('keywordEnabled' in core, false);
});

test('loadV2Config: config.json 内の null 値は未設定扱いになり移行互換を保つ', () => {
	const dir = makeTempDir();
	try {
		fs.writeFileSync(
			path.join(dir, 'config.json'),
			JSON.stringify({
				host: 'https://misskey.example.com',
				i: 'tok',
				master: null,
				trendIgnoredKeywords: null,
				keywordEnabled: null,
				masterNicknameNotify: null,
			}),
		);
		const cfg = loadV2Config({ baseDir: dir, env: {} });
		assert.equal(cfg.master, undefined);
		assert.deepEqual(cfg.trendIgnoredKeywords, []);
		assert.equal(cfg.keywordEnabled, false);
		assert.equal(cfg.masterNicknameNotify, 'off');
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('loadV2Config: 壊れた JSON やルートがオブジェクトでない config.json はエラーにする', () => {
	const dir = makeTempDir();
	try {
		fs.writeFileSync(path.join(dir, 'config.json'), '{ invalid json');
		assert.throws(() => loadV2Config({ baseDir: dir, env: {} }), /invalid JSON/);

		fs.writeFileSync(path.join(dir, 'config.json'), '["not", "object"]');
		assert.throws(() => loadV2Config({ baseDir: dir, env: {} }), /root must be a JSON object/);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('loadV2Config: enum 範囲外・不正数値はエラーにし、数値文字列 "0.05" は受理する', () => {
	const ok = loadV2Config({
		configJsonPath: null,
		env: {
			AI_HOST: 'https://misskey.example.com',
			AI_TOKEN: 'tok',
			AI_AICHAT_RANDOM_TALK_PROBABILITY: '0.05',
		},
	});
	assert.equal(ok.aichatRandomTalkProbability, 0.05);

	assert.throws(
		() =>
			loadV2Config({
				configJsonPath: null,
				env: {
					AI_HOST: 'https://misskey.example.com',
					AI_TOKEN: 'tok',
					AI_MASTER_NICKNAME_NOTIFY: 'invalid-mode',
				},
			}),
		(err) => err instanceof ConfigValidationError && err.message.includes('masterNicknameNotify'),
	);

	assert.throws(
		() =>
			loadV2Config({
				configJsonPath: null,
				env: {
					AI_HOST: 'https://misskey.example.com',
					AI_TOKEN: 'tok',
					AI_MASTER_NICKNAME_PER_USER_DAILY: 'not-a-number',
				},
			}),
		(err) => err instanceof ConfigValidationError && err.message.includes('masterNicknamePerUserDaily'),
	);
});

test('.env.example: V2_ENV_MAP の全キーを漏れなく網羅している', () => {
	const content = fs.readFileSync(path.resolve('.env.example'), 'utf-8');
	const keysInFile = new Set(
		content
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter((line) => line.length > 0 && !line.startsWith('#'))
			.map((line) => line.split('=')[0].trim()),
	);
	const expectedKeys = new Set(Object.keys(V2_ENV_MAP));
	assert.deepEqual(keysInFile, expectedKeys);
});

test('resolvePromptFromFile: BOM除去・空ファイル・ディレクトリ・非文字列・maxBytes境界を検証する', () => {
	const dir = makeTempDir();
	try {
		const bomPath = path.join(dir, 'bom.txt');
		fs.writeFileSync(bomPath, '\uFEFFプロンプト本文\n', 'utf-8');
		assert.equal(resolvePromptFromFile(bomPath, 'fallback', { logger: () => {} }), 'プロンプト本文');

		const emptyPath = path.join(dir, 'empty.txt');
		fs.writeFileSync(emptyPath, '  \n\t\r\n ', 'utf-8');
		const emptyLogs = [];
		assert.equal(resolvePromptFromFile(emptyPath, 'fallback', { logger: (m) => emptyLogs.push(m) }), 'fallback');
		assert.ok(emptyLogs.some((m) => m.includes('empty')));

		const dirLogs = [];
		assert.equal(resolvePromptFromFile(dir, 'fallback', { logger: (m) => dirLogs.push(m) }), 'fallback');
		assert.ok(dirLogs.some((m) => m.includes('Failed to read')));

		const nonStrLogs = [];
		assert.equal(resolvePromptFromFile(123, 'fallback', { logger: (m) => nonStrLogs.push(m) }), 'fallback');
		assert.ok(nonStrLogs.some((m) => m.includes('not a string')));

		const exactPath = path.join(dir, 'exact.txt');
		fs.writeFileSync(exactPath, 'abcdefghij', 'utf-8'); // 10 bytes
		assert.equal(resolvePromptFromFile(exactPath, 'fallback', { maxBytes: 10, logger: () => {} }), 'abcdefghij');

		const overPath = path.join(dir, 'over.txt');
		fs.writeFileSync(overPath, 'abcdefghijk', 'utf-8'); // 11 bytes
		const overLogs = [];
		assert.equal(
			resolvePromptFromFile(overPath, 'fallback', { maxBytes: 10, logger: (m) => overLogs.push(m) }),
			'fallback',
		);
		assert.ok(overLogs.some((m) => m.includes('exceeds 10 bytes')));
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
