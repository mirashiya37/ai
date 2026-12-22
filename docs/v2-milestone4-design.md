# AiOS v2 Milestone 4 詳細実装設計書（移行ツール・本番化・結合検証・本番切替）

> 本ドキュメントは [docs/v2-architecture.md](v2-architecture.md) の **Milestone 4（実環境結合試験 → 本番切替）** を実施するための詳細設計書です。
> 実装は本設計書のクロスレビューおよびユーザー承認後に着手し、各サブステップ単位でテスト・クロスレビュー（`--archive`）を通しながら進めます。

---

## 1. スコープと完了条件（Definition of Done）

Milestone 3 までで完成した AiOS v2（`src/core/` + `src/builtin/` + `src/extensions/` 全28モジュール・型エラー 0 件・104/104 テスト通過）を、安全に本番運用へ切り替えるための以下を完成させます。

### 完了条件（Definition of Done）
1. **双方向マイグレータ CLI と起動時自動初回移行**:
   - 移行 CLI（Step 4-1 は `src/v2-migrate.ts`、Step 4-2 で `src/migrate.ts` へ一本化）が `import` / `export` サブコマンド（`--data-dir` / `--force` / `--dry-run` / `--out-dir`）を備え、単体テスト・往復テストを通過すること。
   - `bootV2` が「未移行（`system.legacy_migrated_at` 無し）かつ DB が空かつ `data/memory.json`（または `data/trend.json`）が存在する」場合のみ初回自動移行＋バックアップコピー（`*.bak-v1-<timestamp>`）を行い、2回目以降は冪等にスキップすること。
2. **実環境同等 Docker 結合試験・往復マイグレーション検証**:
   - 本番と同じ版の Misskey コンテナを使い、**v1 起動 → JSON 生成 → v1 停止 → v2 自動移行＆起動（全28モジュール） → v2 停止 → `export` 書き戻し → v1 再起動** の往復互換を実機検証すること（同一アカウントでの v1/v2 同時接続は行わない）。
   - `AI_V2_BASE_ONLY=true`（25モジュール `v2-base` モード）および `SIGTERM` グレースフル停止（7秒ドレイン以内、終了コード 0）を実コンテナで確認すること。
3. **旧コード整理・依存スリム化・Dockerfile / CI の v2 本番化**:
   - 往復検証完了後に旧 v1 ソース（`src/ai.ts`, `src/modules/`, `src/utils/` 等）および不要依存（`canvas`, `ts-patch`, `typescript-transform-paths`, `nodemon`, `misskey-reversi` 等）を撤去し、`node:lts-slim` コンテナで `package-lock.json` を再生成すること。
   - `src/v2-index.ts` → `src/index.ts`、`src/v2-config.ts` → `src/config.ts`、`src/v2-migrate.ts` → `src/migrate.ts` へ一本化し、`tsconfig.json` から `plugins`（`ts-patch`）を外して strict 構成へ統一すること。
   - `Dockerfile` から Cairo/Pango 系 apt パッケージを削除し、`npm run build`（TS strict 0 エラー必須）をゲートにすること。
   - `.github/workflows/ci.yml` を v2 一本化（strict build + 境界チェック + 全単体テスト）すること。
4. **ドキュメント最新化とバージョン確定**:
   - `CLAUDE.md`・`AGENTS.md`・`README.md`・`.env.example`・`docs/README.md`・`docs/config.md`・`docs/testing.md`・`docs/features.md`・`docs/morph-analyzer.md`・`docs/versioning.md`・`docs/changelog.md`・`docs/v2-architecture.md` を v2 本番状態へ更新すること（`CLAUDE.md` のビルド・テスト節は Step 4-2 の旧テスト削除と同時に更新する）。
   - `package.json` の `_v` を決定済みの CalVer（`YYYY.M.PATCH`）へ更新すること（切替直前に1回だけ実施）。
5. **本番切替と退避（ユーザー最終承認後のみ実施）**:
   - 現行 `custom` を `legacy-v1` ブランチとして退避・push したうえで、`v2` を `custom` へ反映・push し、`deploy.yml` による本番デプロイおよび稼働確認を行うこと。

---

