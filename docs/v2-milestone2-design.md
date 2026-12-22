# AiOS v2 Milestone 2 詳細実装設計書(`src/builtin/` 標準25モジュール → `v2-base`)

> 本ドキュメントは [docs/v2-architecture.md](v2-architecture.md) の **Milestone 2(Phase A-2: `src/builtin/` 標準25モジュール＋`v2-base` 完成)** を実装するための詳細設計書です。
> 実装はユーザー承認後に着手し、各サブステップ単位でテストおよびクロスレビュー(`--archive`)を通しながら進めます。

---

## 1. スコープと完了条件(Definition of Done)

Milestone 2 では、**自サーバ固有の独自拡張(`src/extensions/`)を含まない「最適化された素の藍(`v2-base`)」** を完成させます。
すべての標準モジュールには **Milestone 3 で `src/extensions/` がベースコードを書き換えずに差し込める拡張ポイント(`ExtensionPoints`)** を備えます。

### 完了条件(Definition of Done)
1. `tsconfig.v2.json`(`src/builtin/**/*`, `src/v2-index.ts` を追加)で **型エラー 0 件** であること。
2. 既存ビルドおよび既存テスト 42 ファイル(`test/*.test.mjs`)が引き続き全通過すること。
3. CI のレイヤー境界チェックを `src/builtin/` へ拡張し、以下を強制すること:
   - `src/builtin/` は `src/core/` と `src/builtin/` 配下のみを import し、`src/extensions/`・現行 `src/modules/`・`src/utils/`・`src/` 直下(`routing.ts` / `schedule.ts` / `v2-config.ts`)を import しない(これらを束ねるのは `src/v2-index.ts` のみ)。
   - `src/builtin/` に `@bindThis` を使用しない。
4. `test/v2/*.test.mjs` で以下が全件通過すること:
   - 全25標準モジュールの単体テスト
   - **おみくじ(`fortune`)の2段階回帰テスト**: Step 2-3 では `v2-base` が upstream 相当(`blessing` → `genItem(rng)`)と同一 seed で一致することを確認(現行 `built/` は `genItemWithKeyword()` が語句空でも先に `rng()` を 2 回消費するため、現行 `built/` との完全一致は Milestone 3 で `extensions` の `itemProvider` を差し込んだ段階で検証する)。
   - **迷路(`maze`)の同一 seed 一致回帰テスト**: `genMaze` の盤面および `renderMaze` の配色・乱数消費順が現行 `built/` と一致すること。
   - `reversi` の `worker_threads` 思考エンジン単体テスト(`built-v2/` の ESM Worker を実起動)。
   - `AiRuntime` のマニフェスト1対1検証・優先度順ディスパッチ結合テスト。
5. **Docker 実環境結合試験(`v2-base`)**:
   - 本番 `Dockerfile` には手を加えず、ビルド済み `built-v2/` をマウント(uid 1000 の `node` ユーザーが読める権限)し、`.env` を `--env-file` で渡して `node /ai/built-v2/v2-index.js` を起動する形で、本番同等バージョンの Misskey コンテナと結合試験を行う。
   - 確認項目: `/i` 取得、WebSocket 接続・切断からの自動再接続、メンション応答、迷路/チャート画像生成(Cairo vs Skia 目視比較)、リバーシ対局、`SIGTERM` グレースフルシャットダウン。
6. 完了時点で **`v2-base` ブランチ**(`git branch v2-base`、Git タグは付けない規約を遵守)を記録する。

---

## 2. ディレクトリ構成と既存共通関数の移行先

