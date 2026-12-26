---
name: cross-review
description: >-
  Review uncommitted changes or recent commits in this repository against
  project-specific rules (public scope, v2 layer boundaries, 0 strict type
  errors, invariants, tests, shared services, and docs). Use when asked to
  review changes made by another model or agent (cross-review / second opinion)
  before committing or pushing to custom.
---

# Cross-Review Skill

メイン開発エージェント（Neon / Orchestrator）が実装した変更を、別モデル（Claude / Carbon 等）がセカンドオピニオンとしてプロジェクト規約に沿ってレビューする手順です。

## 1. 変更差分の把握

まず対象となる差分を確認する（ユーザーから特定のコミットやブランチ指定がある場合はそちらを優先する）。

```bash
git status
git diff
git diff --cached
```

コミット済みの変更をレビューする場合は `git log -n 5 --oneline` と `git show <commit>`（push 前最終確認なら `git log origin/custom..HEAD --stat`）を確認する。

## 2. プロジェクト固有チェックリスト

一般的なバグ・エッジケースに加えて、[CLAUDE.md](../../../CLAUDE.md) および [docs/v2-architecture.md](../../../docs/v2-architecture.md) に基づき以下の観点を必ず確認する。

### A. 公開範囲（Fork は public）
- 実環境の値（接続先、パス、ユーザー名、メールアドレス、認証情報など）がコード・ドキュメント・テスト・コミットメッセージに紛れ込んでいないか。
- エラーログやバリデーションエラーメッセージに `AI_TOKEN` や API キーなどの秘密値が露出しないようになっているか。
- `.gitignore` 対象（`config.json`, `data/`, `font.ttf`, `.env`, `docker-compose.override.yml`, `.reviews/` など）がステージされていないか。

### B. v2 レイヤー境界・不変条件
- **3層境界の厳守**:
  - `src/core/` が `src/builtin/`・`src/extensions/` を import していないか。
  - `src/builtin/` が `src/extensions/` を import していないか（拡張ポイントのインターフェース経由でのみ連携しているか）。
  - `AI_V2_BASE_ONLY=true` で `src/extensions/` を外しても `v2-base`（標準25モジュール）として成立する構造を壊していないか。
- **語彙・乱数・おみくじの不変条件**:
  - `src/builtin/vocabulary.ts` の `genItem()` を変更していないか（引き継ぎコード互換。学習語句を混ぜる場合は `src/extensions/vocabulary-ext/gen-item-with-keyword.ts` の `genItemWithKeyword()` を使う）。
  - おみくじの同日・同一ユーザー再現性（`keywordsRepo.listKeywordsLearnedBefore(当日JST0時)` / `getLearnedKeywords` と乱数消費順）を壊していないか。30日忘却（`refreshed_at` 考慮）などの削除処理が日替わり時のみに限定されているか。
- **宣言的集約と評価順**:
  - ルーティング優先順位（`src/routing.ts`: `contextHook` 最優先、`SYSTEM_MASTER` の `core` → `keyword` → `master-nickname`、および `know` → `talk` → 後続機能群の順）を崩していないか。
  - 定時ジョブ時刻表（`src/schedule.ts`）、設定スキーマ（`src/config.ts` / `src/extensions/config.ts`）、DB スキーマ（`src/core/db/schema.ts`）が宣言的集約から逸脱して分散定義されていないか。

### C. 共通サービス・実装規約
- 利用者が書いた文字列を藍の投稿に含める箇所で、必ず MFM サニタイズ（`MfmService` / `neutralizeMfm` / `mfmText`）を通しているか。
- 既存の共通サービス・ユーティリティを再発明していないか:
  - `src/core/`: `db/`（`AiDatabase`, 9種 Repository, `migrator.ts`）、`gateway/`（`MisskeyClient`, `MisskeyStream`）、`MfmService`, `SudachiMorphService`, `RenderService`, `LlmService`, `JstClock`, `CustomEmojiCatalogService`, `Scheduler`, `EventRouter`
  - `src/builtin/runtime/`: `helpers.ts`（`choosePool`, `isMaster`, `incLoveOncePerDay`, `notifyMaster`, `replyWithMention`, `byLove`, `includes`, `or`）、`safe-download.ts`, `friend.ts`, `message.ts`
  - `src/extensions/`: `vocabulary-ext/`（`token-filter.ts`, `pick-candidate.ts`, `gen-item-with-keyword.ts`, `learn-trend-keywords.ts`）、`trend/`, `llm-ext/`, `know/`, `master-nickname/`, `talk-ext/`, `reminder-ext/`, `game-ext/`, `poll-ext/`, `misc-ext/`
- `@bindThis` デコレータや旧 `@/` パスエイリアスを使っていないか（DI と関数ベース設計＋NodeNext 相対パス `.js` import に統一）。
- 永続化データの変更がある場合、SQLite Repository 経由で扱い、DB スキーマ変更時は `src/core/db/migrator.ts`（`npm run migrate -- import|export`）との整合が取れているか。`data/` 以外のパスにファイル書き込みを足していないか。
- 時刻・日付境界は `TZ=Asia/Tokyo` 前提かつ `JstClock` / `src/schedule.ts` を通じて日本時間（JST）基準で扱われているか（UTC 逆算のマジックナンバーにしていないか）。
- CPU 負荷の高い処理は `worker_threads` 等でイベントループ阻害を防ぎ、`SIGTERM` グレースフル停止（ドレイン・WS 切断・SQLite クローズ）を壊していないか。
- セリフを追加・変更した場合、標準由来は `src/builtin/serifs.ts`、独自機能・拡張由来は `src/extensions/serifs-ext.ts` に適切に分離されているか。