## 2. マイグレーション CLI と起動時自動移行の設計（Step 4-1）

### 2.1 CLI: `src/v2-migrate.ts`（Step 4-2 で `src/migrate.ts` へ一本化）
`src/core/db/migrator.ts` の `migrateFromLegacy` / `exportToLegacy` を操作する軽量 CLI を追加します（一般ユーザー `node` で `data/` のみ読み書き）。

```text
node ./built/migrate.js import [--data-dir <dir>] [--force] [--dry-run]
node ./built/migrate.js export [--data-dir <dir>] [--out-dir <dir>]
```
*(Step 4-1 の移行期間中は `node ./built-v2/v2-migrate.js ...` として実行)*

- **前提条件（稼働中操作の禁止）**:
  - `import --force` および `export` は **Bot コンテナを停止した状態で実行する** ことを前提とする。
  - SQLite WAL モードの未反映データを確実に取り込むため、`export` 実行前および `--force` バックアップ前に `PRAGMA wal_checkpoint(TRUNCATE)` を実行する。
- **`import` サブコマンド**:
  - 既定入力: `<dataDir>/memory.json`（任意: `<dataDir>/trend.json`）、出力: `<dataDir>/ai.db`。
  - すでに `kv_state(namespace='system', key='legacy_migrated_at')` が存在する場合、`--force` 無しでは何もせず終了コード 0 で安全スキップする。
  - `--dry-run` 時は `:memory:` DB へ試行移行し、件数・重複マージ・警告レポートのみ表示して実ファイルへ書き込まない。
  - 実移行前に、存在する `memory.json` / `trend.json` を `<file>.bak-v1-<YYYYMMDD-HHMMSS>` へコピー保存する（元ファイルは削除せず残す）。
  - `--force` 指定かつ既存 `ai.db` が存在する場合は、上書き前に `ai.db`（および存在する場合は `-wal` / `-shm`）を `ai.db.bak-before-force-<YYYYMMDD-HHMMSS>` へ退避コピーする。
- **`export` サブコマンド（緊急ロールバック用）**:
  - `<dataDir>/ai.db` に対して `PRAGMA wal_checkpoint(TRUNCATE)` 後に `exportToLegacy()` を実行し、`<outDir>`（既定は `<dataDir>`）へ `memory.json` と `trend.json` を原子的（一時ファイル → `renameSync`）に書き出す。
  - 既存の `memory.json` / `trend.json` が `<outDir>` にある場合は `<file>.bak-v2export-<YYYYMMDD-HHMMSS>` へ退避してから上書きする。

### 2.2 起動時自動初回移行（`bootV2` 内）
本番サーバでコンテナを差し替えるだけで移行できるよう、`bootV2` で `openDatabase` 直後に以下を実行します：

1. `repos.kv.get('system', 'legacy_migrated_at')` を確認。既に値があればスキップ。
2. `<memoryDir>/memory.json`（または `trend.json`）が存在するか確認。無ければ新規環境としてそのまま通常起動する。
3. DB が実質空であること（`friends` / `learned_keywords` / `reminders` / `trend_buckets` / `kv_state` の `meta`・`moduleData` がすべて 0 件）を確認する。
   - **DB が空でないのに `legacy_migrated_at` が無い場合**: 既存データの上書きを防ぐため自動移行をスキップし、警告ログ（手動で `migrate.js import --force` または退避が必要である旨）を出力して起動を継続する。
4. DB が空かつ旧 JSON が存在する場合のみ自動移行を実行する：
   - 移行前に `memory.json` / `trend.json` を `*.bak-v1-<YYYYMMDD-HHMMSS>` へバックアップコピー。
   - `migrateFromLegacy(db, { memoryPath, trendPath })` を実行し、移行件数・警告をログ出力。
   - 移行に失敗した場合は例外を送出して起動を中断し、壊れた DB で稼働させない（トランザクションロールバックにより `ai.db` も安全。`restart` ポリシーで再起動を繰り返す場合はコンテナを止めてログで原因を確認し、修正後に `migrate.js import` で手動実行する）。

---

## 3. 旧コード整理・依存スリム化・ビルド/CI 本番化（Step 4-2）

