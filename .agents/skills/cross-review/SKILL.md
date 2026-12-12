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

### B. upstream との互換性・最小差分
- upstream のファイルに、整形・インデント・空行だけの不要な変更が入っていないか。
- `src/vocabulary.ts` の `genItem()` を変更していないか（語句を混ぜる場合は `src/utils/gen-item-with-keyword.ts` を使う）。
- `src/index.ts` で `KeywordModule` が `CoreModule` の次という順番を崩していないか。

### C. 共通ユーティリティ・実装規約
- 利用者が書いた文字列を藍の投稿に含める箇所で `src/utils/neutralize-mfm.ts` を通しているか。
- 独自の処理で既存の共通関数（`choose-pool.ts`, `is-master.ts`, `inc-love-once-a-day.ts`, `by-love.ts`, `nickname.ts`, `morph.ts`, `token-filter.ts`）を再発明していないか。
- `@bindThis` のメソッドに直接代入していないか（テストでの差し替えは `Object.defineProperty` を使う）。
- 書き込み処理がある場合、`data/` 以外のパスに書いていないか。
- 時刻判定は `TZ=Asia/Tokyo`（日本時間）前提で書かれているか。
- キーワード学習・おみくじ関連では、同日同一ユーザーの再現性（`getLearnedKeywords(ai, その日の0時)`・乱数消費順）を壊していないか。

### D. ビルド・型・テスト
コードに変更がある場合、必要に応じて以下を実行または結果を確認する。

1. ビルドと単体テスト:
   ```bash
   npm run build && node --test 'test/*.test.mjs'
   ```
2. 型エラー件数が増えていないことの確認（upstream 起因の既存エラーは直さない）:
   - 変更前後で `npx tsc --noEmit` のエラー件数を比較する。
3. 機能追加・仕様変更に見合うテストが `test/` に追加・更新されているか。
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
