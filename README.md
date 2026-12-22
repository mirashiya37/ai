<h1><p align="center"><img src="./ai.svg" alt="藍" height="200"></p></h1>
<p align="center">An Ai for Misskey (v2). <a href="./torisetu.md">About Ai</a></p>

## これなに
Misskey用の日本語Botです（`syuilo/ai` を原点とした自サーバ向け再構成版）。
詳細な仕様・設定項目・運用ドキュメントは [docs/README.md](docs/README.md) を参照してください。

## インストール（ローカル実行）
> Node.js 24 以上と npm、形態素解析を使う場合は Sudachi (`sudachipy` + `SudachiDict full`) が必要です。

1. リポジトリを `git clone` します。
2. `.env.example` を `.env` にコピーし、`AI_HOST`・`AI_TOKEN` などを設定します（既存の `config.json` も移行用フォールバックとして読み込み可能。優先順位は 環境変数 > `config.json` > 既定値。詳細は [docs/config.md](docs/config.md)）。
3. 以下でビルド・起動します：
   ```sh
   npm ci
   npm run build
   npm start
   ```

## Docker で動かす（推奨）
> Docker Compose v2.24 以上を推奨します（`env_file.required: false` を使用）。本番イメージには `sudachipy` + `SudachiDict full` と `@napi-rs/canvas` (Skia) が同梱されています。

1. リポジトリを `git clone` します。
2. `.env.example` を `.env` にコピーして必要項目を設定します（または移行用に `docker-compose.yml` の `config.json` マウントを有効化）。
3. `docker compose up -d --build` でビルド・起動します。

## フォント
チャート・迷路・ランキング画像描画にはフォントが必要です。フォントは同梱されていないため、`font.ttf` をリポジトリ直下に配置してください。

## 記憶とデータ移行
藍 v2 は記憶の永続化に Node.js 標準の SQLite (`node:sqlite`、WAL モード) を使用し、`data/ai.db` に保存します。
- v1 の `data/memory.json`（および `data/trend.json`）が存在する環境で初回起動すると、既存 JSON を `*.bak-v1-*` にバックアップしたうえで自動的に `data/ai.db` へ移行します。
- 手動移行・ロールバック書き戻しには `npm run migrate -- import|export`（`node ./built/migrate.js`）を使用します。

## ライセンス
MIT

## Awards
<img src="./WorksOnMyMachine.png" alt="Works on my machine" height="120">
