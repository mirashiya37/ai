# CLAUDE.md

`syuilo/ai`(Misskey のBot「藍」)を原点とし、自サーバ向けに再構成する `v2` ブランチ。
ドキュメントの全体像は [docs/README.md](docs/README.md)、`v2` の設計・境界・マイルストーンは [docs/v2-architecture.md](docs/v2-architecture.md) を参照。
(`config.json` の項目は [docs/config.md](docs/config.md)、独自機能の仕様は [docs/features.md](docs/features.md) / [docs/nickname.md](docs/nickname.md)、
テストは [docs/testing.md](docs/testing.md)、バージョンと履歴は [docs/versioning.md](docs/versioning.md) / [docs/changelog.md](docs/changelog.md)、
形態素解析は [docs/morph-analyzer.md](docs/morph-analyzer.md))。

## ブランチと本番反映

- `custom` が現行本番用。`v2` は再構成用の開発ブランチ(`custom` へ反映するまで本番デプロイは走らない)。`master` は upstream(`syuilo/ai`)の参照用で触らない。
- **`custom` への push は、CI → イメージのビルド → デプロイの順で、自動的に本番へ反映される。** push の前に、本番に出してよい変更か確認する(`v2` 完了時の切替は、現行 `custom` を `legacy-v1` 等で退避し、ユーザー承認後に実施する)。
- **ドキュメントだけの変更(`docs/`、`CLAUDE.md`、`AGENTS.md`、`README.md` など)をコミットするときは、メッセージに `[skip ci]` を付ける。**
  CI もデプロイも動かない。コード、Dockerfile、ワークフロー、`package.json` を含むコミットには付けない(本番に反映されなくなる)。
  **コミットメッセージのどこかにこの文字列があるだけで効く**(本文で「付けない」と説明するときも同じ。実際に起きた)。
  コードと一緒に push するコミットのメッセージには、この文字列を書かない。誤って動かなかったときは、
  `gh workflow run deploy.yml --ref custom`(または Actions の Run workflow)で手動実行する。
- **`v2` では `git merge upstream/master` による自動マージを行わない(独立管理)。** MIT ライセンスと `syuilo/ai` の著作権表示は維持し、必要な upstream の修正があれば `upstream` リモートを参照して手動移植する。

## 公開範囲(Fork は public)

- 実環境の値は、コード・ドキュメント・コミットメッセージのどこにもコミットしない。
  対象は、接続先、パス、ユーザー名、メールアドレス、認証情報など。
  必要なときは `<スタックの絶対パス>` のようなプレースホルダーで書く。
- Git 管理外のファイル(`.gitignore` 済み): `config.json`、`data/`、`font.ttf`、`.env`、`docker-compose.override.yml`、`.reviews/`。
  これらを `git add -f` で追加しない。

## ビルドと CI

- ビルドは `npm run build`(`tsc`、`strict: true` で型エラー 0 件必須)、起動は `node ./built`。マイグレーション CLI は `npm run migrate`(`node ./built/migrate.js`)。依存は `package-lock.json` で固定していて、CI と Dockerfile は `npm ci` で入れる。
- **`package.json` の依存を変えたら、ロックファイルも同じコミットで更新する。** 手元の npm と本番(`node:lts-slim`)の npm は版が違うことがあるので、
  `node_modules` の無い一時ディレクトリに `package.json` と `.npmrc` だけを置き、`node:lts-slim` のコンテナで `npm install --package-lock-only` して作る
  (`node_modules` があるディレクトリで作ると、`integrity` が欠ける)。
- ベースイメージ(`Dockerfile` の `FROM`)は、ダイジェストで固定している。サードパーティの Actions は、
  タグでなくコミットの SHA で固定していて、コメントに版を書いている。更新するときは、新しい版を調べて SHA を差し替える(勝手には上がらない)。
- 画像描画は `@napi-rs/canvas`(Skia 内蔵)を使用しており、Cairo/Pango 系システムライブラリおよび `allowScripts` は不要。
- `config.json` や `.env` が無くてもビルドは通る(実行時に必要)。

## テスト

- 単体テストは `test/v2/`(`node:test`)。`npm run build && npm run check:boundaries && npm test` で実行する。詳しくは [docs/testing.md](docs/testing.md)。
- 機能を追加・変更したら、テストも足すか直す。コミットの前に実行して、全部通ることを確かめる。
- 単体テストのあとは、試験した内容を抜粋して、**実際の Misskey と藍を Docker のコンテナで動かして**確かめる(本番と同じ Dockerfile のイメージ、本番と同じ版・設定の Misskey)。
  コンテナを使わないほうがよい場合は、理由を示して承認を得る。