```text
src/
├── v2-index.ts                      # v2-base 起動エントリ(v2-config / routing / schedule を束ね SIGTERM 処理)
└── builtin/
    ├── index.ts                     # 標準25モジュール一括生成ファクトリ
    ├── vocabulary.ts                # 既存語彙(genItem() は引き継ぎコード互換のため完全不変)
    ├── serifs.ts                    # upstream(master)の serifs.ts ベース(独自セリフは M3 の extensions/serifs-ext.ts へ)
    ├── runtime/
    │   ├── ai-runtime.ts            # 旧 藍 クラスのクリーン版(DI 組立・ストリーム接続・マニフェスト検証・グレースフル停止)
    │   ├── module-context.ts        # 全モジュール共通の窓口 BuiltinModuleContext 型と生成ロジック
    │   ├── friend-handle.ts         # FriendsRepository ラッパー(親愛度・日付互換・引き継ぎコード・モジュール別データ)
    │   ├── message-adapter.ts       # IncomingMessage 実装(includes / or / reply + 公開範囲)
    │   ├── helpers.ts               # 共通ヘルパー(includes, or, choosePool, isMaster, notifyMaster, replyWithMention, byLove)
    │   └── extension-points.ts      # Milestone 3 の extensions/ が差し込む拡張ポイント具体型定義
    └── modules/                     # 標準25モジュール
        ├── core/, ping/, dice/, emoji/, follow/, welcome/, server/, sleep-report/
        ├── talk/, birthday/, valentine/, timer/, reminder/, noting/, poll/
        ├── fortune/, guessing-game/, kazutori/, reversi/ (engine.ts + worker.ts + index.ts)
        └── maze/ (gen-maze.ts + render-maze.ts + index.ts), chart/ (render-chart.ts + index.ts),
            keyword/, check-custom-emojis/, emoji-react/, aichat/
```

### 既存共通関数の移行先対応表(再発明禁止)
Milestone 3 の `extensions/` からも利用できるよう、以下の配置に統一して `src/builtin/index.ts` から再エクスポートする:

| 現行ファイル | v2 での移行先 | 備考 |
|---|---|---|
| `src/utils/neutralize-mfm.ts` | `src/core/services/mfm-service.ts` | Milestone 1 で移行済み |
| `src/modules/keyword/strip-mfm.ts` | `src/core/services/mfm-service.ts` | Milestone 1 で移行済み |
| `src/modules/keyword/sudachi.ts` | `src/core/services/morph-service.ts` | Milestone 1 で移行済み |
| `src/utils/custom-emojis.ts` (基盤) | `src/core/services/custom-emoji-catalog.ts` | Milestone 1 で移行済み |
| `src/utils/inc-love-once-a-day.ts` | `src/builtin/runtime/friend-handle.ts` (`incLoveOncePerDay(moduleName, key)`) | `FriendHandle` のメソッドとして提供(旧 `Y/M1/D`・新 `YYYY-MM-DD` 両形式比較) |
| `src/utils/choose-pool.ts`, `is-master.ts`, `includes.ts`, `or.ts`, `src/modules/talk/by-love.ts` | `src/builtin/runtime/helpers.ts` | 純粋関数として集約し `builtin/index.ts` から公開 |
| `src/utils/notify-master.ts`, `reply-with-mention.ts` | `src/builtin/runtime/helpers.ts` | `ctx`(または `client`)を受け取る共通関数として集約し `builtin/index.ts` から公開 |
| `src/utils/safe-download.ts`, `url2base64.ts`, `url2json.ts` | `src/builtin/runtime/safe-download.ts` | `aichat` 添付ファイル取得用。現行の制限(サイズ・リダイレクト・プライベートIP遮断等)を維持 |
| `src/utils/gen-item-with-keyword.ts`, `keyword-trend.ts`, `learn-trend-keywords.ts`, `src/modules/keyword/token-filter.ts`, `src/modules/talk/nickname.ts` | `src/extensions/`(Milestone 3 で移行) | 独自拡張専用のため M3 で `extensions/` へ移行 |

---

## 3. ランタイム・`ModuleContext`・`ExtensionPoints` 設計

### 3.1 `AiRuntime` とマニフェスト検証・グレースフルシャットダウン
- **DI 受け取り**: `account`, `config` (`CoreConfig & BuiltinConfig`), `client`, `stream`, `db`, `repos`, `router`, `scheduler`, `clock`, `mfm`, `morph`, `render`, `llm`, `emojiCatalog`, `extensions`。
- **モジュール登録とマニフェスト検証**:
  - `registerModule(mod: AiModule<BuiltinModuleContext>)` で標準25モジュール＋任意の拡張追加モジュール(`know` / `master-nickname` / `trend`)を受け付ける。
  - `start(manifest: RoutingManifest)` 実行時に、**マニフェスト記載の全モジュール名と登録済みモジュール名が 1対1 で完全一致することを検証**(不足・余剰・重複があれば起動エラー)。
  - 検証後、**マニフェストのステージ順・配列順どおりに `EventRouter` へ `mentionHook` を登録**する(呼び出し側の登録順に依存しない)。
