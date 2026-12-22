# AiOS v2 アーキテクチャ・境界設計書

> 本ドキュメントは `v2` ブランチにおける再構成の**設計上の正（Single Source of Truth）**です。
> 現行の「藍（`syuilo/ai` 自サーバ向けフォーク `2.0.1-mk6.16.0`）」の全28モジュールおよび独自機能を100%引き継ぎつつ、**「クリーンで拡張しやすいベース（`core/` + `builtin/`）」**と**「自サーバ固有の独自拡張（`extensions/`）」**を明確に分離します。

---

## 1. 設計方針

1. **2段階構築（Base First → Extensions）**:
   - まず自サーバの独自追加機能を外した状態で、upstream（`syuilo/ai`）相当の標準機能＋最適化基盤を `src/core/` と `src/builtin/` として完成させる（到達点を `v2-base` として記録）。
   - その上で、自サーバの独自機能をベースコードを汚さず `src/extensions/` として拡張ポイント経由で搭載する。
2. **「1か所見れば全体像が分かる」構造**:
   - ルーティング優先順位（全28モジュール）・定時ジョブ時刻表（JST）・SQLite スキーマ・設定スキーマ（Zod）をそれぞれ宣言的な1ファイルに集約する。
3. **厳格な品質基準**:
   - TypeScript `strict: true`（`tsc --noEmit` 型エラー **0件** を CI 必須ゲート）。`@bindThis` / `ts-patch` を廃止。
   - 現行 `test/*.test.mjs`（42本）の仕様を新基盤へ先行移植し、すべての不変条件（乱数再現性・イベント評価順・MFM無害化・データ往復互換）を自動テストで保証する。
4. **upstream との関係**:
   - `v2` では `git merge upstream/master` による自動マージを行わない（独立管理へ移行）。MIT ライセンスおよび `syuilo/ai` の著作権表示は引き続き継承する。必要な upstream 修正があれば `upstream` リモートを参照して手動移植する。

---

## 2. 技術スタック

| レイヤー | 採用技術 | 採用理由・注意点 |
|---|---|---|
| **言語・ランタイム** | TypeScript 最新安定版(現行最新 `7.1.2`、`strict: true`) / `node:lts-slim`(最新ダイジェスト固定、Node.js 26 LTS・ESM) | Misskey 公式 `mfm-js`(`0.29.0`) 100% 互換、標準 `fetch` / `FormData` / `crypto.randomUUID` / `node:sqlite` / `node:test` 活用 |
| **設定管理** | `zod@^4`(現行最新 `4.6.7`、`.env` 環境変数優先＋`config.json` フォールバック) | Docker Compose 運用向けに環境変数(`.env`)を正とし、既存 `config.json` も存在すれば移行用フォールバックとして読み込む(優先順位: 環境変数 > `config.json` > 既定値)。起動時スキーマ検証・型推論を一元化し、`.env.example` を提供する |
| **永続化（DB）** | SQLite (WAL モード) + Node.js 標準 `node:sqlite` (`DatabaseSync`) + 型付き Repository (`data/ai.db`) | 1秒ごとの全量 JSON ダンプを廃止。外部 SQLite ドライバ・ORM・`allowScripts` 依存なしで透明性と保守性を確保 |
| **形態素解析** | Sudachi (`SudachiDict full`) 常駐プロセス | `MorphAnalyzer` インターフェース配下に隠蔽。排他キュー＋EOS フレーミング＋大容量非ブロッキング収集＋自動再起動（脱 Python の `sudachi.rs` CLI 常駐を第一候補、ビルド負荷次第で `sudachipy` 常駐も選択可） |
| **画像生成** | `@napi-rs/canvas` (Skia) | Cairo/Pango 等の OS 共有ライブラリを廃止。`GlobalFonts.registerFromPath('./font.ttf', ...)` を使用し、Phase A-2 / B で旧画像と視覚比較する |
| **CPU 探索（リバーシ）** | `worker_threads` | `child_process.fork` を置き換え、軽量・型安全な IPC でイベントループ阻害を防止 |
| **乱数互換ライブラリ** | `seedrandom`, `random-seed`（維持） | おみくじ（ARC4）・迷路の決定的出力を完全一致させるため維持 |

---

## 3. ディレクトリ構成とレイヤー境界