- Sudachi・MeCab などの外部コマンドは、偽物を作って代用しない。手元に無ければ、入れるかを先に確認する。方針の詳細は [docs/testing.md](docs/testing.md) の「方針」。
- v2 のコードでは `@bindThis` を使わない(DI と関数ベース設計でテスト可能にする。`npm run check:boundaries` で自動検証)。

## 改修の方針(v2 レイヤー境界)

- **ベース層(`src/core/` + `src/builtin/`)と独自拡張層(`src/extensions/`)を厳格に分離する**(Milestone 1 以降。[docs/v2-architecture.md](docs/v2-architecture.md))。
  - `src/core/` は `src/builtin/`・`src/extensions/` を import しない。
  - `src/builtin/` は `src/extensions/` を import しない(拡張ポイントのインターフェース経由でのみ連携する)。
  - `src/extensions/` を外しても、`src/core/` + `src/builtin/` だけで「最適化された素の藍(`v2-base`)」としてビルド・テスト・起動できる状態を保つ。
- ルーティング優先順位(`src/routing.ts`)、定時ジョブ時刻表(`src/schedule.ts`)、設定スキーマ(`src/config.ts`)、DB スキーマ(`src/core/db/`)は宣言的に集約し、全体像を1か所で把握できるようにする(Milestone 1 以降)。
- upstream 由来の不具合は、確認のうえで `fix` コミットとして `builtin/` に取り込んでよい。
- 共通ユーティリティや拡張ロジックを再発明しない。
  - `src/core/`: `MfmService`(`mfm/index.ts`)、`SudachiMorphService`(`morph/index.ts`)、`RenderService`(`render/index.ts`)、`LlmService`(`llm/index.ts`)、`JstClock`(`clock/index.ts`)、`Scheduler`(`scheduler/index.ts`)、`EventRouter`(`router/index.ts`)
  - `src/builtin/runtime/`: `helpers.ts`(`choosePool`, `isMaster`, `incLoveOncePerDay`, `notifyMaster`, `replyWithMention`, `byLove`, `includes`, `or`)、`safe-download.ts`、`friend.ts`、`message.ts`
  - `src/extensions/`: `vocabulary-ext/`(`token-filter.ts`, `pick-candidate.ts`, `gen-item-with-keyword.ts`, `learn-trend-keywords.ts`)、`trend/`、`talk-ext/`(`nickname.ts`, `reactions.ts`)、`master-nickname/`、`llm-ext/`
- コミットは機能ごとに分け、日本語で `type(scope): 内容` の形式にする(例: `feat(core): …`、`fix(builtin): …`、`refactor(ext): …`、`test(keyword): …`、`chore: …`)。
  挙動を変える修正(`fix`)と、変えない整理(`refactor`)は、同じコミットに混ぜない。
  本文には変更の理由を書く。
- 利用者が書いた文字列を藍の投稿に含める箇所は、必ず MFM サニタイズ(`MfmService` / `neutralizeMfm`)を通す。
- **v2 での設定管理**: 環境変数(`.env`)を正とし、`config.json` は存在時のみ移行用フォールバックとする(優先順位: 環境変数 > `config.json` > 既定値)。設定項目を追加・変更したら、[docs/config.md](docs/config.md) と `.env.example` を更新する。
- 機能を追加・変更したら、[docs/features.md](docs/features.md) および必要に応じて [docs/v2-architecture.md](docs/v2-architecture.md) を更新する。

## 学習した語句(キーワード)を使うとき

仕様の詳細は [docs/features.md](docs/features.md) を参照。改修時は次の制約を守る。

- 語句を混ぜたアイテム名は `src/extensions/vocabulary-ext/gen-item-with-keyword.ts` の `genItemWithKeyword()` で作る。
  `src/builtin/vocabulary.ts` の `genItem()` は引き継ぎコードにも使われるため変更しない。
- おみくじは「同じ人・同じ日なら同じ結果」を保つ。候補の語句は `getLearnedKeywords(keywordsRepo, 当日JST0時)` で固定し、
  乱数の消費順も変えない。語句を消す処理(忘却など)は、日付が変わったときにだけ行う。
- 学習対象の絞り込み(人名の姓・名除外、普通名詞の条件、`EXCLUDED_ADJECTIVES`)は `src/extensions/vocabulary-ext/token-filter.ts`、
  固有名詞と普通名詞の比率制御(`keywordProperRate`)は `src/extensions/vocabulary-ext/pick-candidate.ts` に集約している。
  不適切語句の自動除外は入れず、マスターの `/forget` 運用を前提とする(形容詞のみ `EXCLUDED_ADJECTIVES` で除外)。
