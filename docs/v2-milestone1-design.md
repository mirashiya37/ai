# AiOS v2 Milestone 1 詳細実装設計書(`src/core/` 基盤)

> 本ドキュメントは [docs/v2-architecture.md](v2-architecture.md) の **Milestone 1(Phase A-1: `src/core/` 基盤)** を実装するための詳細設計書です。
> 実装はユーザー承認後に着手し、各サブタスク単位でテストおよびクロスレビュー(`--archive`)を通しながら進めます。

---

## 1. スコープ・共存方針・完了条件(Definition of Done)

Milestone 1 では、**既存の `src/` コードおよび既存テスト 42 ファイル(`test/*.test.mjs`)を一切壊さずに**、新基盤 `src/core/` および宣言的骨格(`src/config.ts` 相当の合成基盤、`src/routing.ts`、`src/schedule.ts` の骨格)を構築・検証します。

- **Milestone 1 に含めるもの**: `src/core/` 全体、`tsconfig.v2.json`、CI ゲート追加(`.github/workflows/ci.yml`)、`.env.example`、`src/v2-config.ts` / `src/routing.ts` / `src/schedule.ts`(骨格)、`test/v2/*.test.mjs`、`node:lts-slim` ロックファイル検証。
- **Milestone 2 へ送るもの**: `builtin/` 標準25モジュール本体、`reversi` の `worker_threads` 思考エンジン、`src/index.ts` の切り替え(現行 `src/config.ts` は既存テスト維持のため Milestone 2〜3 まで残し、新合成設定は移行完了時に `src/config.ts` へ統合)。

### 完了条件(Definition of Done)
1. `tsconfig.v2.json`(`strict: true`, `noImplicitAny: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`)で **`src/core/**` および v2 骨格ファイルの型エラーが 0 件** であり、`.github/workflows/ci.yml` で検証されること。
2. 既存 `tsconfig.json` の `exclude` に `src/core` 等を追加し、既存のビルド・型エラー件数・既存テスト 42 ファイル(`test/*.test.mjs`)が一切影響を受けず全件通ること。
3. 新基盤の単体テスト(`test/v2/*.test.mjs`、`built-v2/` を読み込んで実行)がすべて通り、CI でも実行されること。特に以下を必須とする:
   - **Legacy `memory.json` + `trend.json` → SQLite → Legacy `memory.json` + `trend.json` の往復テスト**、および **出力した `memory.json` が実 `lokijs` の `loadJSON()` で正常に読み込めること**
   - 優先度ルーター(`ACTIVE_CONTEXT` 最優先・`reaction='love'`・`immediate`・未登録コンテキスト処理)
   - `MfmService` の現行 `neutralize-mfm` / `strip-mfm` 全ケース互換
   - `JstClock` の `TZ` 非依存性
4. `src/core/` が `src/builtin/`・`src/extensions/`・既存の `src/modules/` を一切 import していないこと、および `src/core/` に `@bindThis` が含まれないことを CI で検証すること。
5. `package.json` へ追加した依存(`zod`, `@napi-rs/canvas`)と `@types/node` 更新後の `package-lock.json` が `node:lts-slim` コンテナ上で正常解決・`npm ci` できること。

---

## 2. ディレクトリ・モジュール構成

`docs/v2-architecture.md` の構成と完全一致させます。