- **`main` ストリームのイベント接続**:
  - `mention` / `reply` (`data.text == null` 時の `notes/show` フォールバック維持)
  - `renote` (本文またはファイル付き Renote への `'love'` リアクション)
  - `notification` (リアクション通知時の親愛度 `+0.1`)
  - `newChatMessage` (`chatUser` チャンネル接続・2分無通信で `dispose()`)
  - `pageEvent` (`reversi` 招待用イベントをモジュールへ公開)
  - その他イベントを `extensions.onStreamEvent` へも転送(`noteDeleted` 等)
- **グレースフルシャットダウン(`stop()`)**:
  - 二重 `SIGTERM` / `SIGINT` に対して冪等(進行中フラグで 1 回のみ実行)。
  - 実行順: ①新規メッセージ受付停止 ＋ **`scheduler.stop()`**(新規の定時ジョブ・タイマー発火を停止。SQLite に保存された永続タイマー自体は削除せず再起動後に継続) → ②進行中ハンドラのドレイン待機(最大 10 秒タイムアウト) → ③全モジュールが登録した `onStop` クリーンアップ実行(`reversi` の全 Worker `terminate()`、モジュール独自タイマー解除) → ④`stream.close()` → ⑤`morph.dispose?.()` → ⑥`db.close()`。

### 3.2 `BuiltinModuleContext`(`src/builtin/runtime/module-context.ts`)
全25モジュール(および Milestone 3 の拡張モジュール)が `install(ctx)` で受け取る共通窓口を以下に統一する:

| カテゴリ | 提供 API |
|---|---|
| **投稿・API** | `account`, `client` (`api`, `upload`), `post(params)`, `sendChat(userId, params)` |
| **ストリーム** | `useSharedConnection(channel)` (`main`, `homeTimeline`, `localTimeline`, `serverStats`, `reversi`), `connectToChannel(channel, params)` (`reversiGame`, `chatUser`), `onPageEvent(fn)`, `onStreamReconnect(fn)` |
| **コンテキスト・タイマー** | `subscribeReply(module, key, isChat, id, data?)`, `unsubscribeReply(module, key)`, `scheduleTimer(module, delayMs, payload, opts?)` |
| **状態・ユーザー** | `lookupFriend(userId)`, `getOrCreateFriend(user)`, `getModuleData(module)`, `setModuleData(module, data)`, `isMaster(user)` |
| **基盤サービス・設定** | `clock`, `mfm`, `morph`, `render`, `llm`, `emojiCatalog`, `config`, `extensions`, `serifs`, `log(module, msg)`, `onStop(fn)` |

### 3.3 `FriendHandle` と全モジュール共通の日付キー互換規則
- **全モジュール共通の日付キー互換**: 現行コードには `Y-M0-D` (`lastPosted`: `valentine`・`chart`・`check-custom-emojis`・`maze`) と `Y/M1/D` (`getDate()`: `friends.lastLoveIncrementedAt`、`reversi.lastPlayedAt`、`talk` の1日1回処理、`incLoveOncePerDay` の `lastWonAt`) の2種類の旧日付キーが存在する。切替当日の重複投稿や1日上限リセットを防ぐため、v2 の1日1回判定では新形式 `clock.jstDateKey()` (`YYYY-MM-DD`)に加えて、対象に応じて旧形式 `clock.legacyJstDateKey()` (`Y-M0-D`) または `Y/M1/D` (`${p.year}/${p.month1}/${p.day}`) を当日とみなす共通ヘルパー `isSameJstDay(recorded, clock)` を提供する。
- `incLoveOncePerDay(moduleName, key)`: 現行 `incLoveOncePerDay(friend, module, key)` と同じ `key`(例: `'lastWonAt'`)でモジュール別データを読み書きし、上記の両形式比較を行う。
- `generateTransferCode()`: **必ず `src/builtin/vocabulary.ts` の `genItem()` 固定**。