```text
src/
├── index.ts                 # エントリポイント（DI 組立・自動初回移行・起動）
├── config.ts                # Zod による環境変数(.env) / config.json 統合スキーマ合成
├── migrate.ts               # 双方向マイグレーション CLI（import / export）および自動初回移行
├── routing.ts               # 全モジュールの優先度ステージ定義（1ファイルで全体把握）
├── schedule.ts              # 全定時ジョブの JST 時刻表・ジッター定義（1ファイルで全体把握）
├── core/                    # フレームワーク基盤（Misskey / DB / 共通サービス）
│   ├── gateway/             # Misskey REST API・Streaming WS 多重化・自動再接続・chatUser管理
│   ├── router/              # 優先度ステージ型イベントルーター・返信公開範囲ポリシー
│   ├── scheduler/           # JST Cron・ジッター付きインターバル・SQLite 永続タイマー
│   ├── db/                  # SQLite 接続(node:sqlite)・DDL スキーマ・型付き Repository・双方向マイグレータ
│   ├── config/              # 設定ローダー機構・環境変数パースヘルパー・Core 必須スキーマ
│   ├── services/            # JstClock, MfmService, MorphService, RenderService, LlmService, CustomEmojiCatalog
│   └── types/               # Module / Extension / ExtensionPoint インターフェース定義
├── builtin/                 # upstream 相当の標準25モジュール（拡張ポイント付きで最適化）
│   ├── vocabulary.ts        # 既存語彙（genItem() は引き継ぎコード互換のため不変）
│   ├── serifs.ts            # 標準セリフ辞書
│   └── modules/             # 標準25モジュール（core, talk, reversi, fortune, ...）
└── extensions/              # 自サーバ固有の独自モジュール・拡張プラグイン
    ├── serifs-ext.ts        # 独自追加セリフ辞書
    ├── vocabulary-ext/      # 普通名詞/形容詞/2トークン結合学習・30日忘却・フォロー中リアクション・管理コマンド・日次レポート・genItemWithKeyword
    ├── trend/               # 10分おきトレンド収集・23時日/週/月ランキング描画＆トップ10強制学習
    ├── llm-ext/             # Gemini モデル切替・ローカル限定・外部プロンプト・カスタム絵文字連携・Gemini独り言
    ├── know/                # 「〇〇って知ってる？」独立モジュール
    ├── master-nickname/     # マスターあだ名・/nickname・MiAuth 独立モジュール
    ├── talk-ext/            # 追加18反応・親愛度閾値・あだ名提案（nickname）・マスターあだ名連携・「何覚えた？」
    ├── reminder-ext/        # 24時間4段階催促・日時指定1回通知
    ├── game-ext/            # リバーシ強さ0〜5、数取り自動開催・リマインド・親愛度、数当て親愛度
    ├── poll-ext/            # /poll マスター限定、2割「最近覚えた言葉」アンケート、残り5分/1分リマインド
    └── misc-ext/            # 絵文字チェック20件CW分割、emoji-react 実在キャッシュ照合、定時時刻オーバーライド（chart 22時 / maze 20時 / check-custom-emojis 8時）
```

**依存ルールの厳守**:
- `core/` は `builtin/` と `extensions/` を import しない。
- `builtin/` は `extensions/` を import しない（拡張ポイントのインターフェース経由でのみ連携する）。
- `extensions/` のみを無効化すれば、`core/` + `builtin/` だけで「素の最適化された藍（`v2-base`）」として完全にビルド・テスト・起動できること。

---

## 4. 全28モジュールの仕分け表（Base vs Extension）

`master` との実差分に基づき、全28モジュールを以下のように仕分けます。

### A. ほぼ標準のまま `builtin/` に収めるモジュール（14個）
| モジュール | Base (`builtin/`) の役割 | `extensions/` からの拡張ポイント（ある場合） |
|---|---|---|
| `core` | 名前記憶・引き継ぎコード（`genItem()` 固定）・基本応答（upstream 由来の `extractedText` 修正を `builtin/` に取り込み） | なし（基盤の返信公開範囲ポリシーを自動適用） |
| `birthday` | 誕生日お祝い（親愛度3以上） | なし |
| `dice` | サイコロ | なし |
| `emoji` | 絵文字リアクション応答 | なし |
| `follow` | フォローバック（upstream 由来の `users/show` 再取得修正を `builtin/` に取り込み） | なし |
| `fortune` | おみくじ（`seedrandom`・同日再現性） | `ItemProvider` 差し替え（当日0時前学習語句の `genItemWithKeyword`） |
| `guessing-game` | 数当てゲーム | `OnGameWinHook`（勝利時1日1回親愛度UP） |
| `maze` | 迷路生成・描画（`random-seed`・`@napi-rs/canvas`） | 定時投稿時刻の上書き（22時→20時、`misc-ext/`） |
| `ping` | Ping 応答 | なし |
| `server` | サーバー監視（定期処理専用） | なし |
| `sleep-report` | スリープ復帰報告 | なし |
| `timer` | ユーザータイマー（SQLite 永続タイマー利用。upstream 由来の `serifs.timer.set(noticeDate)` 修正を `builtin/` に取り込み） | なし |
| `valentine` | バレンタイン | なし |
| `welcome` | 新規ユーザー歓迎 | なし |

