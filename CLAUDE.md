# CLAUDE.md

`syuilo/ai`(Misskey のBot「藍」)を原点とし、自サーバ向けに再構成した AiOS v2 リポジトリ。
ドキュメントの全体像は [docs/README.md](docs/README.md)、アーキテクチャ・境界設計は [docs/v2-architecture.md](docs/v2-architecture.md) を参照。
(設定項目は [docs/config.md](docs/config.md)、独自機能の仕様は [docs/features.md](docs/features.md) / [docs/nickname.md](docs/nickname.md)、
テストは [docs/testing.md](docs/testing.md)、バージョンと履歴は [docs/versioning.md](docs/versioning.md) / [docs/changelog.md](docs/changelog.md)、
形態素解析は [docs/morph-analyzer.md](docs/morph-analyzer.md))。

## ブランチと本番反映

- `custom` が本番兼メイン開発ブランチ(AiOS v2)。`v2-base` は標準25モジュール到達点の参照ブランチ、`legacy-v1` は旧 v1 の退避ブランチ、`master` は upstream(`syuilo/ai`)の参照専用で触らない。
- **`custom` への push は、CI → イメージのビルド → デプロイの順で、自動的に本番へ反映される。** push の前に、本番に出してよい変更か必ず確認する。大きな改修は作業ブランチを切って進める。
- **ドキュメントだけの変更(`docs/`、`CLAUDE.md`、`AGENTS.md`、`README.md` など)をコミットするときは、メッセージに `[skip ci]` を付ける。**
  CI もデプロイも動かない。コード、Dockerfile、ワークフロー、`package.json` を含むコミットには付けない(本番に反映されなくなる)。
  **コミットメッセージのどこかにこの文字列があるだけで効く**(本文で「付けない」と説明するときも同じ。実際に起きた)。
  コードと一緒に push するコミットのメッセージには、この文字列を書かない。誤って動かなかったときは、
  `gh workflow run deploy.yml --ref custom`(または Actions の Run workflow)で手動実行する。
- **`git merge upstream/master` による自動マージは行わない(独立管理)。** MIT ライセンスと `syuilo/ai` の著作権表示は維持し、必要な upstream の修正があれば `upstream` リモートを参照して `src/builtin/` へ手動移植する。

## 公開範囲(Fork は public)

- 実環境の値は、コード・ドキュメント・テスト・コミットメッセージのどこにもコミットしない。
  対象は、接続先、パス、ユーザー名、メールアドレス、認証情報など。
  必要なときは `<スタックの絶対パス>` のようなプレースホルダーで書く。
- Git 管理外のファイル(`.gitignore` 済み): `config.json`、`data/`、`font.ttf`、`.env`、`docker-compose.override.yml`、`.reviews/`。
  これらを `git add -f` で追加しない。

## ビルドと CI

- ビルドは `npm run build`(標準 `tsc`、`strict: true` 等の厳格設定で**型エラー 0 件必須**)、起動は `node ./built`。旧データ取り込み CLI は `npm run migrate`(`node ./built/migrate.js`)。
- CI の必須ゲートは `npm run build && npm run check:boundaries && npm test`(ローカルでもコミット前に必ず同一コマンドを通す)。
- 本番依存(`dependencies`)と開発・ビルド専用依存(`devDependencies`)は分離している(`Dockerfile` の本番ステージは `npm ci --omit=dev`)。Node.js 24+ 標準機能(`fetch`、`FormData`、`crypto.randomUUID`、`node:sqlite`、`node:test`)で代替できる外部依存は増やさない。
- **`package.json` の依存を変えたら、`package-lock.json` も同じコミットで更新する。** 手元の npm と本番(`node:lts-slim`)の npm は版が違うことがあるので、
  `node_modules` の無い一時ディレクトリに `package.json` と `.npmrc` だけを置き、`node:lts-slim` のコンテナで `npm install --package-lock-only` して作る
  (`node_modules` があるディレクトリで作ると、`integrity` が欠ける)。