### 3.4 `ExtensionPoints`(`src/builtin/runtime/extension-points.ts`)
`src/core/types/module.ts` のジェネリック `AiExtension<TContext>` を活かし、具体型 `ExtensionPoints` は `src/builtin/runtime/extension-points.ts` を正とする(未指定時は `upstream/master` 実測の既定挙動にフォールバック):

| 拡張ポイント | 対象 | `v2-base` 既定(`master` 実測値) | Milestone 3(`extensions/`)での差し込み |
|---|---|---|---|
| `itemProvider` | `fortune`, `noting`, `poll` | `(rng, _opts) => genItem(rng)` (`noting`/`poll` は `Math.random` を渡す) | `genItemWithKeyword()` (`fortune` は `cutoffMs = clock.startOfJstDayMs()` を渡す) |
| `scheduleOverrides` | `maze`, `chart`, `check-custom-emojis` | `baseHour` (22 / 23 / 23時) | `overrideHour` (20 / 22 / 8時) |
| `registerExtraJobs` | `AiRuntime` | no-op | 0時忘却＆レポート、10分トレンド収集、23時ランキング、8〜23時数取り自動開催 |
| `talkReactions` | `talk` | `[]` | 追加18反応・あだ名提案・「何覚えた？」 |
| `resolveFriendName` | `FriendHandle` / `talk` | 既定の `friend.name` | マスターあだ名連携の呼び名解決 |
| `onGameWin` | `kazutori`, `guessing-game`, `reversi` | `reversi` のみ標準親愛度 | `kazutori`・`guessing-game` 勝利時1日1回親愛度UP |
| `onStreamEvent` | `AiRuntime` | no-op | `noteDeleted` 等(引用元削除時のリマインダー自動削除等) |
| `keywordPolicy` | `keyword` | 固有名詞のみ・60分固定間隔 | 普通名詞/形容詞/結合修飾語・15〜45分ジッター・60%制御・30日忘却・フォロー中リアクション(`onLearnedNote`)・管理コマンド・日次レポート |
| `notingPolicy` | `noting` | 10分おき **4%** (`0.04`)・均等抽選 | 21%・40%アイテム枠・Gemini 独り言30% |
| `aichatPolicy` | `aichat` | 基本 Gemini 会話 | モデル切替・ローカル限定・カスタム絵文字連携 |
| `pollPolicy` | `poll` | 60分おき **10%**・標準アンケート | `/poll` マスター限定・2割最近覚えた語・5分/1分リマインド |
| `reminderPolicy` | `reminder` | 12時間催促 | 24時間4段階催促・日時指定1回通知・引用元削除時自動削除 |
| `reversiPolicy` | `reversi` | 既定強さ4・メンションは「接待」(0)のみ | 強さ 0/2/3/4/5 指定・既定3・`#aiReversi` |
| `checkEmojisPolicy` | `check-custom-emojis` | 標準一覧投稿 | 初回5件/上限1000件・20件CW分割・返信チェーン・権限エラー通知 |
| `emojiReactPolicy` | `emoji-react` | 標準絵文字反応 | 30分キャッシュ実在照合・2種以上キャンセル |
| `kazutoriPolicy` | `kazutori` | 10分・手動起動のみ | 15分・8〜23時自動開催・5分/1分リマインド |
| `serifsOverrides` | `AiRuntime` | `{}` | `extensions/serifs-ext.ts` からのセリフ追加・上書き |

### 3.5 `src/schedule.ts` との整合・設定によるモジュール無効化
- Step 2-1 で `src/schedule.ts` の `DailyScheduleSpec` に `baseHour` と `overrideHour?` を持たせ、`V2_INTERVAL_SCHEDULES` にも `poll.periodic`(60分・`layer: 'builtin'`)・`noting.periodic`(10分・base 4% / ext 21% を `description` に明記)・`keyword.learn`(base 60分固定 / ext 15〜45分ジッター)を明示して 1 ファイルで `v2-base` とフル版の両方が分かる形に揃える。
- `src/v2-config.ts` の `builtinConfigSchema` フラグ(`notingEnabled`, `chartEnabled`, `keywordEnabled`, `reversiEnabled`, `serverMonitoring`, `checkEmojisEnabled`)が `false` のモジュールは安全に no-op 登録(マニフェスト検証には登録済みとして整合)。また、`aichat` は v2 では Gemini 専用(PLaMo は非対応、`AI_PLAMO_API_KEY` は移行互換のため設定スキーマにのみ保持)とし、Gemini API キー未設定時は安全にスキップ、Sudachi 未導入時は `keyword` 起動時にエラーを握りつぶさずログ出力して安全停止する。設定項目が増える場合は `docs/config.md` と `.env.example` を同時に更新し、Step 2-5 で `docs/v2-architecture.md`・`docs/features.md` の必要箇所も更新する。

