# AiOS v2 Milestone 3 詳細実装設計書（`src/extensions/` 独自拡張の搭載）

> 本ドキュメントは [docs/v2-architecture.md](v2-architecture.md) の **Milestone 3（Phase B: `src/extensions/` 独自拡張の搭載）** を実装するための詳細設計書です。
> 実装は本設計書のクロスレビューおよびユーザー承認後に着手し、各サブステップ単位でテスト・クロスレビュー（`--archive`）を通しながら進めます。

---

## 1. スコープと完了条件（Definition of Done）

Milestone 2 で完成した「素の最適化された藍（`v2-base`）」に対し、自サーバ固有の全独自機能を **ベース層（`src/core/`・`src/builtin/`）を汚さず `src/extensions/` に分離搭載** し、現行 `custom`（`2.0.1-mk6.16.0`）の全28モジュール・全独自仕様を 100% 再現します。

### 完了条件（Definition of Done）
1. `tsconfig.v2.json`（`src/extensions/**/*` を追加）で **型エラー 0 件** であること。
2. `scripts/check-v2-boundaries.mjs` を `src/extensions/` へ拡張し、以下を強制すること:
   - `src/core/` は `src/core/` のみ import 可能。
   - `src/builtin/` は `src/core/` と `src/builtin/` のみ import 可能（`src/extensions/` を一切 import しない）。
   - `src/extensions/` は `src/core/`・`src/builtin/`・`src/extensions/` のみ import 可能（現行 `src/modules/`・`src/utils/`・`@/`・`src/` 直下は禁止）。
   - 全 v2 レイヤーで `@bindThis` 禁止。
3. **`v2-base` 独立性不変条件**: `src/extensions/` を渡さずに `V2_BASE_ROUTING_MANIFEST` で起動した場合、引き続き 25 モジュールの `v2-base` として完全にビルド・テスト・起動できること。
4. **全28モジュール結合**: `V2_ROUTING_MANIFEST`（25標準 + 3独立拡張 `trend` / `know` / `master-nickname`）と登録モジュールが 1対1 完全一致し、ルーティング優先順位（`core` → `keyword` → `master-nickname` → `aichat` → `reminder` → `know` → `talk` → 後続13モジュール、および `passiveOnly` 8モジュール＝計28モジュール）が 100% 維持されること。
5. **不変条件・回帰テスト全通過**:
   - 現行 `test/*.test.mjs`（42本）で検証している全独自仕様が `test/v2/` へ移植され、全件 PASS すること（§5 の対応表と1本も漏れなく一致）。
   - **おみくじ（`fortune`）現行完全一致回帰テスト**: `vocabulary-ext` の内部関数 `genItemWithKeyword()` が、同一 seed・同一学習語句セット（`id` 順と `learnedAt` 順が異なるデータおよび同一 `learnedAt` の複数語句を含む）に対して現行 `built/utils/gen-item-with-keyword.js` と **100% 一致** し、かつ `itemProvider` 出力が `ctx.mfm.neutralize(raw)` と一致する（`rng()` を追加消費しない）ことを検証すること。
   - **ランキング画像描画（Skia）**: 自動テストで PNG シグネチャ・解像度 `1280x768`・`rankItems` / `formatRankingAlt` の現行一致を検証し、Cairo 版との目視比較は Step 3-4 の Docker 結合試験で実施すること。
   - **MFM サニタイズ**: ユーザー由来文字列を投稿に含めるすべての拡張箇所で `ctx.mfm.neutralize` を通すこと。
6. 既存ビルドおよび既存テスト 42 ファイル（`test/*.test.mjs`）が引き続き全通過すること。
7. 関連ドキュメント（`docs/v2-architecture.md`, `docs/testing.md`, `docs/config.md`, `.env.example`, 必要に応じて `docs/features.md`）が最新化されていること。

---

## 2. ディレクトリ構成と設定・ファクトリ設計

