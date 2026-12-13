// プロンプトの外部ファイル読み込み(src/utils/load-prompt-file.ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MAX_PROMPT_FILE_BYTES, resolvePromptFromFile } from '../built/utils/load-prompt-file.js';

function withTempDir(fn) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-prompt-test-'));
	try {
		return fn(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

test('相対パスでプロンプトファイルを読み込め、fallback より優先される', () => {
	withTempDir((dir) => {
		fs.writeFileSync(path.join(dir, 'prompt.txt'), '\n1行目の指示\n2行目の指示\n\n', 'utf-8');
		const logs = [];
		const result = resolvePromptFromFile('prompt.txt', 'fallback prompt', {
			baseDir: dir,
			label: 'promptFile',
			logger: (m) => logs.push(m),
		});
		assert.equal(result, '1行目の指示\n2行目の指示');
		assert.deepEqual(logs, []);
	});
});

test('絶対パスでもプロンプトファイルを読み込める', () => {
	withTempDir((dir) => {
		const abs = path.join(dir, 'noting.md');
		fs.writeFileSync(abs, '独り言の指示です。', 'utf-8');
		const logs = [];
		const result = resolvePromptFromFile(abs, undefined, {
			label: 'notingGeminiPromptFile',
			logger: (m) => logs.push(m),
		});
		assert.equal(result, '独り言の指示です。');
		assert.deepEqual(logs, []);
	});
});

test('UTF-8 BOM 付きファイルの先頭 BOM を取り除く', () => {
	withTempDir((dir) => {
		fs.writeFileSync(path.join(dir, 'bom.txt'), '\uFEFF藍ちゃんのプロンプト', 'utf-8');
		const result = resolvePromptFromFile('bom.txt', 'fallback', { baseDir: dir });
		assert.equal(result, '藍ちゃんのプロンプト');
	});
});

test('filePath が未指定・空文字・空白のみのときはログを出さずに fallback を返す', () => {
	const logs = [];
	const logger = (m) => logs.push(m);
	assert.equal(resolvePromptFromFile(undefined, 'fb', { logger }), 'fb');
	assert.equal(resolvePromptFromFile(null, 'fb', { logger }), 'fb');
	assert.equal(resolvePromptFromFile('', 'fb', { logger }), 'fb');
	assert.equal(resolvePromptFromFile('   ', undefined, { logger }), undefined);
	assert.deepEqual(logs, []);
});

test('存在しないファイルが指定されたときはログを出して fallback を返す', () => {
	withTempDir((dir) => {
		const logs = [];
		const result = resolvePromptFromFile('missing.txt', 'fallback prompt', {
			baseDir: dir,
			label: 'promptFile',
			logger: (m) => logs.push(m),
		});
		assert.equal(result, 'fallback prompt');
		assert.equal(logs.length, 1);
		assert.match(logs[0], /promptFile/);
		assert.match(logs[0], /missing\.txt/);
		assert.match(logs[0], /ENOENT/);
	});
});

test('ファイルが空または空白・改行のみのときはログを出して fallback を返す', () => {
	withTempDir((dir) => {
		fs.writeFileSync(path.join(dir, 'empty.txt'), ' \n\t\r\n ', 'utf-8');
		const logs = [];
		const result = resolvePromptFromFile('empty.txt', undefined, {
			baseDir: dir,
			label: 'notingGeminiPromptFile',
			logger: (m) => logs.push(m),
		});
		assert.equal(result, undefined);
		assert.equal(logs.length, 1);
		assert.match(logs[0], /notingGeminiPromptFile/);
		assert.match(logs[0], /empty/);
	});
});

test('ディレクトリなど読み込み不能なパスを指定したときはログを出して fallback を返す', () => {
	withTempDir((dir) => {
		const sub = path.join(dir, 'subdir');
		fs.mkdirSync(sub);
		const logs = [];
		const result = resolvePromptFromFile('subdir', 'fallback', {
			baseDir: dir,
			label: 'promptFile',
			logger: (m) => logs.push(m),
		});
		assert.equal(result, 'fallback');
		assert.equal(logs.length, 1);
		assert.match(logs[0], /EISDIR/);
	});
});

test('filePath が文字列以外のときはログを出して fallback を返す', () => {
	const logs = [];
	const result = resolvePromptFromFile(123, 'fallback', {
		label: 'promptFile',
		logger: (m) => logs.push(m),
	});
	assert.equal(result, 'fallback');
	assert.equal(logs.length, 1);
	assert.match(logs[0], /not a string/);
});

test('ファイルサイズが上限ちょうどなら読み込め、上限を超えるとログを出して fallback を返す', () => {
	withTempDir((dir) => {
		const exact = 'a'.repeat(MAX_PROMPT_FILE_BYTES);
		const over = 'a'.repeat(MAX_PROMPT_FILE_BYTES + 1);
		fs.writeFileSync(path.join(dir, 'exact.txt'), exact, 'utf-8');
		fs.writeFileSync(path.join(dir, 'over.txt'), over, 'utf-8');

		const logsOk = [];
		assert.equal(
			resolvePromptFromFile('exact.txt', 'fallback', { baseDir: dir, logger: (m) => logsOk.push(m) }),
			exact,
		);
		assert.deepEqual(logsOk, []);

		const logsOver = [];
		assert.equal(
			resolvePromptFromFile('over.txt', 'fallback', { baseDir: dir, label: 'promptFile', logger: (m) => logsOver.push(m) }),
			'fallback',
		);
		assert.equal(logsOver.length, 1);
		assert.match(logsOver[0], /exceeds/);
	});
});