> **重要**: Step 4-1 の「v1 ⇄ v2 往復マイグレーション実機検証」が完全に終わるまで、v1 旧コードは削除しません。往復検証の完了後に Step 4-2 を実行します。

### 3.1 エントリポイント・設定ファイル・`tsconfig.json` の一本化
- `src/v2-index.ts` → `src/index.ts`、`src/v2-config.ts` → `src/config.ts`、`src/v2-migrate.ts` → `src/migrate.ts` へ改名し、`CLAUDE.md` の構成（設定スキーマは `src/config.ts`、起動は `node ./built`）と完全一致させる。
- `tsconfig.json` を現 `tsconfig.v2.json` の strict 構成（`strict: true`, `outDir: "./built"`, `target: "ES2024"`, `module: "NodeNext"`, `plugins` なし）へ一本化し、`tsconfig.v2.json` と `built-v2/` を廃止する。
- 削除する旧ファイル群:
  - `src/ai.ts`, `src/decorators.ts`, `src/friend.ts`, `src/message.ts`, `src/module.ts`, `src/serifs.ts`, `src/stream.ts`, `src/vocabulary.ts`, `src/misskey/`, `src/modules/`, `src/utils/`
  - 旧 `test/*.test.mjs`（全42本の仕様は `test/v2/*.test.mjs` へ移植済み。履歴追跡のため `test/v2/` のディレクトリ構造は維持する）

### 3.2 `package.json` 依存スリム化・スクリプト整理・ロックファイル再生成
- **実行時依存（`dependencies`）に残すもの**:
  - `@napi-rs/canvas`, `got`（`src/builtin/runtime/safe-download.ts` で使用中。切替時の挙動変化を避けるため維持）, `lokijs`（`exportToLegacy()` が実行時に `require('lokijs')` するため、本番コンテナでの緊急ロールバック `migrate.js export` を確実に動かす目的で維持）, `mfm-js`, `random-seed`, `seedrandom`, `twemoji-parser`, `ws`, `zod`
- **開発依存（`devDependencies`）へ移すもの**:
  - `typescript`, `@types/node`, `@types/lokijs`, `@types/random-seed`, `@types/seedrandom`, `@types/twemoji-parser`, `@types/ws`
- **削除する依存・設定**:
  - `canvas`（および `allowScripts` の `"canvas@3.0.0": true`）
  - `formdata-node`, `memory-streams`, `misskey-reversi`, `promise-retry`, `reconnecting-websocket`, `chalk`, `uuid`, `nodemon`, `ts-patch`, `typescript-transform-paths`
  - `@types/chalk`, `@types/promise-retry`, `@types/uuid`
  - `nodemonConfig`
- **スクリプト整理**:
  - `"build": "tsc"`（`tspc` を廃止）
  - `"start": "node ./built"`
  - `"migrate": "node ./built/migrate.js"`
  - `"test": "node --test 'test/v2/*.test.mjs'"`（旧 `jest` を置換）
  - `"check:boundaries": "node scripts/check-v2-boundaries.mjs"`
  - 移行用の `"build:v2"` / `"test:v2"` / `"start-daemon"` は廃止
- **ロックファイル再生成**: `CLAUDE.md` の手順どおり、`node_modules` の無い一時ディレクトリに `package.json` と `.npmrc` だけを置き、`node:lts-slim` コンテナ内で `npm install --package-lock-only` を実行して `integrity` 付きで生成する。

### 3.3 `Dockerfile`・`.github/workflows/ci.yml`・`docker-compose.yml` の更新
- **`Dockerfile`**:
  - `builder` ステージ: `RUN npm run build`（型エラー 0 件を必須化、`|| test -f ./built/index.js` を撤去）。
  - `runtime-deps` ステージ: `npm ci --omit=dev --no-audit --no-fund`（`devDependencies` の `typescript`・`@types/*` を本番イメージから自動除外）。
  - 最終イメージの `apt-get install`: **`tini`, `ca-certificates`, `python3` のみ**（`libcairo2`, `libpango-1.0-0`, `libpangocairo-1.0-0`, `libjpeg62-turbo`, `libgif7`, `librsvg2-2` をすべて撤去）。
  - ベースイメージのダイジェスト固定・`sudachipy==0.7.0` / `sudachidict_full==20261015`・`USER node`・`data/` 権限は維持。