---

## 4. 重要モジュールの技術移行ポイント

### 4.1 `reversi`(`worker_threads` 設計)
- **責務分離**: Worker(`src/builtin/modules/reversi/worker.ts`)は **純粋な盤面計算(現行 `engine.ts` を厳格 TS 化して利用、`misskey-reversi` パッケージは不使用)のみ** を行う。トークンは一切渡さず、投稿・`putStone`・`reversiGame` ストリーム通信はすべてメインスレッド側が担当する。
- **ライフサイクル**: 対局ごとに Worker を 1 つ生成(`new Worker(new URL('./worker.js', import.meta.url))`)。`ended` / `gw.dispose` / ストリーム再接続 / `AiRuntime.stop()` 時に確実に `terminate()` する。思考タイムアウト(30秒)や Worker の `error` / 異常 `exit` 時は安全に投了・後片付けを行う。

### 4.2 `fortune`・`maze`・`chart`
- **`fortune`**: `clock.jstParts()` の `year`/`month0`/`day` で seed `` `${year}/${month0}/${day}@${userId}` `` を生成し、`seedrandom` の消費順(①`blessing` → ②`itemProvider(rng, { cutoffMs })`)を厳守。
- **`maze`**: 定時投稿 seed は `clock.legacyJstDateKey()`(`${Y}-${M0}-${D}`)。`genMaze` および `renderMaze` の配色・乱数消費順を `random-seed` で完全再現し、旧 `built/` との回帰テストを通す。
- **`chart` / `maze` 画像**: `RenderService`(`@napi-rs/canvas`)で生成し、Step 2-4 / 2-5 で旧 Cairo 画像と目視比較する。

### 4.3 upstream 不具合修正の取り込み
- `core`(`extractedText`)、`follow`(`users/show` 再取得)、`timer`(`serifs.timer.set(noticeDate)`)の3件を `src/builtin/` に最初から取り込む(コミット本文に明記)。なお `EventRouter` の `{ reaction: null }` 抑制は Milestone 1 で対応済み。

---

## 5. 実装ステップ(コミット分割計画)

ユーザー承認後、以下の5ステップで実装・テスト・クロスレビュー(`--archive`)を順に実施します(CI 変更 `ci:` と機能実装 `feat:` は別コミットに分離):

1. **Step 2-1**: CI 境界チェックの `src/builtin/` 拡張(`ci:`)、`tsconfig.v2.json` / `src/schedule.ts` 更新、`src/builtin/runtime/`、`vocabulary.ts`、`serifs.ts`(upstream ベース、`--mode serif` レビュー実施)、簡易標準8モジュール(`core`, `ping`, `dice`, `emoji`, `follow`, `welcome`, `server`, `sleep-report`) ＋ 単体テスト
2. **Step 2-2**: 会話・定時・ユーティリティ標準7モジュール(`talk`, `birthday`, `valentine`, `timer`, `reminder`, `noting`, `poll`) ＋ 単体テスト
3. **Step 2-3**: ゲーム標準4モジュール(`fortune`, `guessing-game`, `kazutori`, `reversi` ※`worker_threads` 思考ワーカー含む) ＋ `fortune` upstream 互換テスト・`reversi` Worker テスト
4. **Step 2-4**: 画像・形態素・API 標準6モジュール(`maze`, `chart`, `keyword`, `check-custom-emojis`, `emoji-react`, `aichat`) ＋ `maze` 盤面/描画乱数互換テスト・Skia 描画テスト
5. **Step 2-5**: `src/builtin/index.ts`・`src/v2-index.ts` 結合、Docker 実 Misskey コンテナでの結合試験(起動・再接続・メンション・Cairo vs Skia 画像比較・リバーシ・SIGTERM 終了) → `v2-base` ブランチ記録