### D. ビルド・境界チェック・テスト
コードに変更がある場合、以下がすべて通過することを確認する（読み取り専用レビュー時は実装側からの申し送りを確認する）。

1. 必須検証ゲート（型エラー **0 件必須**・境界チェック・単体テスト）:
   ```bash
   npm run build && npm run check:boundaries && npm test
   ```
2. 機能追加・仕様変更に見合う決定的なテスト（`FakeJstClock`、`:memory:` SQLite、DI 活用）が `test/v2/` に追加・更新されているか。
3. `package.json` の依存を変更した場合、`dependencies` / `devDependencies` の分離が適切であり、`node:lts-slim` 準拠の `package-lock.json` も同じコミットで更新されているか。

### E. ドキュメント・コミット規約
- 機能を追加・変更した場合、`docs/features.md`（必要に応じて `docs/nickname.md` や `docs/v2-architecture.md`）が更新されているか。
- 設定項目を追加・変更した場合、`docs/config.md` と `.env.example` の両方が更新されているか。
- `fix`（挙動変更）と `refactor`（挙動を変えない整理）が同じコミットに混ざっていないか。コミットメッセージが `type(scope): 内容`（日本語）で理由が書かれているか。
- バージョン更新時、`package.json` の `_v`（CalVer: `YYYY.M.PATCH`）と `docs/changelog.md` が整合しているか（未 push 変更は1バージョンにまとめる）。
- コミットメッセージの `[skip ci]` の扱いが正しいか（ドキュメントのみなら付ける／コード・Dockerfile・ワークフロー・`package.json` を含むなら本文にも一切書かない）。

## 3. レビュー結果の出力形式

指摘事項は重要度順に整理し、対象ファイルと行番号を明記して簡潔に報告する。
レビュー結果の受け渡しと履歴記録には、リポジトリ直下の `.reviews/`（Git 管理外、既定は `.reviews/latest.md`、履歴は `.reviews/YYYYMMDD-HHMMSS-<mode>.md` 等）を使用する。

- **Must Fix**: バグ、公開範囲違反、境界違反、型エラー、テスト失敗、不変条件破壊など（修正必須）
- **Should Fix**: エッジケースの見落とし、ドキュメント・`.env.example` 更新漏れ、保守性の懸念など
- **Nit**: 軽微な改善提案
- **判定**: `OK` または `要修正` を明記し、そのままコミット／push して問題ないかを記載する

## 4. クロスレビュー連携手順（Neon → 別モデル）

メイン開発（Neon / Orchestrator）で実装・検証を行ったあと、別モデル（Claude CLI または Carbon 等の別モデルサブエージェント）でクロスレビューを実施する。

### Claude CLI を使う場合の実行コマンド

同梱スクリプト `.agents/skills/cross-review/scripts/claude-review.mjs` は Claude Code CLI（`claude --print`）を読み取り専用権限で呼び出し、`.reviews/latest.md`（`--archive` 指定時はタイムスタンプ付き履歴も同時保存）に出力する。

- 実装後・コミット前のクロスレビュー:
  ```bash
  node .agents/skills/cross-review/scripts/claude-review.mjs --archive --note "build / check:boundaries / test 通過済み"
  ```
- 修正後の再レビュー（申し送り付き）:
  ```bash
  node .agents/skills/cross-review/scripts/claude-review.mjs --archive --note "前回の指摘を修正し再テスト通過済み"
  ```
- Docker テスト・コミット整理後の push 前最終確認:
  ```bash
  node .agents/skills/cross-review/scripts/claude-review.mjs --mode final --archive
  ```
- セリフ（`src/builtin/serifs.ts` / `src/extensions/serifs-ext.ts` など）の口調・表現チェック:
  ```bash
  node .agents/skills/cross-review/scripts/claude-review.mjs --mode serif --archive
  ```
- 対象範囲を明示したい場合は `--target "<範囲やファイル>"` を付ける。

### 自動ループの運用ルール

1. **実行タイミング**: `npm run build && npm run check:boundaries && npm test` が通ったら、その結果を添えてクロスレビューを実行し、`.reviews/latest.md` を確認する。`src/builtin/serifs.ts` や `src/extensions/serifs-ext.ts` に変更がある場合はセリフ表現チェック（`--mode serif` 相当）もあわせて行う。スクリプトの終了コードが 0 以外のときはレビュー未完了として扱い、原因を確認する（過去のレビュー結果を使い回さない）。
2. **`Must Fix` / 明確な `Should Fix` の自動対応**: メイン開発側（Neon）で修正 → 再ビルド・境界チェック・再テスト → 再レビューまで自動で回す（自動ループは最大 2 回まで。解消しない場合や設計方針の判断が必要な場合はユーザーに相談する）。
3. **ユーザー確認を挟むポイント**:
   - `Nit` や仕様判断を伴う提案の採否（自動で決め打ちせず、簡潔に提示して確認する）。
   - Docker 動作確認と push 前最終確認（`--mode final`）が終わったあとの `git push`（本番自動反映のため必ずユーザー承認後に実行する）。
