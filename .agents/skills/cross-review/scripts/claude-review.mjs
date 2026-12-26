#!/usr/bin/env node
/**
 * Claude Code CLI (`claude -p`) を読み取り専用権限で呼び出し、
 * `.agents/skills/cross-review/SKILL.md` の観点に沿ってレビュー結果を
 * `.reviews/latest.md` へ書き出すヘルパースクリプト。
 *
 * 使い方:
 *   node .agents/skills/cross-review/scripts/claude-review.mjs [options]
 *
 * オプション:
 *   --mode <review|final|serif>  レビュー種別 (既定: review)
 *   --target <spec>              対象コミット範囲やファイル等の補足指定
 *   --note <text>                実装側からの申し送り事項（build / check:boundaries / test 結果等）
 *   --out <path>                 出力先 (既定: <repoRoot>/.reviews/latest.md)
 *   --archive                    タイムスタンプ付きファイルにもコピー保存
 *   --timeout <seconds>          タイムアウト秒数 (既定: 300)
 *   --model <model>              Claude CLI の --model 指定
 *   --effort <level>             Claude CLI の --effort 指定
 *   --dry-run                    プロンプトと実行引数のみ表示して終了
 */

import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import process from 'node:process';

const ALLOWED_MODES = new Set(['review', 'final', 'serif']);
const DEFAULT_TIMEOUT_SEC = 300;

const ALLOWED_TOOLS = [
	'Read',
	'Grep',
	'Glob',
	'Bash(git status*)',
	'Bash(git diff*)',
	'Bash(git log*)',
	'Bash(git show*)',
].join(',');

const DISALLOWED_TOOLS = [
	'Edit',
	'Write',
	'NotebookEdit',
	'Bash(git diff*--output*)',
	'Bash(git log*--output*)',
	'Bash(git show*--output*)',
].join(',');

function parseArgs(argv) {
	const opts = {
		mode: 'review',
		target: '',
		note: '',
		out: '.reviews/latest.md',
		archive: false,
		timeout: DEFAULT_TIMEOUT_SEC,
		model: '',
		effort: '',
		dryRun: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const next = () => {
			if (i + 1 >= argv.length) {
				throw new Error(`オプション ${arg} に値が指定されていません。`);
			}
			return argv[++i];
		};

		switch (arg) {
			case '--mode':
				opts.mode = next();
				break;
			case '--target':
				opts.target = next();
				break;
			case '--note':
				opts.note = next();
				break;
			case '--out':
				opts.out = next();
				break;
			case '--archive':
				opts.archive = true;
				break;
			case '--timeout': {
				const val = Number(next());
				if (!Number.isFinite(val) || val <= 0) {
					throw new Error('--timeout には正の秒数を指定してください。');
				}
				opts.timeout = val;
				break;
			}
			case '--model':
				opts.model = next();
				break;
			case '--effort':
				opts.effort = next();
				break;
			case '--dry-run':
				opts.dryRun = true;
				break;
			case '-h':
			case '--help':
				console.log([
					'Usage: node .agents/skills/cross-review/scripts/claude-review.mjs [options]',
					'',
					'Options:',
					'  --mode <review|final|serif>  レビュー種別 (default: review)',
					'  --target <spec>              対象コミット範囲やファイル指定',
					'  --note <text>                実装側からの申し送り事項（テスト結果等）',
					'  --out <path>                 出力先 (default: .reviews/latest.md)',
					'  --archive                    履歴用ファイルにも同時保存',
					`  --timeout <seconds>          タイムアウト秒数 (default: ${DEFAULT_TIMEOUT_SEC})`,
					'  --model <model>              Claude CLI のモデル指定',
					'  --effort <level>             Claude CLI の effort 指定',
					'  --dry-run                    プロンプトと引数を確認のみ',
				].join('\n'));
				process.exit(0);
			default:
				throw new Error(`不明なオプションです: ${arg}`);
		}
	}

	if (!ALLOWED_MODES.has(opts.mode)) {
		throw new Error(`--mode は review / final / serif のいずれかを指定してください (指定値: ${opts.mode})`);
	}

	return opts;
}

function git(args, cwd) {
	try {
		return execFileSync('git', args, { encoding: 'utf8', cwd }).trim();
	} catch {
		return '';
	}
}