- **`.github/workflows/ci.yml`**:
  - `on.push.branches: [v2]`（`custom` は `deploy.yml` が `workflow_call` で `ci.yml` を呼ぶため、`push.branches` へ `custom` を足して二重実行にならないようにする）＋ `pull_request` ＋ `workflow_call`。
  - ステップ: `npm ci` → `npm run build`（strict 0 エラー必須）→ `npm run check:boundaries` → `npm test`。
- **`docker-compose.yml`**:
  - `env_file: [{ path: .env, required: false }]` を基本とし、`config.json` マウントは移行用任意コメントへ整理。

---

## 4. 結合試験・移行リハーサル計画（Step 4-1 & Step 4-3）

| 試験項目 | 実行方式・内容 | 合格基準 |
|---|---|---|
| **T1: 往復マイグレーション実機試験** (Step 4-1) | 本番と同じ版の Misskey に対し、①現行 `Dockerfile` の v1 コンテナを起動して実データを生成（friends / learnedKeywords / learnedAdjectives / ignored / trend.json / 日時指定＋通常 reminds / timers / aichatHist / masterNickname / contexts）→ ②**v1 コンテナを停止** → ③手元で `npm run build:v2` した `built-v2/` をマウントし `node ./built-v2/v2-index.js` で v2 を起動して自動初回移行・全28モジュール動作（おみくじ・ランキング・リマインダー・あだ名・`know`・実 Sudachi）を確認 → ④**v2 コンテナを停止** → ⑤`node ./built-v2/v2-migrate.js export` で JSON 書き戻し → ⑥v1 コンテナを再起動して全データ正常読み込み・応答を確認 | 往復前後でデータ欠損 0・v1 再起動エラー 0・おみくじ同日再現性一致（同一アカウントの同時接続なし） |
| **T2: 軽量 Dockerfile ビルド＆実 Sudachi 試験** (Step 4-3) | Cairo 撤去後の新 `Dockerfile` でイメージをビルドし、①`builder`（または `deps` + `sudachi`）環境で全単体テスト（実 `sudachipy` 含む）を実行し、②最終本番イメージで起動・Skia 画像描画（chart / maze / ranking）・`node` ユーザー権限制約・イメージサイズ削減を確認 | ビルド成功・全テスト 0 skip 0 fail・最終イメージで Skia 描画＆`node` ユーザー起動正常 |
| **T3: `v2-base` 独立起動・SIGTERM 停止試験** (Step 4-3) | 新イメージで `AI_V2_BASE_ONLY=true`（25モジュール）と既定フル構成（28モジュール）の両方を実 Misskey へ接続し、`docker stop` (`SIGTERM`) でグレースフル停止を確認 | 接続・応答・7秒以内終了コード 0・WS 再接続正常 |
| **T4: 本番デプロイ構成との互換確認** (Step 4-3) | 新 `Dockerfile` の出力イメージが `CMD ["node", "./built"]`・`/ai/data`・`TZ=Asia/Tokyo`・`config.json` フォールバック・`.env` のすべてで既存運用と互換であることを確認 | 起動・ログ・終了すべて正常 |

---

## 5. バージョン方針・本番切替・ロールバック手順（Step 4-4）

### 5.1 バージョン番号（決定済み）
現行は `<upstream>-mkX.Y.Z` 形式（`2.0.1-mk6.16.0`）です。v2 本番切替時に **カレンダーバージョニング（CalVer: `YYYY.M.PATCH`、ゼロ埋めなし・Misskey 本体と同一形式）** へ移行します。
- 例: `2026.12.0` → 同月内の次リリース `2026.12.1` → 翌月 `2027.1.0`
- 運用ルール（push していない変更は1バージョンにまとめる・`docs`/`chore`/`ci`/`refactor`/`test` のみでは上げない・破壊的変更があるときは `docs/changelog.md` とコミット本文に移行手順を書く・Git タグは付けない）は従来どおり維持する。