### B. `builtin/` に拡張ポイントを設け、`extensions/` で強化するモジュール（11個）
| モジュール | Base (`builtin/`) 側の責務 | `extensions/` 側で差し込む独自機能 |
|---|---|---|
| `aichat` | 基本 AI 会話・スレッド履歴管理 | モデル切替・ローカル限定・外部プロンプト・カスタム絵文字入力理解/出力抽出/実在検証 |
| `chart` | 投稿数グラフ描画・定時投稿・メンション応答 | 22時変更（23時トレンドランキングは `trend` モジュール側へ統合） |
| `check-custom-emojis` | 新着絵文字チェック | 8時変更、初回5件/最大1000件取得、20件CW分割＆返信チェーン、権限エラー時のマスターチャット通知 |
| `emoji-react` | ホーム TL への絵文字・語句リアクション | 30分キャッシュによる実在カスタム絵文字照合、2種以上キャンセル、初回取得失敗時の安全側動作 |
| `kazutori` | 数取りゲーム本体 | 制限時間15分、8〜23時自動開催（5%）、残り5分純粋RN / 1分引用RN、勝利時1日1回親愛度UP |
| `keyword` | タイムラインからの固有名詞学習（`core/services/MorphService` の Sudachi 実装を利用するため、`v2-base` 単体でも本番イメージ上でそのまま動作する） | 普通名詞/形容詞/2トークン結合フィルタ、15〜45分ジッター、固有名詞60%制御、30日忘却、フォロー中リアクション、`/keywords`・`/forget`・`/unforget`・日次レポート（`vocabulary-ext/`） |
| `noting` | 定期独り言投稿 | 21%頻度・40%アイテム枠、`ItemProvider`、Gemini 独り言（30%・5時間帯切り口重複回避・ヒント25%・カスタム絵文字、`llm-ext/`） |
| `poll` | アンケート作成・投稿 | `/poll` マスター限定、2割「最近覚えた言葉」アンケート、残り5分/1分リマインド（`poll-ext/`） |
| `reminder` | リマインダー登録・催促・取消 | 24時間4段階催促＋61回目以降忘却、日時指定1回通知（`parse-when`）、引用元削除時の自動削除（`reminder-ext/`） |
| `reversi` | リバーシ対局・`worker_threads` 思考 | 強さ 0〜5 の自然言語指定、`#aiReversi` ハッシュタグ（`game-ext/`） |
| `talk` | 基本挨拶・親愛度応答 | 追加18反応（親愛度閾値別）、あだ名機能一式（提案・呼び名判定・マスターあだ名連携）、「何覚えた？」（`talk-ext/`） |

### C. `extensions/` に独立配置する完全新規モジュール（3個）
| モジュール | 役割 |
|---|---|
| `trend` | 10分おきグローバル TL 収集・Bot 除外・同一ユーザー10分1回制限・NFKC 表記ゆれ統合・OOV カタカナ集計・23時日/週/月ランキング描画＆投稿（失敗時復元＆3回リトライ・トップ10強制学習） |
| `know` | 「〇〇って知ってる？」応答・5% Gemini 豆知識・5% 新規学習・同日繰り返し4段階反応 |
| `master-nickname` | `/nickname` コマンド（チャット限定）・マスターあだ名承認フロー・MiAuth 表示名更新 |

---

## 5. ルーティング優先度ステージ（全28モジュール完全対応表）

現行 `src/ai.ts` の `onReceiveMessage()` および `src/index.ts` の `new 藍(...)` に渡すモジュール配列の評価順を **100% 互換で維持** する宣言的表(全28モジュールが重複なく1回ずつ出現):