- ベースイメージ(`Dockerfile` の `FROM`)はダイジェストで固定し、サードパーティの GitHub Actions はコミット SHA で固定(コメントに版を併記)している。更新するときは新しい版を調べて差し替える。
- 画像描画は `@napi-rs/canvas`(Skia 内蔵)を使用しており、Cairo/Pango 系 OS 共有ライブラリおよび `allowScripts` は不要。
- `config.json` や `.env` が無くてもビルドと単体テストは通る(実行時に必要)。

## テスト

- 単体・結合テストは `test/v2/`(Node 標準 `node:test`)。`npm run build && npm run check:boundaries && npm test` で実行する。詳しくは [docs/testing.md](docs/testing.md)。
- 機能を追加・変更したら、テストも足すか直す。時計は `FakeJstClock`、DB は `:memory:`、通信や乱数は DI で差し替えて決定的に検証する。
- `@bindThis` デコレータや旧 `@/` パスエイリアスは使わない(DI と関数ベース設計＋NodeNext 相対パス `.js` import に統一。`npm run check:boundaries` で自動検証)。
- 形態素解析(`sudachipy`)などの外部コマンドは、偽物を作って代用しない。ホスト環境に `sudachipy` が無い場合は実 Sudachi テストのみ skip される(`AI_REQUIRE_SUDACHI=true` で必須化でき、PR 等の `ci.yml` `docker-test` および本番デプロイ `deploy.yml` のビルド直後テストでは本番イメージに対して自動検証する)。リリース前にはコンテナ内で全件(0 skip / 0 fail)通過を確認する。
- 単体テストのあとは、試験した内容を抜粋して、**実際の Misskey と藍を Docker のコンテナで動かして**確かめる(本番と同じ Dockerfile のイメージ、本番と同じ版・設定の Misskey)。
  **結合試験の実行前には、Misskey に新しい最新バージョンが出ていないか確認する。**
  コンテナを使わないほうがよい場合は、理由を示して承認を得る。

## 改修の方針(v2 レイヤー境界・基盤規約)

- **3層アーキテクチャ(`src/core/` → `src/builtin/` → `src/extensions/`)の境界を厳格に分離する**([docs/v2-architecture.md](docs/v2-architecture.md))。
  - `src/core/` は `src/builtin/`・`src/extensions/` を import しない。
  - `src/builtin/` は `src/extensions/` を import しない(拡張ポイントのインターフェース経由でのみ連携する)。
  - `AI_V2_BASE_ONLY=true` で `src/extensions/` を切り離しても、`src/core/` + `src/builtin/` だけで「最適化された素の藍(`v2-base`)」としてビルド・テスト・起動できる状態を保つ。
- **宣言的集約**: ルーティング優先順位(`src/routing.ts`)、定時ジョブ時刻表(`src/schedule.ts`)、設定スキーマ(`src/config.ts` / `src/extensions/config.ts`)、DB スキーマ(`src/core/db/schema.ts`)は宣言的に1か所へ集約し、全体像を把握しやすく保つ。
- **永続化**: データは SQLite WAL モード(`data/ai.db`、`node:sqlite`)で管理し、`src/core/db/repositories/` の型付き Repository 経由でアクセスする。DB スキーマを変更する場合は、自動マイグレーションおよび `src/core/db/migrator.ts`(`npm run migrate -- import`)との整合を確認する。
- **並列・非同期処理**: CPU 負荷の高い処理(リバーシ思考など)は `worker_threads` に分離してイベントループ阻害を防ぎ、`SIGTERM` 受信時のグレースフル停止(ドレイン・WS 切断・SQLite クローズ)を壊さない。
- **セリフの分離**: 標準機能由来のセリフは `src/builtin/serifs.ts`、独自機能・拡張セリフは `src/extensions/serifs-ext.ts` に配置する。
- upstream 由来の不具合は、確認のうえで `fix` コミットとして `src/builtin/` に取り込んでよい。
- 共通サービス・ユーティリティや拡張ロジックを再発明しない。
  - `src/core/`: `db/`(`AiDatabase`, 9種 Repository, `migrator.ts`)、`gateway/`(`MisskeyClient`, `MisskeyStream`)、`MfmService`(`services/mfm-service.ts`)、`SudachiMorphService`(`services/morph-service.ts`)、`RenderService`(`services/render-service.ts`)、`LlmService`(`services/llm-service.ts`)、`JstClock`(`services/jst-clock.ts`)、`CustomEmojiCatalogService`(`services/custom-emoji-catalog.ts`)、`Scheduler`(`scheduler/index.ts`)、`EventRouter`(`router/index.ts`)
  - `src/builtin/runtime/`: `helpers.ts`(`choosePool`, `isMaster`, `incLoveOncePerDay`, `notifyMaster`, `replyWithMention`, `byLove`, `includes`, `or`)、`safe-download.ts`、`friend.ts`、`message.ts`
  - `src/extensions/`: `vocabulary-ext/`(`token-filter.ts`, `pick-candidate.ts`, `gen-item-with-keyword.ts`, `learn-trend-keywords.ts`)、`trend/`、`llm-ext/`(`gemini-model.ts`, `gemini-note.ts`, `custom-emojis-prompt.ts`, `noting-tips.ts`)、`know/`、`master-nickname/`、`talk-ext/`(`nickname.ts`, `master-nickname-talk.ts`)、`reminder-ext/`、`game-ext/`、`poll-ext/`、`misc-ext/`