```text
src/extensions/
├── index.ts                 # createExtensions(extConfig) -> { modules: [trend, know, master-nickname], points: ExtensionPoints }
├── config.ts                # ExtensionsConfig 構造型(src/v2-config.ts で extensionsConfigSchema とのコンパイル時代入互換を検証)
├── serifs-ext.ts            # 独自追加・上書きセリフ辞書(builtin/serifs.ts との差分のみ)
├── vocabulary-ext/          # Step 3-1: 語句学習拡張・忘却・管理コマンド・genItemWithKeyword
│   ├── token-filter.ts      # 固有名詞/普通名詞/形容詞/2トークン結合/人名除外/トレンド対象判定
│   ├── pick-candidate.ts    # 固有名詞比率制御(keywordProperRate)＋長い語優先
│   ├── gen-item-with-keyword.ts # 学習語句・形容詞を混ぜたアイテム生成(ソート順・乱数消費順完全互換)
│   ├── learn-trend-keywords.ts  # ランキングトップ10強制学習・refreshedAt 更新
│   └── index.ts             # KeywordPolicy + itemProvider + 0時忘却/日次レポートジョブ
├── trend/                   # Step 3-1: 独立モジュール 'trend' + 23時ランキング描画・投稿
│   ├── render-ranking.ts    # Skia(@napi-rs/canvas) 1280x768 ランキング画像描画・rankItems・formatRankingAlt
│   ├── ranking-job.ts       # 23時日/週/月まとめ投稿・失敗時復元＆3回リトライ・トップ10強制学習
│   └── index.ts             # 独立モジュール 'trend'(10分おきグローバルTL収集・Bot除外・untilId遡り・10分1回/人制限・NFKC表記ゆれ統合・OOVカタカナ集計)
├── llm-ext/                 # Step 3-2: Gemini モデル切替・ローカル限定・外部プロンプト・カスタム絵文字・Gemini独り言
│   ├── gemini-model.ts      # モデルID解決・不正値フォールバック
│   ├── custom-emojis-prompt.ts # 入力絵文字エイリアス補足・出力捏造/センシティブ除去・関連優先選出
│   ├── gemini-note.ts       # Gemini 独り言生成(30%・5時間帯切り口重複回避・ヒント25%・外部プロンプトファイル・MFM無害化)
│   └── index.ts             # AiChatPolicy(モデル切替・ローカル限定・promptFile連携・絵文字入力/出力) + NotingPolicy(21%・40%アイテム枠・30%Gemini)
├── know/                    # Step 3-2: 独立モジュール 'know'(「〇〇って知ってる？」)
│   ├── parse.ts             # 質問抽出・除外条件
│   ├── gemini.ts            # 5% Gemini 豆知識プロンプト構築・サニタイズ
│   └── index.ts             # NFKC照合(名詞+形容詞語幹)・同日繰り返し4段階・5%新規学習・マスター通知
├── master-nickname/         # Step 3-3: 独立モジュール 'master-nickname'
│   ├── commands.ts          # /nickname サブコマンド解析
│   ├── token-check.ts       # MiAuth トークン権限検証(最小権限のみ許可)
│   ├── miauth.ts            # MiAuth URL 生成・チェック
│   └── index.ts             # チャット限定コマンド・承認フロー・表示名更新・resolveFriendName 連携
├── talk-ext/                # Step 3-3: talk 拡張(追加18反応・あだ名提案・「何覚えた？」)
│   ├── nickname.ts          # あだ名提案・呼び名可否・引き直し・他人/藍/本人判定
│   ├── master-nickname-talk.ts # マスターあだ名提案・制限・通知連携
│   └── index.ts             # talkReactions + talkContextHook
├── reminder-ext/            # Step 3-4: リマインダー拡張
│   ├── parse-when.ts        # 日本語日時パース(相対・今日/明日・日付・時刻・年またぎ)
│   └── index.ts             # 24時間4段階催促・61回目以降10%忘却・日時指定1回通知・引用元削除自動解除
├── game-ext/                # Step 3-4: リバーシ・数取り・数当て拡張
│   └── index.ts             # reversi(強さ0〜5・既定3・#aiReversi)・kazutori(15分・起動時+1時間おき8〜23時5%自動開催・5分/1分リマインド)・onGameWin(1日1回親愛度UP)
├── poll-ext/                # Step 3-4: アンケート拡張
│   └── index.ts             # 2割「最近覚えた言葉」アンケート・残り5分純粋RN/1分引用RNリマインド
└── misc-ext/                # Step 3-4: 絵文字チェック・emoji-react・時刻オーバーライド
    └── index.ts             # check-custom-emojis(20件CW分割・返信チェーン・権限エラーマスター通知)・emoji-react(30分キャッシュ実在照合・2種以上キャンセル・初回取得失敗時の安全側動作)・scheduleOverrides(chart 22時 / maze 20時 / check-custom-emojis 8時)
```