| ステージ | 役割 | モジュールと評価順（厳守） |
|---|---|---|
| **PRE_FILTER** | 基盤前処理 | 自分自身の投稿除外、Bot 除外、`chatUser` ストリーム管理、返信公開範囲マッピング（公開→公開、ホーム→ホーム、フォロワー限定→ダイレクト、ダイレクト→ダイレクト） |
| **STAGE 0: ACTIVE_CONTEXT** | 進行中コンテキスト（**全 `mentionHook` より最優先**） | チャットは `userId`、投稿は `replyId` でコンテキストを検索して `contextHook` を実行。**`false` を返した場合のみ STAGE 1 以降へフォールバック** |
| **STAGE 1: SYSTEM & MASTER** | コア・マスター系（3） | 1. `core` → 2. **`keyword`**（※必ず `core` の直後） → 3. **`master-nickname`** |
| **STAGE 2: PRE_TALK_FEATURE** | `talk` より優先（3） | 1. `aichat` → 2. `reminder` → 3. **`know`**（※必ず `talk` より前） |
| **STAGE 3: NATURAL_TALK** | 自然会話（1） | 1. **`talk`**（※後続13モジュールより前を維持） |
| **STAGE 4: POST_TALK_FEATURE** | `talk` 後続の機能群（13） | 1. `check-custom-emojis` → 2. `emoji` → 3. `fortune` → 4. `guessing-game` → 5. `kazutori` → 6. `reversi` → 7. `timer` → 8. `dice` → 9. `ping` → 10. `follow` → 11. `maze` → 12. `chart` → 13. `poll` |
| **PASSIVE / SCHEDULED ONLY** | `mentionHook` なし（8） | `emoji-react`, `welcome`, `server`, `birthday`, `valentine`, `trend`, `sleep-report`, `noting` |

> ※PASSIVE 8モジュールは `mentionHook` を持たず、`install` 順序にも依存しないため、STAGE 4 から分離しても現行 `src/index.ts` と 100% 互換となります。

---

## 6. SQLite スキーマ対応表（全13コレクション + `trend.json`）

| 現行ストレージ / コレクション | SQLite テーブル | 変換・設計方針 |
|---|---|---|
| `memory.json` / `meta` | `kv_state` (`namespace='meta'`) | `lastWakingAt` 等 |
| `memory.json` / `contexts` | `contexts` | `id`, `is_chat`, `note_id`, `user_id`, `module`, `key`, `data_json`, `expires_at` |
| `memory.json` / `moduleData` | `kv_state` (`namespace='moduleData'`, `key=module`) ＋ `ignored_keywords` | `module='keyword'` の `data.ignored` のみ `ignored_keywords` へ分離正規化 |
| `memory.json` / `friends` | `friends` | 固定列（`user_id` PK, `name`, `love`, `reversi_strength`, `married`, `per_modules_data_json`, `user_cache_json`）＋ 未知フィールド用 `extra_json` |
| `memory.json` / `reminds` | `reminders` | `notify_at` にインデックス |
| `memory.json` / `timers` | `timers` | `fire_at` にインデックス |
| `memory.json` / `guessingGame` | `game_sessions` (`game_type='guessing'`) | 進行中・終了済みセッション |
| `memory.json` / `kazutori` | `game_sessions` (`game_type='kazutori'`) | 投票・リマインド済みフラグ含む |
| `memory.json` / `lastEmoji` | `kv_state` (`namespace='lastEmoji'`, `key='root'`) | 最後に通知した絵文字 ID(コレクション先頭1件を移行) |
| `memory.json` / `aichatHist` | `aichat_histories` | `post_id` PK、`created_at` インデックス |
| `memory.json` / `_keyword_learnedKeywords` | `learned_keywords` | `keyword` UNIQUE、`normalized_key` / `learned_at` インデックス、`refreshed_at` |
| `memory.json` / `_keyword_learnedAdjectives` | `learned_adjectives` | `keyword` UNIQUE、`learned_at` インデックス(`stem`/`kind` は NULL 許容) |
| `memory.json` / `_keyword_trend`（旧） | *(移行フォールバック)* | `trend.json` が無い場合のみ先頭1件を移行(`trend.json` がある場合は無視し合算しない) |
| `data/trend.json` | `trend_buckets` + `kv_state` (`namespace='trend'`, `key='lastNoteId'` / `'seenNoteIds'`) | PK(`period`, `normalized_key`)。日/週/月の `counts`/`variants`、`seenNoteIds`、`lastNoteId` を全項目往復移行 |

