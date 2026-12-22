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

- ビルドは `npm run build`(`tspc`)、起動は `node ./built`。依存は `package-lock.json` で固定していて、CI と Dockerfile は `npm ci` で入れる。
- **`package.json` の依存を変えたら、ロックファイルも同じコミットで更新する。** 手元の npm と本番(`node:lts-slim`)の npm は版が違うことがあるので、
  `node_modules` の無い `ai` ディレクトリに `package.json` と `.npmrc` だけを置き、`node:lts-slim` のコンテナで `npm install --package-lock-only` して作る
  (`node_modules` があるディレクトリで作ると、`integrity` が欠ける)。upstream の取り込みで依存が変わったときも同じ。
- ベースイメージ(`Dockerfile` の `FROM`)は、ダイジェストで固定している。サードパーティの Actions は、
  タグでなくコミットの SHA で固定していて、コメントに版を書いている。更新するときは、新しい版を調べて SHA を差し替える(勝手には上がらない)。
- `canvas` のインストールスクリプトは、`package.json` の `allowScripts` で許可している(npm 12 以降は、許可がないと実行されず、`canvas` が動かない)。
- **v2 では TypeScript `strict: true` で型エラー 0 件を CI の必須ゲートにする**(Milestone 1 の新基盤構築完了以降)。Milestone 1 完了までの移行期間中は現行どおり、Dockerfile も CI も終了コードではなく `built/index.js` の存在と構文で判定し、変更前後で `npx tsc --noEmit` のエラー件数を比較して既存の型エラーを増やさない。
- `config.json` が無くてもビルドは通る(実行時に必要)。

## テスト

- 単体テストは `test/`(`node:test`)。`(npm run build || true) && node --test 'test/*.test.mjs'` で実行する(`npm run build` は upstream の型エラーで終了コード 2 になるため)。詳しくは [docs/testing.md](docs/testing.md)。
- 機能を追加・変更したら、テストも足すか直す。コミットの前に実行して、全部通ることを確かめる。
- 単体テストのあとは、試験した内容を抜粋して、**実際の Misskey と藍を Docker のコンテナで動かして**確かめる(本番と同じ Dockerfile のイメージ、本番と同じ版・設定の Misskey)。
  コンテナを使わないほうがよい場合は、理由を示して承認を得る。
- Sudachi・MeCab などの外部コマンドは、偽物を作って代用しない。手元に無ければ、入れるかを先に確認する。方針の詳細は [docs/testing.md](docs/testing.md) の「方針」。
- v2 の新規コード(Milestone 1 以降)では `@bindThis` を使わない(DI と関数ベース設計でテスト可能にする)。既存コードのテスト差し替えが必要な間のみ `Object.defineProperty` を使う。

## 改修の方針(v2 レイヤー境界)

- **ベース層(`src/core/` + `src/builtin/`)と独自拡張層(`src/extensions/`)を厳格に分離する**(Milestone 1 以降。[docs/v2-architecture.md](docs/v2-architecture.md))。
  - `src/core/` は `src/builtin/`・`src/extensions/` を import しない。
  - `src/builtin/` は `src/extensions/` を import しない(拡張ポイントのインターフェース経由でのみ連携する)。
  - `src/extensions/` を外しても、`src/core/` + `src/builtin/` だけで「最適化された素の藍(`v2-base`)」としてビルド・テスト・起動できる状態を保つ。
- ルーティング優先順位(`src/routing.ts`)、定時ジョブ時刻表(`src/schedule.ts`)、設定スキーマ(`src/config.ts`)、DB スキーマ(`src/core/db/`)は宣言的に集約し、全体像を1か所で把握できるようにする(Milestone 1 以降)。
- upstream 由来の不具合は、確認のうえで `fix` コミットとして `builtin/` に取り込んでよい。
- 移行期間中に既存コードを改修するときは、既存の共通関数を再発明しない(これらは Milestone 1〜3 で `src/core/` および `src/extensions/` へ統合する)。
  - `src/utils/`: `choose-pool.ts`(割合でどちらの候補から選ぶか)、`is-master.ts`(マスターの判定)、`inc-love-once-a-day.ts`(親愛度を1日1回上げる)、`notify-master.ts`(マスターにチャットで通知する)、`reply-with-mention.ts`(投稿返信時のメンション付与)、`keyword-trend.ts`(日次・週次・月次のトレンド集計)、`safe-download.ts`(制限付きの外部ダウンロード)、`neutralize-mfm.ts`(利用者が書いた文字列の MFM 無害化)
  - `src/modules/talk/`: `by-love.ts`(親愛度でセリフを選ぶ。境目の既定は 5 / -3)、`nickname.ts`(あだ名を考える・呼び名にできるか・誰のあだ名か)
  - `src/modules/keyword/`: `sudachi.ts`(Sudachi による形態素解析)、`token-filter.ts`(覚える語の判定と分類)
- コミットは機能ごとに分け、日本語で `type(scope): 内容` の形式にする(例: `feat(core): …`、`fix(builtin): …`、`refactor(ext): …`、`test(keyword): …`、`chore: …`)。
  挙動を変える修正(`fix`)と、変えない整理(`refactor`)は、同じコミットに混ぜない。
  本文には変更の理由を書く。
- 利用者が書いた文字列を藍の投稿に含める箇所は、必ず MFM サニタイズ(Milestone 1 以降は `MfmService` / 現行は `src/utils/neutralize-mfm.ts`)を通す。
- **v2 での設定管理(Milestone 1 以降)**: 環境変数(`.env`)を正とし、`config.json` は存在時のみ移行用フォールバックとする(優先順位: 環境変数 > `config.json` > 既定値)。設定項目を追加・変更したら、[docs/config.md](docs/config.md) と `.env.example` を更新する。
- 機能を追加・変更したら、[docs/features.md](docs/features.md) および必要に応じて [docs/v2-architecture.md](docs/v2-architecture.md) を更新する。

## 学習した語句(キーワード)を使うとき

仕様の詳細は [docs/features.md](docs/features.md) を参照。改修時は次の制約を守る。

- 語句を混ぜたアイテム名は `src/utils/gen-item-with-keyword.ts` の `genItemWithKeyword()` で作る。
  `vocabulary.ts` の `genItem()` は upstream のファイルで、引き継ぎコードにも使われるため変更しない。
- おみくじは「同じ人・同じ日なら同じ結果」を保つ。候補の語句は `getLearnedKeywords(ai, その日の0時)` で固定し、
  乱数の消費順も変えない。語句を消す処理(忘却など)は、日付が変わったときにだけ行う。
- 学習対象の絞り込み(人名の姓・名除外、普通名詞の条件、`EXCLUDED_ADJECTIVES`)は `src/modules/keyword/token-filter.ts`、
  固有名詞と普通名詞の比率制御(`keywordProperRate`)は `src/modules/keyword/pick-candidate.ts` に集約している。
  不適切語句の自動除外は入れず、マスターの `/forget` 運用を前提とする(形容詞のみ `EXCLUDED_ADJECTIVES` で除外)。
- 外部コマンド(Sudachi など)で大量のテキストを解析するときは、`keyword/mecab.ts` の `cmd()` を使わない。出力が大きい(約16KB以上)と、
  終わらないまま止まる(MeCab は1件ずつ呼ぶので、upstream では起きない)。`keyword/sudachi.ts` の `run()` のように `data` イベントで集める。
- `KeywordModule` は `src/index.ts` で `CoreModule` の次に置いている(マスター用コマンドを、トークなどの反応より先に処理するため)。順番を変えない。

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
