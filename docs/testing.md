# テスト

単体テストは `test/v2/` に集約している。Node 標準の `node:test` で書いており、テスト用の追加依存はない。
TypeScript を `strict: true` でビルドした `built/` を読み込んで検証する。

## 方針

1. **単体テスト**(`test/v2/`)で、変更した処理・レイヤー境界・不変条件を確かめる。
2. **機能試験**: 変更した機能ごとに、実際の Misskey や本番同一の `Dockerfile` でビルドした Docker コンテナで動作を確かめる。
   そうしないほうがよい場合は、理由を示して承認を得てから行う。
3. **偽物を作らない。** 形態素解析(`sudachipy`)のような外部コマンドは偽物で代用せず、本物を使う。
   ホスト環境に `sudachipy` が無い場合、実 Sudachi テストのみ skip される。`AI_REQUIRE_SUDACHI=true` を指定すると skip を許さず必須検証になるため、PR 等では `.github/workflows/ci.yml` の `docker-test` ジョブ、本番デプロイでは `.github/workflows/deploy.yml` の `build` ジョブ内(GHCR push 前)で、ビルドした本番イメージそのものに対して全件(0 skip / 0 fail)通過を自動検証する。
4. 機能試験で分かったことは、単体テストへ追加して回帰を防ぐ。

## 実行

```sh
npm run build && npm run check:boundaries && npm test
```

- `npm run build`: `tsc`（`strict: true`、型エラー **0 件必須**）で `built/` へ出力する。
- `npm run check:boundaries`: `scripts/check-v2-boundaries.mjs` でレイヤー境界（`core` / `builtin` / `extensions`）と `@bindThis` 禁止を検証する。
- `npm test`: `node --test 'test/v2/*.test.mjs'` を実行する（CI でも同一コマンドを実行）。
- `config.json` や `.env` が無い環境でも全テストが独立して実行できる（DB は `:memory:`、設定・時刻・通信は DI で差し替え）。
- `test/` は `.dockerignore` で除外しているため、本番イメージには含まれない。CI / デプロイ(および手動実行)では、`test/v2` と `.env.example` を読み取り専用マウントし、`AI_REQUIRE_SUDACHI=true` を付けて `node --test 'test/v2/*.test.mjs'` を実行する。

## テスト一覧（`test/v2/`）

| カテゴリ | ファイル | 主な検証対象 |
|---|---|---|
| **Core 基盤** | `config.test.mjs` | `.env` 優先・`config.json` フォールバック・Zod 検証・秘密値秘匿・`.env.example` 同期 |
| | `db.test.mjs` | SQLite WAL 接続・DDL スキーマ・全 Repository CRUD |
| | `migrator.test.mjs` | LokiJS (`memory.json` + `trend.json`) ⇄ SQLite 双方向往復変換・実 `lokijs` 読み込み |
| | `v2-migrate.test.mjs` | `src/migrate.ts` CLI (`import` / `export` / `--dry-run` / `--force`) と起動時自動初回移行・バックアップ保護 |
| | `event-router.test.mjs` | 優先度ステージ順ルーティング・`contextHook` 最優先・`followers` → `specified` 公開範囲 |
| | `gateway.test.mjs` | `MisskeyClient` (トークン秘匿・リトライ) / `MisskeyStream` (多重化・再接続) |
| | `jst-clock.test.mjs` | TZ 非依存 JST 日付部品・当日 0 時・月末日判定 |
| | `mfm-service.test.mjs` | `neutralizeMfm` / `stripMfm` ゴールデンベクタ一致・`mfmText` |
| | `scheduler.test.mjs` | JST 日次ジョブ・旧日付キー互換・リトライ・SQLite 永続タイマー |
| | `services.test.mjs` | Sudachi パース・実 `sudachipy` 常駐処理(16KB 超含む)・Skia 描画・LLM・絵文字カタログ |
| **Builtin 標準25モジュール** | `builtin-runtime.test.mjs` | `AiRuntime`・`FriendHandle`・`BuiltinMessage`・`helpers`・`genItem()` 決定性 |
| | `safe-download.test.mjs` | `downloadBuffer` / `url2base64` / `url2json` の BlockList・DNS 解決・リダイレクト・サイズ上限・タイムアウト制限 |
| | `builtin-modules-step1.test.mjs` | `core` / `ping` / `dice` / `emoji` / `follow` / `welcome` / `sleep-report` / `server` |
| | `builtin-modules-step2.test.mjs` | `talk` / `birthday` / `valentine` / `timer` / `reminder` / `noting` / `poll` |
| | `builtin-modules-step3.test.mjs` | `fortune` (同日乱数再現性) / `guessing-game` / `kazutori` / `reversi` (実 ESM Worker) |
| | `builtin-modules-step4.test.mjs` | `maze` (ゴールデンハッシュ & Skia 描画) / `chart` / `keyword` / `check-custom-emojis` / `emoji-react` / `aichat` |
| **Extensions 独自拡張** | `step3-hooks.test.mjs` | Builtin ⇄ Extensions 拡張ポイント契約検証 |
| | `ext-serifs.test.mjs` | 独自セリフ表記ルール（三点リーダー・波線・感嘆符・末尾空白） |
| | `ext-vocabulary.test.mjs` | 語句・形容詞フィルタ、比率制御、15〜45分ジッター、`genItemWithKeyword`、`/keywords`・`/forget`・30日忘却 |
| | `ext-trend.test.mjs` | トレンド収集、日/週/月ランキング集計・Skia 描画・トップ10強制学習 |
| | `ext-llm.test.mjs` | Gemini モデル切替・ローカル限定・カスタム絵文字連携・Gemini 独り言 |
| | `ext-know.test.mjs` | 「〇〇って知ってる？」照合・繰り返し・リモート応答・15%学習 |
| | `ext-master-nickname.test.mjs` | `/nickname` コマンド・MiAuth トークン権限検証・承認フロー |
| | `ext-talk.test.mjs` | 独自反応・親愛度閾値・あだ名提案/引き直し・マスターあだ名連携 |
| | `ext-reminder-game-poll-misc.test.mjs` | リマインダー日時指定/催促・数取り自動開催・アンケートリマインド・絵文字20件分割・定時オーバーライド |
| **統合・起動** | `v2-base-integration.test.mjs` | `v2-base`（標準25モジュール）起動・応答・グレースフル停止 |
| | `v2-full-integration.test.mjs` | フル構成（全28モジュール）起動・優先度応答・`node ./built` / `node ./built/migrate` 直接起動検証 |

## 書くときの注意

- **確率で決まる処理は乱数生成器を DI 注入するか、回数を十分に取って標準偏差の5倍以上の許容幅を持たせる。**
- **時計は `FakeJstClock` を注入して差し替える。** 実時間の待機を避け、日付境界や月末日を決定的に検証する。
- **v2 では `@bindThis` を使わない。** テスト時の差し替えはコンストラクタ・オプションの DI で行う。
- テストファイル(`.test.mjs`)は `tsc` の対象外。型エラー 0 件のゲートは `src/**/*` にかかる。