```text
src/
├── routing.ts                    # ルーティング優先度ステージ宣言の骨格(Milestone 2〜3 で全28モジュール登録)
├── schedule.ts                   # 定時ジョブ JST 時刻表宣言の骨格(Milestone 2〜3 で全ジョブ登録)
├── v2-config.ts                  # Core + Builtin + Extensions の設定スキーマ合成(切替時に src/config.ts へ統合)
└── core/
    ├── index.ts                  # 公開エクスポート
    ├── types/
    │   ├── common.ts             # User, Note, ChatMessage, Visibility 等の型定義
    │   ├── module.ts             # AiModule, AiExtension, ExtensionPoint, HandlerResult
    │   └── message.ts            # IncomingMessage インターフェース(reply / react / friend 等)
    ├── config/
    │   ├── helpers.ts            # env パースヘルパー(boolean / number / commaArray / empty-as-unset / 秘密値マスク)
    │   ├── core-schema.ts        # Core 必須キーのみの Zod スキーマ
    │   └── loader.ts             # 優先順位(環境変数 > config.json > 既定値)統合ローダー＋外部プロンプト読込
    ├── db/
    │   ├── database.ts           # node:sqlite(DatabaseSync) 接続・WAL・busy_timeout・foreign_keys
    │   ├── schema.ts             # 管理テーブル含む全12テーブル DDL とマイグレーション管理
    │   ├── migrator.ts           # migrateFromLegacy / exportToLegacy(双方向マイグレータ)
    │   └── repositories/         # 型付き Repository 群
    ├── gateway/
    │   ├── misskey-client.ts     # 標準 fetch / FormData ベースの REST API・Drive Upload・リトライ
    │   └── misskey-stream.ts     # ws ベースの自動再接続・共有/非共有チャンネル多重化・chatUser管理
    ├── router/
    │   └── event-router.ts       # PRE_FILTER → STAGE 0(ACTIVE_CONTEXT) → STAGE 1..4 優先度ルーター・公開範囲ポリシー
    ├── scheduler/
    │   └── scheduler.ts          # JST 時刻ジョブ・ジッター付きインターバル・SQLite 永続タイマー
    └── services/
        ├── jst-clock.ts          # JstClock インターフェース / SystemJstClock / FakeJstClock
        ├── mfm-service.ts        # neutralizeMfm(正規表現互換) / stripMfm(mfm-js) / タグ付きテンプレート mfm``
        ├── morph-service.ts      # MorphAnalyzer インターフェース＋Sudachi 常駐プロセス実装
        ├── render-service.ts     # @napi-rs/canvas(Skia) ラッパー・GlobalFonts.registerFromPath
        ├── llm-service.ts        # Gemini 共通クライアント(x-goog-api-key・キー秘匿ログ・タイムアウト)
        └── custom-emoji-catalog.ts # 30分キャッシュ・初回失敗時1分リトライ・実在/センシティブ検証
```

---

## 3. コンポーネント別詳細設計