### 設定スキーマとの型整合・`src/v2-index.ts` の起動モード
- **型ドリフト防止**: `src/extensions/config.ts` に構造型 `ExtensionsConfig` を定義し、`src/v2-config.ts` 側で `type _AssertExtensionsConfigCompat = z.infer<typeof extensionsConfigSchema> extends ExtensionsConfig ? true : never` のようなコンパイル時アサーションを置いて、スキーマと拡張側型定義の乖離を `tsc` で機械検出する。
- **23時ランキングの配置**: 23時ランキングジョブはトレンド集計と密結合のため `src/extensions/trend/ranking-job.ts` に配置し、`src/schedule.ts`（`chart.daily-trend-ranking`）および `docs/v2-architecture.md` の記載を Step 3-1 実装時に同期更新する。
- **フル版 vs `v2-base` 起動切替**:
  - `bootV2({ baseOnly?: boolean })` は既定でフル版（`V2_ROUTING_MANIFEST` + `createBuiltinModules()` + `createExtensions(config)`、バージョン表記 `${pkg._v}-v2`）を起動する。
  - `options.baseOnly === true` または環境変数 `AI_V2_BASE_ONLY=true` 指定時は `src/extensions/` を一切組み込まない `v2-base`（`V2_BASE_ROUTING_MANIFEST`、バージョン表記 `${pkg._v}-v2-base`）として起動する。`AI_V2_BASE_ONLY` は Step 3-4 で `src/v2-config.ts`（スキーマ・`V2_ENV_MAP`）・`docs/config.md`・`.env.example` の3か所へ一元追加する。
  - 既存の `test/v2/v2-base-integration.test.mjs` は `AiRuntime` + `createBuiltinModules()` + `V2_BASE_ROUTING_MANIFEST` を直接組み立てるため変更の影響を受けず、`v2-base` 独立性の回帰テストとしてそのまま維持する。

---

## 3. ベース層（`ExtensionPoints` / `builtin` / `core`）への最小限の拡張追加

Step 3-0 で、Milestone 2 のベース層へ以下の最小限の拡張フックを追加します（`v2-base` 既定挙動は一切変えず、未指定時はすべて no-op）：

| 対象 | 追加する拡張ポイント / API | 責務と既存フックとの関係 |
|---|---|---|
| `ExtensionPoints` / `talk` | `talkContextHook?: ContextHook` | `talk-ext` のあだ名提案コンテキスト（「はい」「いいえ」「やだ、別の」・チャット期限付き待ち受け）。`talk` モジュールの `install()` から `contextHook` として公開し、未指定時は `undefined`。 |
| `KeywordPolicy` / `keyword` | `runLearn?: (ctx: BuiltinModuleContext, rng: () => number) => Promise<void>` | `Scheduler` の `minIntervalMs..maxIntervalMs` ジッター枠内で呼ばれる学習本体フック。**`runLearn` が指定された場合、`keyword` の標準学習（`filterCandidates`・`onLearnedNote` 経路）の代わりに `runLearn` を実行する**（普通名詞/形容詞/2トークン結合/比率制御/フォロー中リアクション一式を `vocabulary-ext` へ完全委譲）。 |
| `AiChatPolicy` / `aichat` | `prepareQuestion?: (question: string, ctx: BuiltinModuleContext) => Promise<string> \| string` | `llm-ext` による入力質問中のカスタム絵文字エイリアス補足（`preparePrompt`・`postProcessReply` と対になる入力前処理）。 |
| `PollPolicy` / `poll` | `onTimeout?: (data: unknown, ctx: BuiltinModuleContext) => Promise<boolean>` | 移行済み `memory.json` の `timers` は `module: 'poll'` で保存されるため、`onPollPosted` で登録した残り5分（純粋RN）・残り1分（引用RN）リマインドも `poll` モジュールの `timeoutCallback` に届く。`data` に `kind` (`'remind5m' \| 'remind1m'`) があればリマインド、`title` があれば結果発表として判別し、`endsAt` を過ぎて遅延発火したリマインドはスキップする（現行 `poll-reminder` テストで検証）。`onTimeout` が `true` を返したら結果発表をスキップする。 |
| `KazutoriPolicy` / `kazutori` | `onCrawlTick?: (record: GameSessionRecord, elapsedMs: number, ctx: BuiltinModuleContext) => Promise<void>` ＋ `builtin/modules/kazutori/index.ts` から `startKazutoriGame(ctx, opts)` ヘルパーを export | 現行の `kazutori` は永続タイマーではなく 1 秒おきの `crawlGameEnd` とゲームデータ内の `reminded5m` / `reminded1m` フラグで残り5分・残り1分リマインドを送信する。`kazutori.crawl` へ `onCrawlTick` フックを設けることで、切替時に進行中のゲームも移行データの `reminded*` フラグのまま互換維持する。自動開催は `game-ext` の `registerExtraJobs` から `startKazutoriGame(ctx)` を呼ぶ方式に確定（起動直後＋1時間おき、JST 8〜23時、5%抽選、進行中または直近終了から1時間以内のクールダウン中はスキップ）。 |
| `KeywordsRepository` (`core/db`) | `deleteKeywordsOlderThan(cutoffMs)` / `deleteAdjectivesOlderThan(cutoffMs)` / `listKeywordsLearnedAfter(afterMs)` | `vocabulary-ext` の30日忘却・日次レポート、および `poll-ext` の「最近覚えた言葉」アンケート用クエリ。 |