- **双方向マイグレータ**: `migrate-from-legacy`（JSON → SQLite）と `export-to-legacy`（SQLite → JSON）を対で実装し、Milestone 4 で往復検証（JSON → SQLite → JSON → 旧版起動）を必須化する。

---

### 設定管理仕様（`.env` 優先・`config.json` フォールバック）

- **優先順位**: 環境変数（Docker Compose の `env_file: .env` / `environment`） ＞ `config.json`（存在する場合のみ読み込み） ＞ 既定値。
- **Docker Compose 運用**: `config.json` マウント不要で `.env` のみで起動可能とする。リポジトリにはプレースホルダー入りの `.env.example` を配置する（実環境の `.env` は `.gitignore` 済み）。
- **環境変数命名規則**: 接頭辞 `AI_` のアッパースネークケース（例: `AI_HOST`, `AI_TOKEN`, `AI_MASTER`, `AI_DATA_DIR`, `AI_KEYWORD_ENABLED`, `AI_GEMINI_API_KEY`, `AI_PROMPT_FILE` 等）。
- **配列項目のパース**: 文字列配列の4項目（`trendIgnoredKeywords`, `geminiCustomEmojiCategories`, `geminiCustomEmojiIgnoredCategories`, `masterNicknameNames`）は、環境変数ではカンマ区切り文字列（前後空白トリム・空要素除外）として Zod でパースする。

---

## 7. 不変条件チェックリスト

1. **乱数・決定的出力の完全互換**:
   - おみくじ: seed `` `${year}/${month0}/${day}@${userId}` ``（**0始まり月**、`year`/`month0`/`day` は `JstClock` から取得）＋ `seedrandom` (ARC4) ＋ 乱数消費順 ＋ `learnedAt < 当日 JST 0時`。
   - 迷路: `random-seed` ＋ 日付 seed 形式。
   - 引き継ぎコード: `vocabulary.ts` の `genItem()` 不変。
2. **MFM サニタイズ**: 利用者由来文字列を投稿に含める箇所は必ず `MfmService`（`neutralizeMfm` 相当）を通し、現行テスト全ケースと一致させる。
3. **実行環境**: 一般ユーザー `node`、書き込みは `data/` のみ、実環境値の非公開（public リポジトリ）、JST 時刻は `JstClock` 経由で `TZ` 非依存にテスト可能とする。

---

## 8. マイルストーン計画

- **Milestone 0（完了目標：本フェーズ）**: `v2` ブランチ作成、本設計書（`docs/v2-architecture.md`）確定、`v2` 用 `CLAUDE.md` 更新。
- **Milestone 1（Phase A-1: `core/` 基盤）**: TS Strict 構成(`tsconfig.v2.json`)、CI ゲート追加、設定ローダー＋`src/v2-config.ts` 骨格、SQLite(`node:sqlite`)＋双方向マイグレータ、Misskey Gateway、優先度ルーター＋`src/routing.ts` 骨格、統合スケジューラ＋`src/schedule.ts` 骨格、`JstClock`、`MfmService`、`MorphService`、`RenderService`(`@napi-rs/canvas`)、`LlmService`、`CustomEmojiCatalog`、`node:lts-slim` ロックファイル検証。詳細設計は [docs/v2-milestone1-design.md](v2-milestone1-design.md)。
- **Milestone 2（Phase A-2: `builtin/` 標準25モジュール → `v2-base` 記録）**: 拡張ポイント付きで標準25モジュール（`reversi` の `worker_threads` 思考エンジン含む）を実装し、`src/routing.ts`・`src/schedule.ts` へ登録。単体テスト＋Docker 起動確認後に `v2-base` を記録。
- **Milestone 3（Phase B: `extensions/` 独自拡張の搭載）**: 現行 `test/*.test.mjs`（42本）の仕様を先行移植しつつ、①語句・Sudachi・トレンド → ②LLM・絵文字・独り言・`know` → ③トーク・あだ名・リマインダー・ゲーム拡張の順で搭載し全テスト通過。
- **Milestone 4（実環境結合試験 → 本番切替）**: 本番同等 Misskey コンテナ＋実データコピーでの結合試験・往復マイグレーション検証・画像目視比較 → `legacy-v1` 退避 → `custom` へ反映。