### 5.2 本番切替・緊急ロールバック・再切替手順（ユーザー承認後に実施）
1. **退避**: 現行 `custom` ブランチの HEAD を `legacy-v1` ブランチとして作成・`origin/legacy-v1` へ push。
2. **最終クロスレビュー**: `claude-review.mjs --mode final --archive` を実行し、Must Fix 0 件を確認。
3. **本番反映（ユーザー最終承認後）**:
   - 反映前に `git log v2..custom` で `custom` 側に新しいコミットが無いことを確認する。
   - 新しいコミットが無ければ `custom` を `v2` へ fast-forward、あれば `v2` 側で merge・競合解消・再テストしたうえで `custom` へ反映して `origin/custom` へ push し、`deploy.yml` による本番デプロイを自動実行する。
4. **本番稼働確認**: 本番コンテナ起動ログで自動初回移行完了・28モジュール登録・WS 接続を確認し、メンション応答・おみくじ・`/keywords` を確認。
5. **緊急ロールバック手順（v2 → v1 切戻し）**:
   1. 稼働中の本番 v2 コンテナを停止する（`docker compose stop <service>`）。
   2. **v1 へ戻す前に、v2 イメージで** `docker compose run --rm <service> node ./built/migrate.js export --data-dir /ai/data` を実行し、最新の `ai.db` を `memory.json` + `trend.json` へ書き戻す（※代わりに移行前バックアップ `*.bak-v1-*` を復元すると、切替後に増えたデータは失われるため、原則 `export` を使う）。
   3. `custom` ブランチは force push を避け、`legacy-v1` のツリーをそのまま復元する新規コミットを作成して push する（例: `git rm -rf . && git checkout legacy-v1 -- .` または `git restore --source=legacy-v1 --staged --worktree -- .` のうえ v2 で増えた不要ファイルが残っていないことを `git diff legacy-v1` ゼロで確認してからコミットし、`deploy.yml` で v1 を再デプロイする。即時復旧が必要な場合は既存 v1 イメージのダイジェスト指定で手動起動）。
6. **ロールバック後の再切替手順（v1 → v2 やり直し）**:
   - ロールバック後の `data/ai.db` には `legacy_migrated_at` が残っているため、そのまま v2 を起動すると自動移行がスキップされ v1 期間の差分が反映されない。
   - 再切替時は本番コンテナ停止後に、①既存 `data/ai.db`（`-wal` / `-shm` 含む）を別名退避してから v2 を起動して自動初回移行を走らせる、または ②v2 イメージで `docker compose run --rm <service> node ./built/migrate.js import --data-dir /ai/data --force` を実行してから v2 を起動する。

---

## 6. サブステップ分割計画

1. **Step 4-1**: `src/v2-migrate.ts`（CLI）＋ `bootV2` 自動初回移行・バックアップ実装 ＋ 単体テスト ＋ **本番同等 Misskey での v1 ⇄ v2 往復マイグレーション実機試験（T1）**（この段階ではまだ v1 コードを残す）→ クロスレビュー → コミット
2. **Step 4-2**: 旧 v1 コード削除・`src/index.ts` / `src/config.ts` / `src/migrate.ts` & `tsconfig.json` 一本化・`package.json` / `package-lock.json`（`node:lts-slim` 再生成）・`Dockerfile`（Cairo 撤去・strict 必須）・`ci.yml`・`docker-compose.yml` 本番化・`CLAUDE.md` のビルド/テスト節更新 → クロスレビュー → コミット
3. **Step 4-3**: 新軽量 `Dockerfile` での Docker 実機結合試験（T2/T3/T4）＋ 残りドキュメント（`CLAUDE.md`, `AGENTS.md`, `README.md`, `.env.example`, `docs/README.md`, `docs/config.md`, `docs/testing.md`, `docs/features.md`, `docs/morph-analyzer.md`, `docs/versioning.md`, `docs/v2-architecture.md`）更新 → クロスレビュー → コミット
4. **Step 4-4（ユーザー最終承認後）**: バージョン確定（`_v` + `docs/changelog.md`）→ `--mode final` 最終レビュー → `legacy-v1` 退避 → `custom` へ反映・push → 本番稼働確認