function buildPrompt(opts) {
	const lines = [
		'あなたはメイン開発エージェント（Neon / Antigravity）が実装した変更をクロスレビューする担当者（Claude）です。',
		'必ず `.agents/skills/cross-review/SKILL.md` と `CLAUDE.md` を読んで、その観点・ルールに従ってレビューしてください。',
		'',
		'重要: 今回は読み取り専用モードで実行されています。ファイルの編集・書き込み・コマンドによるコード実行は行わず、レビュー結果の Markdown 本文だけをそのまま出力してください（このスクリプトが `.reviews/latest.md` に保存します）。ビルド・境界チェック・単体テストの結果は実装側からの申し送りを参照してください。',
		'',
	];

	if (opts.mode === 'review') {
		lines.push(
			'## レビュー種別: 実装クロスレビュー（コミット前／作業中差分）',
			'- `git status`, `git diff`, `git diff --cached` を確認してください。',
			'- 必要に応じて直近コミット（`git log -n 5 --oneline`）や関連ファイルも確認してください。',
			'- バグ・エッジケース・公開範囲・v2 レイヤー境界（`core` / `builtin` / `extensions`）・不変条件・共通サービス/Repository の活用・テストの網羅性・ドキュメント（`docs/` および `.env.example`）を確認してください。',
		);
	} else if (opts.mode === 'final') {
		lines.push(
			'## レビュー種別: push 前最終確認（コミット済み変更）',
			'- `git status` と `git log origin/custom..HEAD --stat`（未 push コミット一覧）および各コミットの `git show` を確認してください。',
			'- コードの妥当性に加え、コミット分割（`fix` と `refactor` の分離）、コミットメッセージ形式、`[skip ci]` の誤記有無、`package.json` の `_v`（CalVer）と `docs/changelog.md` の整合性を重点的に確認してください。',
		);
	} else if (opts.mode === 'serif') {
		lines.push(
			'## レビュー種別: 藍のセリフ表現・口調チェック',
			'- `git diff` や直近コミットにおける `src/builtin/serifs.ts` / `src/extensions/serifs-ext.ts` などのセリフ変更を確認してください。',
			'- 標準セリフ（`src/builtin/serifs.ts`）と独自拡張セリフ（`src/extensions/serifs-ext.ts`）の配置分離、近い場面の既存セリフや口調・表記ルールとの整合性をレビューし、改善案があれば具体的な文言案を提示してください。',
		);
	}

	if (opts.target) {
		lines.push('', '## 対象指定', opts.target);
	}
	if (opts.note) {
		lines.push('', '## 実装側からの申し送り', opts.note);
	}

	lines.push(
		'',
		'## 出力形式',
		'`.agents/skills/cross-review/SKILL.md` の形式に従い、以下の見出し構成で簡潔に出力してください:',
		'- `## Must Fix`（該当なしなら「なし」）',
		'- `## Should Fix`（該当なしなら「なし」）',
		'- `## Nit`（該当なしなら「なし」）',
		'- `## 判定`（`OK` / `要修正` を明記し、そのままコミット・push してよいか判断を書く）',
	);

	return lines.join('\n');
}