- 利用者が書いた文字列を藍の投稿に含める箇所は、必ず MFM サニタイズ(`MfmService` / `neutralizeMfm`)を通す(エラーログ等への `AI_TOKEN`・API キー等の秘密値露出も防ぐ)。
- **設定管理**: 環境変数(`.env`)を正とし、`config.json` は存在時のみ移行用フォールバックとする(優先順位: 環境変数 > `config.json` > 既定値)。設定項目を追加・変更したら、[docs/config.md](docs/config.md) と `.env.example` を必ず同じ変更で更新する(`.env.example` との同期は単体テストで検証される)。
- 機能を追加・変更したら、[docs/features.md](docs/features.md) および必要に応じて [docs/v2-architecture.md](docs/v2-architecture.md) を更新する。
- コミットは機能ごとに分け、日本語で `type(scope): 内容` の形式にする(例: `feat(core): …`、`fix(builtin): …`、`refactor(ext): …`、`test(keyword): …`、`chore: …`)。
  挙動を変える修正(`fix`)と、変えない整理(`refactor`)は、同じコミットに混ぜない。本文には変更の理由を書く。

## 学習した語句(キーワード)を使うとき

仕様の詳細は [docs/features.md](docs/features.md) を参照。改修時は次の制約を守る。

- 語句を混ぜたアイテム名は `src/extensions/vocabulary-ext/gen-item-with-keyword.ts` の `genItemWithKeyword()` で作る。
  `src/builtin/vocabulary.ts` の `genItem()` は引き継ぎコードにも使われるため変更しない。
- おみくじは「同じ人・同じ日なら同じ結果」を保つ。候補の語句は `keywordsRepo.listKeywordsLearnedBefore(当日JST0時)`(`getLearnedKeywords`)で固定し、
  乱数の消費順も変えない。語句を消す処理(30日忘却など、`refreshed_at` 考慮)は、日付が変わったときにだけ行う。
- 学習対象・ランキング集計対象の絞り込み(人名の姓・名除外、地名の扱い、普通名詞・形容詞・2トークン結合条件、`EXCLUDED_ADJECTIVES`)は `src/extensions/vocabulary-ext/token-filter.ts`、
  固有名詞と普通名詞の比率制御(`keywordProperRate`)は `src/extensions/vocabulary-ext/pick-candidate.ts` に集約している。
  不適切語句の自動除外は入れず、マスターの `/forget` 運用を前提とする(形容詞のみ `EXCLUDED_ADJECTIVES` で除外)。