### 3.1 ランタイム・TypeScript 設定(`tsconfig.v2.json`)・CI
- **ランタイム**: `Dockerfile` の `node:lts-slim` を最新 LTS ダイジェスト(Node 26 LTS、`sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e`)へ更新し、`@types/node` を最新(`26.6.12`)へ揃える。手元ホスト(Node 24 LTS)でも開発・テストできるよう `package.json` の `engines.node` は `>=24.0.0` とし、コンテナ・CI では最新 Node 26 LTS で検証する。
- **TypeScript 最新化**: 既存 `tspc`(`ts-patch@3.3.0`)は `typescript@7.1.2` と非互換であることを Step 1-1 で確認したため、共存期間(Milestone 1〜3)は `ts-patch` 互換の **`typescript@5.9.3`** を使用し、Milestone 3 完了(`ts-patch` 撤廃)時に最新 **`7.x`** へ切り上げる。
- **既存 `tsconfig.json` との分離**: 移行期間中、既存 `tsconfig.json` の `exclude` に `"src/core"`, `"src/builtin"`, `"src/extensions"`, `"src/routing.ts"`, `"src/schedule.ts"`, `"src/v2-config.ts"` を追加し、既存 `tspc` の型エラー件数と `built/` 出力に影響を与えない。
- **`tsconfig.v2.json`**:
  - `target: "ES2024"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `outDir: "./built-v2"`
  - `strict: true`, `noImplicitAny: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`
  - 標準 `tsc -p tsconfig.v2.json` を使用(`ts-patch` / `typescript-transform-paths`・`@/*` パスエイリアスは使用せず相対 import に統一)。
- **CI ゲート追加(`.github/workflows/ci.yml`) & `docs/testing.md` 更新**:
  1. `npx tsc -p tsconfig.v2.json`(型エラー 0 必須、`built-v2/` を生成)
  2. `node --test 'test/v2/*.test.mjs'`(`built-v2/` を読み込んで全テスト実行)
  3. `src/core/` 配下に `@bindThis` や `../builtin`・`../extensions`・`../modules` への import が無いことの検証ステップ。

### 3.2 設定管理(`src/core/config/` と `src/v2-config.ts`)
- **レイヤー境界**:
  - `src/core/config/core-schema.ts` は **Core 必須キーのみ**(`host`, `i`, `master`, `serverName`, `memoryDir`, `sudachi`)および `host` から導出される **`wsUrl` / `apiUrl`** を定義する。
  - Builtin / Extensions 固有キー(`keywordEnabled`, `masterNickname*`, `trendIgnoredKeywords`, `notingGemini*`, `geminiCustomEmoji*`, `aichat*` 等)は各層のスキーマ断片として定義し、`src/v2-config.ts`(最終切替時に `src/config.ts`)で合成する。これにより `extensions/` を外しても最小ベース(`v2-base`)として成立する。
- **優先順位**: 環境変数(`process.env`) > `config.json`(存在時のみ) > 既定値。未知キーおよび廃止キー(`mecab`, `mecabDic`, `checkEmojisAtOnce`, `morphAnalyzer`)は後方互換のためエラーにせず無視(`strip`)する。
- **環境変数パース厳密仕様(`src/core/config/helpers.ts`)**:
  - **空文字の扱い**: 環境変数が `""` または空白のみの場合は **未設定(`undefined`)** とみなし、`config.json` や既定値へフォールバックする(`.env.example` の空欄で上書き事故を防ぐ)。
  - **Boolean**: `z.coerce.boolean()` は禁止(`"false"` が `true` になるため)。大小文字無視・前後空白トリム後に `true`/`1` → `true`、`false`/`0` → `false` のみ受理し、それ以外は明確なバリデーションエラーとする。
  - **数値・範囲外フォールバック**: `keywordProperRate`・`notingGeminiRate`(0〜1)は現行仕様どおりパース失敗・範囲外で既定値へフォールバック。`aichatRandomTalkProbability`・`aichatRandomTalkIntervalMinutes` は数値文字列も受理。その他数値(`masterNicknamePerUserDaily` 等)は不正値ならエラー。
  - **配列4項目**: 環境変数ではカンマ区切り文字列を分割し、前後空白トリム・空要素除外(`string[]`)。`config.json` では既存の `string[]` をそのまま受理。
  - **秘密値の秘匿**: バリデーションエラー整形時に `AI_TOKEN`(`i`)・`AI_GEMINI_API_KEY`(`geminiProApiKey`)・`AI_PLAMO_API_KEY`(`pLaMoApiKey`)の入力値を絶対に例外メッセージやログに出力しない(キー名と理由のみ出力)。
- **既定値の変更点**: `AI_DATA_DIR` / `memoryDir` の既定値を現行 `.` から Docker 標準の `data` へ変更する(挙動変更として `docs/config.md` と `.env.example` にも明記)。複数行プロンプトは `.env` で扱いにくいため `AI_PROMPT_FILE` / `AI_NOTING_GEMINI_PROMPT_FILE` を推奨とする。

### 3.3 `JstClock`(`src/core/services/jst-clock.ts`)
- 環境変数 `TZ` に依存せず、常に `Asia/Tokyo`(+09:00)の時刻を算出する(`ms + 9 * 3600_000` の UTC 部品抽出)。
- 提供 API: `nowMs()`, `jstParts(ms?)`(`month0` は 0 始まりでおみくじ seed 互換), `jstDateKey(ms?)` (`YYYY-MM-DD`), `startOfJstDayMs(ms?)`, `isLastDayOfMonth(ms?)`。
- テスト用 `FakeJstClock`(`setMs()`, `advanceMs()`)を同梱。

### 3.4 SQLite 基盤 & 双方向マイグレータ(`src/core/db/`)
- **ドライバ**: Node.js 標準 `node:sqlite`(`DatabaseSync`)。PRAGMA: `journal_mode = WAL`, `busy_timeout = 5000`, `foreign_keys = ON`, `synchronous = NORMAL`。
- **テーブル一覧(管理テーブル含む全12テーブル)**:
  *(※`learned_adjectives`・`ignored_keywords`・`trend_buckets` は主に `extensions/` が利用するが、DB スキーマの一元管理方針に従い `src/core/db/` で作成する。`v2-base` 単体起動時は空テーブルのまま害なく共存する)*
  1. `schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`
  2. `kv_state(namespace TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(namespace, key))`
  3. `friends(user_id TEXT PRIMARY KEY, name TEXT, love REAL NOT NULL DEFAULT 0, reversi_strength INTEGER, married INTEGER NOT NULL DEFAULT 0, per_modules_data_json TEXT NOT NULL DEFAULT '{}', user_cache_json TEXT NOT NULL DEFAULT '{}', extra_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL)`
  4. `learned_keywords(id INTEGER PRIMARY KEY AUTOINCREMENT, keyword TEXT NOT NULL UNIQUE, normalized_key TEXT NOT NULL, kind TEXT, learned_at INTEGER NOT NULL, refreshed_at INTEGER)` — INDEX `(normalized_key)`, `(learned_at)` ※表記完全一致 UNIQUE(照合時は `normalized_key` で NFKC・大小無視照合)
  5. `learned_adjectives(id INTEGER PRIMARY KEY AUTOINCREMENT, keyword TEXT NOT NULL UNIQUE, stem TEXT, kind TEXT, learned_at INTEGER NOT NULL)` — INDEX `(learned_at)`, `(stem)` ※現行データ `{ keyword, learnedAt }` と互換にするため `keyword` を主項目とし、`stem`/`kind` は NULL 許容
  6. `ignored_keywords(raw_word TEXT PRIMARY KEY, normalized_key TEXT NOT NULL, created_at INTEGER NOT NULL)` — INDEX `(normalized_key)` ※書き戻し時に元表記を完全復元するため `raw_word` を PK とする
  7. `trend_buckets(period TEXT NOT NULL, normalized_key TEXT NOT NULL, count INTEGER NOT NULL, surface_counts_json TEXT NOT NULL, PRIMARY KEY(period, normalized_key))` — `period` は `'daily' | 'weekly' | 'monthly'`
  8. `reminders(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, note_id TEXT, is_chat INTEGER NOT NULL, thing TEXT, quote_id TEXT, notify_at INTEGER, times INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, extra_json TEXT NOT NULL DEFAULT '{}')` — INDEX `(notify_at)`, `(user_id)`
  9. `timers(id TEXT PRIMARY KEY, module TEXT NOT NULL, fire_at INTEGER NOT NULL, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL)` — INDEX `(fire_at)`, `(module)`
  10. `contexts(id TEXT PRIMARY KEY, is_chat INTEGER NOT NULL, note_id TEXT, user_id TEXT, module TEXT NOT NULL, key TEXT, data_json TEXT, expires_at INTEGER, created_at INTEGER NOT NULL)` — INDEX `(note_id)`, `(user_id)`, `(module, key)`
  11. `game_sessions(id TEXT PRIMARY KEY, game_type TEXT NOT NULL, status TEXT NOT NULL, data_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)` — INDEX `(game_type, status)`
  12. `aichat_histories(post_id TEXT PRIMARY KEY, user_id TEXT, type TEXT NOT NULL, from_mention INTEGER NOT NULL, api TEXT, grounding INTEGER, history_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL)` — INDEX `(created_at)`

#### 全13コレクション + `trend.json` フィールド単位マッピング & エッジケース方針

| 現行コレクション | 主キー生成・変換ルール | 欠損・重複・メタデータ扱い |
|---|---|---|
| `meta` | `kv_state(namespace='meta', key='root', value_json)` | `lastWakingAt` 等の全プロパティを JSON 保持 |
| `moduleData` | `kv_state(namespace='moduleData', key=doc.module, value_json)`。ただし `module='keyword'` の `data.ignored` は `ignored_keywords(raw_word, normalized_key)` へも分離 | `exportToLegacy` 時は `ignored_keywords.raw_word` から `keyword.data.ignored` 配列を完全復元 |
| `lastEmoji` | コレクション(`find({})`)の先頭1件を `kv_state(namespace='lastEmoji', key='root', value_json)` へ移行(`{ id, updatedAt }`) | 空コレクションなら未登録。`exportToLegacy` 時は1件のドキュメントとしてコレクションへ復元 |
| `friends` | `user_id = doc.userId`, `name = doc.name ?? null`, `love = doc.love ?? 0`, `reversi_strength = doc.reversiStrength ?? null`, `married = doc.married ? 1 : 0`, `per_modules_data_json = JSON.stringify(doc.perModulesData ?? {})`, `user_cache_json = JSON.stringify(doc.user ?? {})`, その他(`lastLoveIncrementedAt`, `todayLoveIncrements`, `transferCode` 等の全フィールド)は `extra_json` へ保持 | `userId` 欠損行はスキップしレポート記録。重複 `userId` は後のレコードで上書きマージ |
| `reminds` | `id = doc.id` (現行は `msg.id`), `note_id = doc.isChat ? null : doc.id`, `user_id = doc.userId`, `is_chat = doc.isChat ? 1 : 0`, `thing = doc.thing ?? null`, `quote_id = doc.quoteId ?? null`, `notify_at = doc.notifyAt ?? null`(現行の催促型は NULL), `times = doc.times ?? 0`, `created_at = doc.createdAt ?? now`, その他は `extra_json` | `id` または `userId` 欠損行はスキップしレポート記録 |
| `timers` | `id = doc.id`, `module = doc.module`, `fire_at = doc.insertedAt + doc.delay`, `payload_json = JSON.stringify(doc.data ?? null)`, `created_at = doc.insertedAt` | `exportToLegacy` 時は `insertedAt = created_at`, `delay = fire_at - created_at` を復元 |
| `contexts` | 元ドキュメントに `id` が無いため `id = doc.id ?? (doc.$loki != null ? 'ctx-loki-' + doc.$loki : randomUUID())` で採番 | `is_chat`, `note_id`, `user_id`, `module`, `key`, `data_json` を保持。`exportToLegacy` 時は `id` / `expires_at` を除いて Loki 文書を再構築 |
| `guessingGame` | 元ドキュメントに `id` が無いため `id = doc.id ?? (doc.$loki != null ? 'guessing-loki-' + doc.$loki : 'guessing-' + randomUUID())`、`game_type = 'guessing'`, `status = doc.isEnded ? 'ended' : 'active'`, 全フィールドを `data_json` | `$loki` / `meta` は除外して保持 |
| `kazutori` | `id = doc.postId ? 'kazutori-' + doc.postId : (doc.$loki != null ? 'kazutori-loki-' + doc.$loki : 'kazutori-' + randomUUID())`, `game_type = 'kazutori'`, `status = doc.isEnded ? 'ended' : 'active'`, 全フィールドを `data_json` | `$loki` / `meta` は除外して保持(`guessingGame` と PK 衝突しない) |
| `aichatHist` | `post_id = doc.postId`, `user_id = null`(元データに無いため移行時は NULL、v2 新規保存時から記録), `type = doc.type`, `from_mention = doc.fromMention ? 1 : 0`, `api`, `grounding`, `history_json = JSON.stringify(doc.history ?? [])`, `created_at = doc.createdAt` | `postId` 重複は新しい `createdAt` を採用 |
| `_keyword_learnedKeywords` | `keyword = doc.keyword`, `normalized_key = normalize(doc.keyword)`, `kind = doc.kind ?? null`, `learned_at = doc.learnedAt ?? 0`, `refreshed_at = doc.refreshedAt ?? null` | **重複マージ**: 同一 `keyword` があればロールバックせず、最古の `learned_at` と最新の `refreshed_at` を保持。空文字はスキップしレポート出力 |
| `_keyword_learnedAdjectives` | `keyword = doc.keyword`, `stem = doc.stem ?? null`, `kind = doc.kind ?? null`, `learned_at = doc.learnedAt ?? 0` | 現行 `{ keyword, learnedAt }` を欠損なく移行。**重複マージ**: 同一 `keyword` があれば最古の `learned_at` を保持。空文字はスキップしレポート出力 |
| `_keyword_trend`(旧) + `data/trend.json` | 日次(`counts`, `variants`) → `period='daily'`、週次(`weekly.counts`, `weekly.variants`) → `period='weekly'`、月次(`monthly.counts`, `monthly.variants`) → `period='monthly'`。`variants` が文字列 `s` なら `{ [s]: count }`、オブジェクトならそのまま `surface_counts_json` へ格納(`counts` のみ存在し `variants` が欠けている場合は `{ [normalizedKey]: count }` で補完しレポート記録、`count <= 0` はスキップ)。`lastNoteId` → `kv_state('trend', 'lastNoteId')`、`seenNoteIds: string[]` → `kv_state('trend', 'seenNoteIds')` | 現行 `loadOrCreateDoc()` と同じく、**`trend.json` が存在する場合は `trend.json` のみを使用し、旧 `_keyword_trend` は無視する(合算しない)**。`trend.json` が無い場合のみ旧 `_keyword_trend` の先頭1件を移行する。`exportToLegacy` 時は `trend_buckets` + `kv_state('trend', ...)` から `counts`/`variants`(1表記なら文字列へ正規化、2表記以上ならマップ)/`weekly`/`monthly`/`seenNoteIds`/`lastNoteId` を再構築し `trend.json` を書き戻す(往復テストでは1表記マップの文字列正規化を同値とみなす) |

- **再実行ガード**: 移行完了時に `kv_state(namespace='system', key='legacy_migrated_at')` を記録。すでに存在する場合はデフォルトで実行を拒否(`force: true` 明示時のみ再実行)。
- **マイグレーションレポート**: 移行した件数・重複マージ件数・スキップ件数(理由付き)を構造化オブジェクトで返す。
- **`exportToLegacy` の LokiJS + `trend.json` 互換保証**:
  - `memory.json`: 実 `lokijs` インスタンス(`new loki('memory.json')`)に元の全13コレクション作成オプションを再現して `addCollection` + `insert` し `serialize()` で出力する(`meta: {}`, `contexts: { indices: ['key'] }`, `timers: { indices: ['module'] }`, `friends: { indices: ['userId'] }`, `moduleData: { indices: ['module'] }`, `reminds: { indices: ['userId', 'id'] }`, `guessingGame: { indices: ['userId'] }`, `aichatHist: { indices: ['postId'] }`, `_keyword_learnedKeywords: { indices: ['userId'] }`, `lastEmoji: { indices: ['id'] }`, `_keyword_learnedAdjectives: {}`, `kazutori: {}`, `_keyword_trend: {}` ※空のまま作成)。テストでは別の実 `lokijs` インスタンスの `loadJSON()` で読み込み、元データとの業務データ同値性を検証する。
  - `trend.json`: `TrendDoc` 形式(`counts`, `variants`, `weekly`, `monthly`, `seenNoteIds`, `lastNoteId`)を完全再構築し、往復テストで同値性を検証する。

### 3.5 ルーター・スケジューラ・共通サービス
- **EventRouter(`src/core/router/event-router.ts`)**:
  - `PRE_FILTER`: 自分自身・Bot 除外、`resolveReplyVisibility(msg)`(公開→公開、ホーム→ホーム、フォロワー限定→ダイレクト、ダイレクト→ダイレクト)。
  - `STAGE 0 (ACTIVE_CONTEXT)`: チャットは `userId`、ノートは `replyId` で検索 → 該当モジュールの `contextHook` 実行。
    - もしコンテキストの `module` が未登録だった場合: 現行の例外送出を改め、孤立コンテキストを削除してログ出力し STAGE 1 へフォールバックする。
    - `contextHook` の戻り値が `false` のときのみ STAGE 1 へ進む。`false` 以外(`true` / `HandlerResult` / `undefined`)を返した場合はここで終了し、`HandlerResult` のリアクション適用を行う。
  - `STAGE 1..4`: 登録順に `mentionHook` を評価し、`true` または非 `null` の `HandlerResult` オブジェクトを返した時点で停止する(`false` / `undefined` の場合は次のモジュールへ進む。型定義上 `null` は戻り値に許さないが、実行時に `null` が返った場合も現行 `src/ai.ts` 互換で停止とする)。
  - **リアクション・待機互換**: 現行 `src/ai.ts` と同じ `reaction` 既定値(`'love'`、`null` でリアクションなし)、`immediate` フラグ(`false` 時は 1 秒待機後にリアクション)を維持する。
- **Scheduler(`src/core/scheduler/scheduler.ts`)**:
  - `registerDailyJob(id, { hour, retryLimit = 3, retryIntervalMs = 180_000, legacyKey?, onRun })`:
    - 現行 `chart` / `maze` / `check-custom-emojis` と同じ **「指定 `hour`(JST)の時間帯内かつ当日未実行なら実行。時間帯を過ぎてから再起動した場合はキャッチアップせず次回へ回す」** 方式を既定とする。
    - **旧日付キーとの切替日互換**: v2 の実行記録(`kv_state('scheduler.daily', id)`)は新形式 `YYYY-MM-DD` のみと比較し、`legacyKey: { module, field }` 指定時のみ旧 `moduleData.<module>.data.<field>` を旧形式 `` `${y}-${month0}-${d}` `` と比較する(10月12日と11月12日の形式衝突を防ぐ)。
    - 失敗時は `retryIntervalMs`(既定3分)おきに最大 `retryLimit` 回再試行し、失敗カウントは `(id, jstDateKey)` 単位で管理(日付が変わればリセット)。
  - `registerIntervalJob(id, { minMs, maxMs, runImmediately?, rng?, onRun })`: 固定またはジッター付き(`minMs === maxMs` で固定)。
  - `schedulePersistentTimer(module, delayMs, payload, { id?, skipIfExpiredMs? })`:
    - `timers` テーブルへ永続化し、1秒ティックで `fire_at <= now` を発火。
    - 起動時にすでに期限超過しているタイマーは、`skipIfExpiredMs` が未指定なら即時発火、指定されていて `now - fire_at > skipIfExpiredMs` なら発火せず破棄(アンケート・数取りの遅れたリマインド防止)。
    - コールバック未登録のモジュールのタイマーは削除せず保持する(警告ログは1モジュール1回のみ)。`exportToLegacy` 時は `__v2Timer` ラッパーを外して生の `payload` を v1 互換で書き戻す(`skipIfExpiredMs` は v1 側に無いため仕様上省略される)。
- **MfmService(`src/core/services/mfm-service.ts`)**:
  - `neutralizeMfm(text)`: **現行 `src/utils/neutralize-mfm.ts` の正規表現ベースの全角変換ロジックをそのまま引き継ぐ**(挙動変更リスクを避けるため `mfm-js` 化しない)。タグ付きテンプレート `` mfm`...${userText}...` `` も内部でこれを使う。
  - `stripMfm(text)`: 現行 `src/modules/keyword/strip-mfm.ts` の `mfm-js` ベースロジックを引き継ぐ。
- **MorphService(`src/core/services/morph-service.ts`)**:
  - `MorphAnalyzer` インターフェース(`tokenize(texts: string[]): Promise<MorphToken[][]>`)。
  - **Sudachi 常駐プロセスのデッドロック防止**: `sudachipy` は Python CLI のためパイプ接続時に stdout がブロックバッファリングされる。対策として **`PYTHONUNBUFFERED=1` を付与したうえで、1行ごとに `flush=True` を行う極小 Python ラッパー(または `sudachi.rs` CLI バイナリ)** を常駐させる。あわせて **現行 `src/modules/keyword/sudachi.ts` と同じ入力正規化(`replace(/\s+/g, ' ')` および 5000 文字切り詰め)** を必須とし、バッチ内の入力件数と `EOS` 数の完全一致を検証する。
  - Step 1-4 実装時に、実環境の Sudachi(または本番 Dockerfile イメージ)でパイプフラッシュ・大容量バッチ・タイムアウト自動再起動を必ず実測検証する。
- **RenderService(`src/core/services/render-service.ts`)**: `@napi-rs/canvas` の `createCanvas` と `GlobalFonts.registerFromPath('./font.ttf', 'CustomFont')` をラップ。
- **LlmService(`src/core/services/llm-service.ts`) & CustomEmojiCatalog(`src/core/services/custom-emoji-catalog.ts`)**: Gemini API 呼び出し(`x-goog-api-key`・キー秘匿ログ・タイムアウト)と Misskey `emojis` 30分キャッシュ・初回失敗時1分リトライ。

---

## 4. 依存パッケージ変更とロックファイル方針

- **追加・更新する依存(基本すべて最新安定版へ揃える)**:
  - `typescript`: `5.9.3`(共存期間中。Milestone 3 の `ts-patch` 撤廃時に `7.x` 最新へ切替)
  - `zod`: `4.6.7`
  - `@napi-rs/canvas`: `1.2.1`(Skia プリビルド・Cairo/Pango 非依存)
  - `@types/node`: `26.6.12`(最新 Node LTS 合わせ)
  - `mfm-js`: `0.29.0`、`ws`: `8.23.4`(既存テスト全通過を確認しつつ最新化)
- **追加しないもの**: 外部 SQLite ドライバ(`node:sqlite` 標準利用)、ORM、`dotenv`。
- **ロックファイル生成**: `node_modules` の無い一時ディレクトリに `package.json` と `.npmrc` を置き、`node:lts-slim` コンテナで `npm install --package-lock-only` → `npm ci` で `@napi-rs/canvas` の Linux バイナリ解決を検証。

---

## 5. 実装ステップ(コミット分割計画)

ユーザー承認後、以下の4ステップで実装・単体テスト・クロスレビュー(`--archive`)を順に実施します。

1. **Step 1-1**: 依存最新化(`zod@4.6.7`, `@napi-rs/canvas@1.2.1`, `@types/node@26.6.12`, `mfm-js@0.29.0`, `ws@8.23.4`, `typescript@5.9.3`)・`package-lock.json` 更新・`tsconfig.v2.json`・既存 `tsconfig.json` の `exclude`・`.github/workflows/ci.yml` ゲート追加・`docs/testing.md` / `docs/config.md` / `.env.example` 更新・`src/core/types/`・`src/core/config/`・`src/v2-config.ts`・`src/core/services/jst-clock.ts` ＋ 単体テスト
2. **Step 1-2**: `src/core/db/`(SQLite 接続・全12テーブル DDL・全 Repository・双方向マイグレータ) ＋ 実 `lokijs` 往復マイグレーション単体テスト
3. **Step 1-3**: `src/core/services/mfm-service.ts`・`src/core/router/`・`src/routing.ts`(骨格)・`src/core/scheduler/`・`src/schedule.ts`(骨格) ＋ 単体テスト
4. **Step 1-4**: `src/core/gateway/`(`MisskeyClient`, `MisskeyStream`)・`src/core/services/`(`MorphService` ※実 Sudachi でフラッシュ検証、`RenderService`, `LlmService`, `CustomEmojiCatalog`) ＋ 単体テスト