function formatTimestamp(date) {
	const pad = (n) => String(n).padStart(2, '0');
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function writeOut(outPath, content) {
	mkdirSync(dirname(outPath), { recursive: true });
	writeFileSync(outPath, content, 'utf8');
}

function writeFailure(outPath, meta, reason, detail = '') {
	const lines = [
		`<!-- generated by claude-review.mjs | status=failed | mode=${meta.mode} | branch=${meta.branch} | head=${meta.head} | at=${meta.now.toISOString()} -->`,
		`# Cross-Review FAILED (${meta.mode})`,
		'',
		`- Branch: \`${meta.branch}\` (\`${meta.head}\`)`,
		`- Reason: ${reason}`,
		'',
		'## 判定',
		'',
		'**実行失敗（レビュー未完了）**',
	];
	if (detail.trim()) {
		lines.push('', '```text', detail.trim(), '```');
	}
	writeOut(outPath, `${lines.join('\n')}\n`);
}

function extractVerdict(body) {
	const match = body.match(/##\s*判定[\s\S]*$/);
	return match ? match[0].trim() : '';
}

async function runClaude(cliArgs, promptText, cwd, timeoutSec) {
	return new Promise((resolvePromise, rejectPromise) => {
		const child = spawn('claude', cliArgs, {
			cwd,
			stdio: ['pipe', 'pipe', 'pipe'],
			env: process.env,
		});

		let stdout = '';
		let stderr = '';
		let timedOut = false;
		let killTimer = null;

		const timer = setTimeout(() => {
			timedOut = true;
			child.kill('SIGTERM');
			killTimer = setTimeout(() => {
				child.kill('SIGKILL');
			}, 5000);
		}, timeoutSec * 1000);

		const cleanup = () => {
			clearTimeout(timer);
			if (killTimer) clearTimeout(killTimer);
		};

		child.stdout.on('data', (chunk) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', (err) => {
			cleanup();
			rejectPromise(err);
		});
		child.on('close', (code, signal) => {
			cleanup();
			resolvePromise({ code, signal, timedOut, stdout, stderr });
		});

		child.stdin.on('error', () => {});
		child.stdin.write(promptText);
		child.stdin.end();
	});
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const repoRoot = git(['rev-parse', '--show-toplevel'], process.cwd()) || process.cwd();
	const outPath = isAbsolute(opts.out) ? opts.out : resolve(repoRoot, opts.out);
	const promptText = buildPrompt(opts);

	const cliArgs = [
		'--print',
		'--no-chrome',
		'--no-session-persistence',
		'--permission-mode', 'dontAsk',
		'--tools', 'Read,Grep,Glob,Bash',
		'--allowedTools', ALLOWED_TOOLS,
		'--disallowedTools', DISALLOWED_TOOLS,
	];

	if (opts.model) {
		cliArgs.push('--model', opts.model);
	}
	if (opts.effort) {
		cliArgs.push('--effort', opts.effort);
	}

	if (opts.dryRun) {
		console.log('=== Repo Root ===');
		console.log(repoRoot);
		console.log('\n=== Output Path ===');
		console.log(outPath);
		console.log('\n=== CLI Args ===');
		console.log(JSON.stringify(['claude', ...cliArgs], null, 2));
		console.log('\n=== Prompt ===');
		console.log(promptText);
		return;
	}

	const now = new Date();
	const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot) || 'unknown';
	const head = git(['rev-parse', '--short', 'HEAD'], repoRoot) || 'unknown';
	const meta = { mode: opts.mode, branch, head, now };

	console.error(`[claude-review] mode=${opts.mode} branch=${branch} head=${head} timeout=${opts.timeout}s で Claude レビューを実行中...`);

	let result;
	try {
		result = await runClaude(cliArgs, promptText, repoRoot, opts.timeout);
	} catch (err) {
		writeFailure(outPath, meta, `claude CLI の起動に失敗しました: ${err.message}`);
		throw err;
	}

	if (result.timedOut) {
		const reason = `タイムアウトしました (${opts.timeout}秒超過)`;
		writeFailure(outPath, meta, reason, result.stderr || result.stdout);
		console.error(`[claude-review] ${reason}`);
		process.exit(124);
	}

	if (result.code !== 0) {
		const reason = `claude CLI が終了コード ${result.code} (signal=${result.signal ?? 'none'}) で失敗しました`;
		writeFailure(outPath, meta, reason, result.stderr || result.stdout);
		console.error(`[claude-review] ${reason}`);
		if (result.stderr.trim()) {
			console.error(result.stderr.trim());
		}
		process.exit(result.code ?? 1);
	}

	const body = result.stdout.trim();
	if (!body) {
		const reason = 'Claude からの出力が空でした';
		writeFailure(outPath, meta, reason, result.stderr);
		console.error(`[claude-review] ${reason}`);
		process.exit(1);
	}

	const header = [
		`<!-- generated by claude-review.mjs | status=ok | mode=${opts.mode} | branch=${branch} | head=${head} | at=${now.toISOString()} -->`,
		`# Cross-Review (${opts.mode})`,
		'',
		`- Branch: \`${branch}\` (\`${head}\`)`,
		...(opts.target ? [`- Target: ${opts.target}`] : []),
		...(opts.note ? [`- Note: ${opts.note}`] : []),
		'',
		'---',
		'',
	].join('\n');

	const content = `${header}${body}\n`;
	writeOut(outPath, content);
	console.error(`[claude-review] 保存しました: ${outPath}`);

	if (opts.archive) {
		const archivePath = resolve(repoRoot, '.reviews', `${formatTimestamp(now)}-${opts.mode}.md`);
		writeOut(archivePath, content);
		console.error(`[claude-review] アーカイブ保存しました: ${archivePath}`);
	}

	const verdict = extractVerdict(body);
	console.log(`Saved: ${outPath}`);
	if (verdict) {
		console.log(`\n${verdict}`);
	}
}

main().catch((err) => {
	console.error(`[claude-review] エラー: ${err.message}`);
	process.exit(1);
});