---

## 4. 移行データ互換・不変条件

1. **おみくじ（`genItemWithKeyword`）の完全再現（ソート順・乱数消費順・無害化位置）**:
   - **ソート順不変条件**: 現行 `getLearnedKeywords()` / `getLearnedAdjectives()`（`src/utils/gen-item-with-keyword.ts`）は **`learnedAt` 昇順、同一時刻ならキーワード文字列の JS `<` 比較（UTF-16 コード単位順）** で並べてからインデックス選択する。`KeywordsRepository` の SQLite クエリは `ORDER BY id` のため、`vocabulary-ext` 側で取得後に必ず JS で `learnedAt` 昇順 → `a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0`（同一文字列の順序差は結果に影響しないため現行 `a.keyword < b.keyword ? -1 : 1` と出力一致）でソートする。
   - **乱数消費順不変条件**: 現行と同じく語句リストが空でも先に `rng()` を 2 回消費する仕様、長さ上限、`learnedBefore = clock.startOfJstDayMs()` フィルタを 100% 維持する。なお `maxLength` 指定時の別経路（あだ名提案用）は `talk-ext` が `vocabulary-ext/gen-item-with-keyword.ts` を直接呼び出す。
   - **MFM 無害化の位置とテスト分離**:
     - 内部関数 `genItemWithKeyword()` は生文字列を返し、現行 `built/utils/gen-item-with-keyword.js` と 100% 一致する回帰テストを行う（`id` 順≠`learnedAt` 順および同一 `learnedAt` 語句を含むデータを使用）。
     - `vocabulary-ext` の `itemProvider` は、`source === 'poll'`（Misskey アンケート選択肢はプレーンテキストであり、結果発表ノート側は `builtin/modules/poll` で `ctx.mfm.neutralize` 済み）では生文字列をそのまま返し、`fortune`・`noting` では `ctx.mfm.neutralize(raw)` を返す（`rng()` は一切消費しない）。`fortune`・`noting` での無害化適用は安全側への改善として `docs/features.md`・`docs/changelog.md` に記録する。
2. **トレンド集計（`TrendRepository`）と 23 時ランキング投稿の耐障害性**:
   - 平日 23 時台は日次単独（0件スキップ）、日曜 23 時台は日次＋週次、日曜かつ月末日は日次＋週次＋月次（最大3枚）をまとめ投稿する。
   - 画像アップロード失敗時はテキストフォールバック（`ctx.mfm.neutralize` 必須）、投稿失敗時は `TrendRepository` へ全期間を復元（途中追加分はマージ保持）し、`Scheduler` のリトライ（最大3回・3分間隔）に委ねる。
   - 投稿成功後のみトップ10を強制学習（`keywordEnabled=true` 時。既学習語句は `refreshedAt` のみ更新し `learnedAt` は変えない）。
3. **セリフ辞書（`serifs-ext.ts`）**:
   - 現行 `src/serifs.ts` と `upstream/master:src/serifs.ts` の差分のみを `src/extensions/serifs-ext.ts` に切り出す。
   - `test/serifs-notation.test.mjs` の表記ルール（三点リーダー「・・・」禁止、波線「〜」禁止、感嘆符混在禁止、文末空白禁止）を `test/v2/` にも移植し、`--mode serif` のクロスレビューを実施する。