- 外部コマンド(Sudachi)は `src/core/services/morph-service.ts` の常駐プロセス(`SudachiMorphService`)経由で実行し、大容量入力でもデッドロックしない非ブロッキング収集を保つ。
- ルーティング優先順位は `src/routing.ts`(`V2_ROUTING_MANIFEST` / `V2_BASE_ROUTING_MANIFEST`)で宣言的に管理する(`SYSTEM_MASTER`: `core` → `keyword` → `master-nickname`、および `know` → `talk` の順序)。順番を変えない。

## バージョン

- バージョンは `package.json` の `_v` にカレンダーバージョニング(`YYYY.M.PATCH`、ゼロ埋めなし、例: `2026.12.0`)で記載する。
- 機能追加や不具合修正を入れたときは、`_v` を上げ、[docs/changelog.md](docs/changelog.md) に追記する。**push していない変更は1つのバージョンにまとめる**
  (機能ごとのコミットでは上げず、push の直前に、前回リリースした版から1回だけ、`chore:` コミットで上げる)。
  `docs`・`chore`・`ci`・`refactor`・`test` では上げない。Git のタグは付けない。
- 破壊的変更の定義や運用詳細は [docs/versioning.md](docs/versioning.md) を参照。

## 実行環境

- イメージは public なので、秘密の値をイメージに入れない(`.dockerignore` で `.env` や `config.json` などを除外している。Dockerfile で COPY しない)。
- コンテナの Bot は一般ユーザー(`node`)で動く。書き込めるのは `data/` だけ(`data/ai.db` 等)。ほかの場所にファイルを書く処理を足さない。
- 形態素解析は Sudachi(SudachiDict full)専用。イメージに Sudachi を組み込んでおり、MeCab は入れていない。
- コンテナは `TZ=Asia/Tokyo` で動かす。コード中の時刻・日付境界は `JstClock`(`src/core/services/jst-clock.ts`)および `src/schedule.ts` を通じて日本時間(JST)基準で扱い、UTC から逆算した数字にしない。

## 開発フロー(エージェントの役割分担)

**Neon(Orchestrator)** をメイン開発軸とし、品質担保のクロスレビューに**別モデル**を組み合わせて開発を進める。

- **メイン開発 — Neon (`Orchestrator (Neon)` / Antigravity)**:
  - 要件整理・設計から実装、単体テスト(`test/v2/`)の作成・実行、Docker 動作確認、ドキュメント更新(`docs/`・`.env.example`・`docs/changelog.md`)、バージョン更新・コミット・デプロイ確認までを一貫して統括・推進する。
  - タスクの規模や性質に応じてサブエージェントへの調査・作業委譲や軽量モデル(Flash 等)の補助活用を行い、コンテキストを効率的に保つ。
- **クロスレビュー・セリフ調整 — 別モデルの活用(Claude / Carbon など)**:
  - コミットや push の前に、実装を担当した Neon とは**別モデル**を用いて `.agents/skills/cross-review/SKILL.md` の観点に沿ったセカンドオピニオン(クロスレビュー)を実施する。
  - 藍のセリフ(`src/builtin/serifs.ts` / `src/extensions/serifs-ext.ts` など)を追加・変更した場合は、表現・口調チェックもあわせて実施する。
  - レビュー結果の受け渡しと履歴管理には `.reviews/`(Git 管理外、既定は `.reviews/latest.md`)を使う。Claude CLI を用いる場合は `.agents/skills/cross-review/scripts/claude-review.mjs` を読み取り専用で呼び出し、**`--archive` を付けてレビュー履歴を `.reviews/` に記録保存する**(`--mode review` / `final` / `serif`)。別モデルのサブエージェント等でレビューする場合も同様に `SKILL.md` の観点に従い `.reviews/` に記録を残す。
  - `Must Fix` と明確な `Should Fix` はメイン開発側で修正 → 再ビルド・境界チェック・再テスト → 再レビューまで自動で回し(最大2回)、仕様判断(`Nit` の採否など)・設計承認・Docker テスト後の最終 `push` はユーザーに確認する。
- **同時編集しない**: 同じファイルを複数のエージェント・セッションで同時に編集せず、`git diff` やコミット(または分離ワークスペース)を区切りにして引き継ぐ。大きな改修は作業ブランチを切って進める。