- 外部コマンド(Sudachi)は `src/core/morph/sudachi.ts` の常駐プロセス(`SudachiMorphService`)経由で実行し、大容量入力でもデッドロックしないストリーム処理を保つ。
- ルーティング優先順位は `src/routing.ts`(`V2_ROUTING_MANIFEST` / `V2_BASE_ROUTING_MANIFEST`)で宣言的に管理する(`SYSTEM_MASTER`: `core` → `keyword` → `master-nickname` を `talk` より先に配置)。順番を変えない。

## バージョン

- バージョンは `package.json` の `_v`(`<upstream>-mk<X>.<Y>.<Z>`、例: `2.0.1-mk2.1.0`)。X は破壊的変更、Y は機能追加、Z は不具合修正。
- 機能や修正を入れたときは、`_v` を上げ、[docs/changelog.md](docs/changelog.md) に追記する。**push していない変更は1つのバージョンにまとめる**
  (機能ごとのコミットでは上げず、push の直前に、前回 push した版から1回だけ、`chore:` コミットで上げる)。
  `docs`・`chore`・`ci`・`refactor`・`test` では上げない。Git のタグは付けない。
- `v2` では、本番切替時に `<upstream>-mkX.Y.Z` 形式からカレンダーバージョニング（`YYYY.M.PATCH`、ゼロ埋めなし）へ移行する方針(`v2` 開発中のバージョン確定は切替直前に行う)。
- 破壊的変更の定義や、複数の種類が混ざるときの扱いは [docs/versioning.md](docs/versioning.md) を参照。

## 実行環境

- イメージは public なので、秘密の値をイメージに入れない(`.dockerignore` で `config.json` などを除外している。Dockerfile で COPY しない)。
- コンテナの Bot は一般ユーザー(`node`)で動く。書き込めるのは `data/` だけ。ほかの場所にファイルを書く処理を足さない。
- 形態素解析は Sudachi(SudachiDict full)専用。イメージに Sudachi を組み込んでおり、MeCab は入れていない。
- コンテナは `TZ=Asia/Tokyo` で動かす。コード中の時刻(定期投稿の `getHours()` など)は日本時間で書き、
  UTC から逆算した数字にしない。TZ を外すと日付の区切りと定期投稿が9時間ずれる。

## 開発フロー(エージェントの役割分担)

Gemini(Antigravity) と Claude を連携させて開発を進める。

- **Gemini(Antigravity)**: 役割に応じてモデル帯を使い分ける。
  - **高推論(Carbon / High)**: 新機能の設計・仕様整理、複雑な不具合の原因調査、`upstream/master` マージ時の競合解消。
  - **主力(Neon / Medium)**: 日常のメイン実装(機能追加・不具合修正)、単体テストの作成・実行、Docker 動作確認、`docs/features.md` や `docs/config.md` の更新。
  - **軽量・高速(Flash)**: コードベース内の簡単な調査、定型作業(`_v`・`docs/changelog.md` の更新、コミット・push、`gh` でのデプロイ確認、軽微な修正)。
- **Claude**: 実装差分(`git diff` や直近コミット)のクロスレビュー、および藍のセリフ(`src/serifs.ts` など)の表現・口調調整を担当する。
- **クロスレビュー**: コミットや push の前に、実装担当とは別モデルで `.agents/skills/cross-review/SKILL.md` の観点に沿ってレビューする。レビュー結果の受け渡しには `.reviews/`(Git 管理外、既定は `.reviews/latest.md`)を使う。
  - **`v2` の各マイルストーンでは、実装前に詳細設計書を作成してクロスレビューを実施し、ユーザー承認を得てから実装へ進む。**
  - Gemini が実装・設計した場合は、`.agents/skills/cross-review/scripts/claude-review.mjs` で Claude CLI を読み取り専用で自動呼び出しし、**`--archive` を付けてレビュー履歴を `.reviews/` に記録保存する**(`--mode review` / `final` / `serif`)。
  - `Must Fix` と明確な `Should Fix` は Gemini が自動で修正・再テスト・再レビューまで回し(最大2回)、仕様判断(`Nit` の採否など)・設計承認・Docker テスト後の最終 `push` はユーザーに確認する。
- **同時編集しない**: 同じファイルを両方で同時に編集せず、`git diff` やコミットを区切りにして引き継ぐ。大きな改修は作業ブランチを切って進める。
