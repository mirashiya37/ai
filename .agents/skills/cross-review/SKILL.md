---
name: cross-review
description: >-
  Review uncommitted changes or recent commits in this repository against
  project-specific rules (public scope, minimal upstream diff, type error count,
  tests, shared utilities, and docs). Use when asked to review changes made by
  another model or agent (cross-review / second opinion) before committing or
  pushing to custom.
---

# Cross-Review Skill

別モデル・別エージェント（Claude / Gemini）が実装した変更を、セカンドオピニオンとしてこのプロジェクトのルールに沿ってレビューする手順です。

## 1. 変更差分の把握

まず対象となる差分を確認する（ユーザーから特定のコミットやブランチ指定がある場合はそちらを優先する）。

```bash
git status
git diff
git diff --cached
```

コミット済みの変更をレビューする場合は `git log -n 5 --oneline` と `git show <commit>` を確認する。

## 2. プロジェクト固有チェックリスト

一般的なバグ・エッジケースに加えて、以下の観点を必ず確認する。

### A. 公開範囲（Fork は public）
- 実環境の値（接続先、パス、ユーザー名、メールアドレス、認証情報など）がコード・ドキュメント・テスト・コミットメッセージに紛れ込んでいないか。
- `.gitignore` 対象（`config.json`, `data/`, `font.ttf`, `.env`, `docker-compose.override.yml` など）がステージされていないか。

### B. v2 レイヤー境界・不変条件
- `src/core/` が `src/builtin/`・`src/extensions/` を import していないか、`src/builtin/` が `src/extensions/` を import していないか（Milestone 1 以降）。
- `src/vocabulary.ts`（または `src/builtin/vocabulary.ts`）の `genItem()` を変更していないか（語句を混ぜる場合は `genItemWithKeyword()` を使う）。
- ルーティングの優先順位（`contextHook` 最優先、`KeywordModule` は `CoreModule` の直後、`TalkModule` と前後モジュールの順）を崩していないか。

### C. 共通ユーティリティ・実装規約
- 利用者が書いた文字列を藍の投稿に含める箇所で MFM サニタイズ（Milestone 1 以降は `MfmService` / 現行は `src/utils/neutralize-mfm.ts`）を通しているか。
- 移行期間中に既存の共通関数（`choose-pool.ts`, `is-master.ts`, `inc-love-once-a-day.ts`, `notify-master.ts`, `reply-with-mention.ts`, `keyword-trend.ts`, `safe-download.ts`, `by-love.ts`, `nickname.ts`, `sudachi.ts`, `token-filter.ts`）を再発明していないか。
- v2 の新規コード（Milestone 1 以降）で `@bindThis` を使っていないか。既存コードの `@bindThis` メソッドに直接代入していないか（テストでの差し替えは `Object.defineProperty` を使う）。
- 書き込み処理がある場合、`data/` 以外のパスに書いていないか。
- 時刻判定は `TZ=Asia/Tokyo`（日本時間）前提で書かれているか。
- キーワード学習・おみくじ関連では、同日同一ユーザーの再現性（`getLearnedKeywords(ai, その日の0時)`・乱数消費順）を壊していないか。

### D. ビルド・型・テスト
コードに変更がある場合、必要に応じて以下を実行または結果を確認する。

1. ビルド・レイヤー境界チェック・単体テスト:
   ```bash
   npm run build && npm run check:boundaries && npm test
   ```
2. TypeScript `strict: true` で型エラー 0 件であること:
   - `npx tsc --noEmit` がエラー 0 件で通過することを確認する。
3. 機能追加・仕様変更に見合うテストが `test/v2/` に追加・更新されているか。
4. `package.json` の依存を変更した場合、`package-lock.json` も同じコミットで更新されているか。

### E. ドキュメント・コミット規約
- 機能を追加・変更した場合、`docs/features.md` が更新されているか。
- `config.json` の項目を追加した場合、`docs/config.md` が更新されているか。
- `fix`（挙動変更）と `refactor`（挙動を変えない整理）が同じコミットに混ざっていないか。
- コミットメッセージの `[skip ci]` の扱いが正しいか（ドキュメントのみなら付ける／コード・Dockerfile・ワークフロー・`package.json` を含むなら本文にも一切書かない）。

## 3. レビュー結果の出力形式

指摘事項は重要度順に整理し、対象ファイルと行番号を明記して簡潔に報告する。
別モデル・別エージェントへ修正を引き継ぐ場合は、リポジトリ直下の `.reviews/`（Git 管理外）に書き出す（既定ファイル名は `.reviews/latest.md`、履歴を残したい場合は `.reviews/YYYYMMDD-<topic>.md`）。

- **Must Fix**: バグ、公開範囲違反、テスト失敗、型エラー増加、ルール違反など（修正必須）
- **Should Fix**: エッジケースの見落とし、ドキュメント更新漏れ、保守性の懸念など
- **Nit**: 軽微な改善提案
- **判定**: そのままコミット／push して問題ないか、修正後に再確認すべきかを明記する

## 4. 自動連携手順（Gemini → Claude CLI）

Gemini（Antigravity）が実装を担当した場合、同梱スクリプト `.agents/skills/cross-review/scripts/claude-review.mjs` を使って Claude Code CLI（`claude -p`）を読み取り専用権限で直接呼び出し、`.reviews/latest.md` にレビュー結果を自動保存する。

### 実行コマンド

- 実装後・コミット前のクロスレビュー:
  ```bash
  node .agents/skills/cross-review/scripts/claude-review.mjs
  ```
- 修正後の再レビュー（申し送り付き）:
  ```bash
  node .agents/skills/cross-review/scripts/claude-review.mjs --note "前回の指摘を修正済み"
  ```
- Docker テスト・コミット整理後の push 前最終確認:
  ```bash
  node .agents/skills/cross-review/scripts/claude-review.mjs --mode final
  ```
- セリフ（`src/serifs.ts` など）の口調・表現チェック:
  ```bash
  node .agents/skills/cross-review/scripts/claude-review.mjs --mode serif
  ```
- 履歴も残したい場合は `--archive`、対象範囲を明示したい場合は `--target "<範囲やファイル>"` を付ける。

### 自動ループの運用ルール

1. **自動実行タイミング**: 実装・ビルド・型エラー件数確認・単体テストが通ったら、その結果を `--note` に添えて Gemini が自動で `claude-review.mjs` を実行し、`.reviews/latest.md` を読み取る。`src/serifs.ts` に変更がある場合は `--mode serif` も実行する。終了コードが 0 以外のときはレビュー未完了として扱い、原因を確認する（過去のレビュー結果を使わない）。
2. **`Must Fix` / 明確な `Should Fix` の自動対応**: Gemini が自動で修正 → 再ビルド・再テスト → `claude-review.mjs` で再レビューまで回す（自動ループは最大 2 回まで。解消しない場合や設計方針の判断が必要な場合はユーザーに相談する）。
3. **ユーザー確認を挟むポイント**:
   - `Nit` や仕様判断を伴う提案の採否（自動で決め打ちせず、簡潔に提示して確認する）。
   - Docker 動作確認と `--mode final` の最終確認が終わったあとの `git push`（本番反映のため必ずユーザー承認後に実行する）。