4. **MFM サニタイズと公開範囲**:
   - すべてのユーザー入力・学習語句・ランキング語句・あだ名・豆知識・Gemini 出力を投稿する箇所で `ctx.mfm.neutralize` を通す。
   - 実環境値（ホスト名・ユーザー名・トークン等）はコード・テスト・ドキュメントへ一切記載しない。

---

## 5. 現行 42 テスト（`test/*.test.mjs`）の v2 移植計画

| サブステップ | 移植対象（現行 `test/*.test.mjs`、全42本） | v2 テストファイル |
|---|---|---|
| **Step 3-1** (`vocabulary-ext` + `trend`) | `keyword-token-filter`, `keyword-pick-candidate`, `keyword-note-filter`, `keyword-learn-interval`, `keyword-learn-reaction`, `keyword-forget-adjective`, `utils-gen-item-with-keyword`, `utils-keyword-trend`, `utils-learn-trend-keywords`, `trend-module`, `chart-periodic-trend`, `chart-render-ranking`（12本） | `test/v2/ext-vocabulary.test.mjs`, `test/v2/ext-trend.test.mjs`（＋おみくじ現行一致回帰） |
| **Step 3-2** (`llm-ext` + `know`) | `aichat-gemini`, `utils-custom-emojis`, `noting-pick-note`, `noting-gemini-note`, `know`（5本） | `test/v2/ext-llm.test.mjs`, `test/v2/ext-know.test.mjs` |
| **Step 3-3** (`master-nickname` + `talk-ext` + `serifs-ext`) | `serifs-notation`, `talk-thanks`, `talk-nickname`, `talk-master-nickname`, `master-nickname-commands`, `master-nickname-token`, `master-nickname-module`（7本） | `test/v2/ext-master-nickname.test.mjs`, `test/v2/ext-talk.test.mjs`, `test/v2/ext-serifs.test.mjs` |
| **Step 3-4** (`reminder-ext` + `game-ext` + `poll-ext` + `misc-ext`) | `reminder-parse-when`, `reminder-register`, `reminder-notify`, `kazutori-module`, `poll-reminder`, `check-custom-emojis`, `emoji-react`（7本） | `test/v2/ext-reminder-game-poll-misc.test.mjs` |
| *(M1〜M2 で移植済み)* | `keyword-strip-mfm`, `keyword-morph`, `message-reply-visibility`, `talk-by-love`, `utils-choose-pool`, `utils-neutralize-mfm`, `utils-is-master`, `utils-inc-love-once-a-day`, `utils-notify-master`, `utils-load-prompt-file`, `utils-reply-with-mention`（11本） | 既存 `test/v2/*.test.mjs` でカバー済み |

---

## 6. 実装ステップ（コミット分割計画）

ユーザー承認後、以下の5ステップで実装・テスト・クロスレビュー（`--archive`）を順に実施します:

1. **Step 3-0**: `scripts/check-v2-boundaries.mjs` の `src/extensions/` 拡張（`ci:` 分離）、ベース層への最小限の拡張フック追加（§3 の6項目）、`tsconfig.v2.json` 更新、`src/extensions/config.ts`（`src/v2-config.ts` の型互換チェック付き）・`src/extensions/serifs-ext.ts`（`--mode serif` レビュー実施）
2. **Step 3-1**: `src/extensions/vocabulary-ext/` ＋ `src/extensions/trend/`（Skia ランキング描画含む）＋ 単体・おみくじ現行完全一致回帰テスト
3. **Step 3-2**: `src/extensions/llm-ext/` ＋ `src/extensions/know/` ＋ 単体テスト
4. **Step 3-3**: `src/extensions/master-nickname/` ＋ `src/extensions/talk-ext/` ＋ 単体テスト
5. **Step 3-4**: `src/extensions/reminder-ext/` ＋ `src/extensions/game-ext/` ＋ `src/extensions/poll-ext/` ＋ `src/extensions/misc-ext/` ＋ `src/extensions/index.ts`・`src/v2-index.ts` フル統合（全28モジュール結合テスト ＋ `v2-base` 独立起動回帰テスト ＋ Docker 動作確認・ランキング画像目視比較）
