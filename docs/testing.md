# テスト

このフォークで追加した処理の単体テストは `test/` にある。Node 標準の `node:test` で書いていて、追加の依存はない。
ビルドした `built/` を読み込んで確かめる(パスの別名 `@/` を、ビルドで解決するため)。

## 方針

1. **単体テスト**(`test/`)で、変えた処理を確かめる。
2. **機能試験**: 変えた機能ごとに、実際の Misskey と藍を動かして確かめる。単体テストを書いた機能も、試験した内容を抜粋して、必ず実際に動くかを確かめる。
   - 環境は Docker のコンテナで、本番に近い形で作る。藍は本番と同じ `Dockerfile`(同じビルド引数)でビルドしたイメージ、Misskey は本番と同じ版・設定にする。
     そうしないほうがよい場合は、理由を示して、承認を得てから行う。
   - 待ち時間(数十分〜1日)は、コードを変えずに縮める。藍の記憶の時刻を過去にずらす、タイマーの間隔を縮める細工を読み込む(`NODE_OPTIONS=--require`)、タイムゾーンをずらす、など。
3. **偽物を作らない。** 形態素解析(Sudachi・MeCab)のような外部コマンドは、決まった出力を返す偽物で代用せず、本物を使う。
   入っていない環境では、そのテストは skip する(入れるかは、その都度決める)。
   ライブラリのエラーなど、どうしても形を真似る場合は、実物と同じ形にする(例: got のエラーは、ステータスを `err.response.statusCode` に持つ。
   `err.statusCode` で真似たテストは通っても、本番では動いていなかった)。
4. 機能試験で分かったことは、テストに足す(実物と違う前提で書かれたテストを直す)。

## 実行

### 現行コードのテスト
```sh
(npm run build || true) && node --test 'test/*.test.mjs'
```

### v2 基盤のビルドとテスト(Milestone 1 以降)
```sh
npm run build:v2 && npm run test:v2
```

- `npm run build:v2` は `tsconfig.v2.json` で型エラー 0 件を必須として `built-v2/` へ出力する。`npm run test:v2` は `test/v2/*.test.mjs` を実行する(CI でも実行される)。
- 移行期間中の既存 `npx tsc --noEmit` の基準エラー件数は 80 件(`@types/node@26` 更新に伴う `src/modules/aichat/index.ts` の `got.post` 2件を含む。v2 移行完了時に 0 件となる)。

- `npm run build` は upstream の型エラーにより終了コード 2 で終わるため、`|| true` を挟むか別行で実行する。

- 引数はファイルのパターンで渡す(`node --test test/` とディレクトリを渡すと、正しく動かない)。
- `config.json` が無い環境では、モジュール全体を動かすテスト(下の表の「要 config.json」)は飛ばされる(`# config.json がない`)。
  モジュールが読み込み時に `config.json` を読むため。
- `package.json` の `test`(`jest`)は upstream のもので、使っていない。
- `test/` は `.dockerignore` で除外しているので、イメージには入らない。CI ではまだ実行していない。
- 形態素解析のテスト(`keyword-morph.test.mjs`)は、本物の `sudachipy`(本番のイメージと同じ版・full 辞書)が `PATH` に要る。
  無ければ skip する。手元に入れるなら、venv に `pip install sudachipy==<版> sudachidict_full==<版>`(版は `Dockerfile` の `sudachipy_version`・`sudachidict_version`)。

## テストの一覧

| ファイル | 対象 | 内容 |
|---|---|---|
| `keyword-pick-candidate.test.mjs` | 学習: 覚える語の選び方(`pick-candidate.ts`) | 固有名詞の割合が設定どおりになる、片方が空のときの切り替え、長い語の優先、`keywordProperRate` の解釈、`{ token, noteId }` 候補の保持 |
| `keyword-learn-reaction.test.mjs` | 学習: 学習元ノートへのリアクション(`keyword` モジュール) | フォロー中ユーザーの学習元ノートへ `:ablobcatpnd_techo:` でリアクションを送る、未フォロー時は送らない、失敗時も例外を投げずログに残す、投稿後のリアクション実行(要 config.json。`learn()` 結合は sudachipy が必要) |
| `keyword-token-filter.test.mjs` | 学習: 覚える語の判定と分類(`token-filter.ts`) | 人名は姓・名だけ除く、普通名詞の条件、読みが無い語と `/forget` した語の除外、固有名詞と普通名詞の見分け、「よく見かけた言葉」の対象(2文字以上の固有名詞・3文字以上の普通名詞一般・3〜15文字のカタカナ未登録名詞・NFKC除外照合) |
| `keyword-morph.test.mjs` | 学習: Sudachi の形態素解析(`sudachi.ts`) | 本物の Sudachi で解析し、テキストごとに IPADIC 形式のトークンを返す、覚える語の判定(固有名詞・人名の姓・普通名詞)、空配列時は Sudachi プロセスを起動しない(要 sudachipy) |
| `keyword-strip-mfm.test.mjs` | 学習: MFM の取り除き(`strip-mfm.ts`) | 関数・装飾・リンク・URL・メンション・ハッシュタグ・引用・コード・絵文字・`<plain>` の扱い、閉じていない MFM、長い本文 |
| `keyword-note-filter.test.mjs` | 学習: Bot の投稿の除外(`note-filter.ts`) | Bot の投稿は除く、Bot でない・情報が無い投稿は除かない |
| `keyword-learn-interval.test.mjs` | 学習: 間隔(`learn-interval.ts`)と予約 | 15〜45分の一様で平均30分、乱数の端の値、学習が失敗しても予約が続く(要 config.json) |
| `keyword-forget-adjective.test.mjs` | 学習: 覚えない形容詞の忘却(`keyword` モジュール) | 覚えない形容詞の一覧に当てはまる語が、日付が変わったときの忘却で消える(要 config.json) |
| `aichat-gemini.test.mjs` | AI との会話(`aichat/gemini-model.ts`、`aichat` モジュール) | Gemini モデル ID の既定値・上書き・不正値フォールバック・URL 生成、ローカルユーザー判定、`aichatLocalOnly` によるリモート拒否とスレッド割り込み時の履歴維持(要 config.json) |
| `noting-gemini-note.test.mjs` | 独り言の Gemini 生成(`noting/gemini-note.ts`、`noting` モジュール) | 生成確率の正規化、ヒント語句抽出、日本時間の時間帯判定、プロンプト組み立て、MFM 無害化・長さ制限、`thought` 除外、失敗・空出力時のログ(キー非出力)とテンプレートへのフォールバック(要 config.json) |
| `noting-pick-note.test.mjs` | 独り言(`pick-note.ts`、`noting` モジュール) | 語句を使うテンプレートが40%、均等に選ばれる、1日に平均30.24件(要 config.json) |
| `kazutori-module.test.mjs` | 数取りゲーム(`kazutori` モジュール) | 15分制限、8〜23時の1時間ごと5%ランダム起動(時間帯外・進行中・1時間クールダウン除外)、残り5分の純粋RN・残り1分の引用RN・15分終了、途中再起動時の重複リマインド防止、メンション「数取り」の手動起動(要 config.json) |
| `poll-reminder.test.mjs` | アンケートのリマインド(`poll` モジュール) | 残り5分・残り1分・結果発表の3つの永続タイマー登録、残り5分の純粋RN・残り1分の引用RN、終了後の遅延発火スキップ、従来の結果発表動作(要 config.json) |
| `reminder-notify.test.mjs` | リマインダーの催促(`reminder` モジュール) | 放っておかれた回数に応じた言い方、2ヶ月を過ぎたら 10% で忘れる、消すときに登録したキーで待ち受けを解除する、日時を指定したものは1回だけ知らせて消す(要 config.json) |
| `reminder-register.test.mjs` | リマインダーの登録(`reminder` モジュール) | 内容に空白・改行があっても最初の語が消えない、大文字小文字を残す、内容も引用もなければ断る、日時を指定した登録(タイマー・返事・断る範囲・日時と読まない言葉・一覧)(要 config.json) |
| `reminder-parse-when.test.mjs` | 日時の読み取り(`reminder/parse-when.ts`) | 相対・今日/明日・日付・時刻・午前午後、年や月をまたぐ、日時と読まない言葉、指定できる範囲 |
| `message-reply-visibility.test.mjs` | 返信の公開範囲(`src/message.ts`) | 元の投稿と同じ範囲、フォロワー限定はダイレクト(要 config.json) |
| `serifs-notation.test.mjs` | セリフの表記(`src/serifs.ts`) | 三点リーダーに「・・・」を使わない、波線に「〜」を使わない(upstream の独り言を除く)、感嘆符の全角・半角を混ぜない、文末に空白を残さない |
| `talk-by-love.test.mjs` | トーク: 親愛度に応じたセリフ(`src/modules/talk/by-love.ts`) | 既定の境目(5 / -3)、反応ごとの境目、love・hate が無いとき、呼び名の受け渡し |
| `talk-nickname.test.mjs` | トーク: あだ名の提案と引き直し、ほかの人のあだ名(`talk/nickname.ts`、`talk` モジュール) | 呼び名にできる条件、出したあだ名を飛ばす、10回で諦める、引き直しの言葉、引き直しで出したあだ名と回数を引き継ぐ、もう出せないとき、「はい」「いいえ」「やだ、別の」の判定、承諾・断りの言葉、以前の形の待ち受け、チャットの待ち受けの期限と文の頭の判定、敬称(君・先輩・先生)・カタカナの「アダナ」・メンションでほかの人・藍・本人を分ける、呼びかけと一人称の「の」を外す、メンションと敬称のあいだの空白、自分へのメンション、藍のユーザー名へのメンション、メンションに「さん」を付ける、あだ名はいらないという言葉、マスターのあだ名を使わないときのマスターの名前、ほかの人のあだ名では呼び名を変えない、ほかの人の名前の記号を無効にする、提案の返信の失敗(要 config.json) |
| `talk-master-nickname.test.mjs` | トーク: マスターのあだ名(`talk/master-nickname.ts`、`talk` モジュール) | 設定の既定値と解釈(呼び名にも表示名にもしないなら、伝え方が何でも使わない)、同じ人の1日の回数と全体の間隔、マスターの名前・メンションの判定、メンション・チャット・伝えない設定での呼び名を変えた知らせと公開範囲(上限の設定)、メンションの投稿の先頭に頼んだ人のメンション、使わない設定ではほかの人と同じ提案(マスターには送らない、返事を待つ)、間隔の分指定と以前の時間指定、チャットで頼まれたときのチャットへの返事とその失敗、頼んだ人の書き方(表示名・ユーザー名・無効にする記号)、マスターを呼ぶ言い方(設定の先頭)、制限にかかったときの返事、伝えられなかったときに記録を戻す(マスターに届いたあとの失敗は戻さない)、マスター本人(要 config.json) |
| `master-nickname-commands.test.mjs` | マスターのあだ名: コマンドの解釈(`master-nickname/commands.ts`) | 設定・表示名の変更のコマンド、値がおかしいときの書き方 |
| `master-nickname-token.test.mjs` | マスターのあだ名: 許可(トークン)の検証(`master-nickname/token-check.ts`) | 権限ごとの調べ方(本物の `/api.json` の写し `test/fixtures/misskey-api-permissions.json`)、どの権限を持つトークンでも書き込みの API が処理まで進まない、要らない権限・ブラウザのトークン・ほかの人・権限が足りない・分からないときは使わない |
| `master-nickname-module.test.mjs` | マスターのあだ名: コマンドと表示名の変更(`master-nickname` モジュール、talk とのつなぎ) | 設定のコマンドの優先と reset、コマンドの返事でのマスターの呼び方(設定の先頭、空なら「ご主人様」)、コマンドはチャットだけ、許可の受け取り(MiAuth の待ち受け)と検証、承認(はい・いいえ・期限切れ・承認待ちの間の依頼。呼び名にもしない設定ならほかの人と同じ提案)、すぐ変える(マスターへの知らせと頼んだ人への返事は同じ文、依頼者の行はマスターへのチャットだけ)、変えられないとき、revert・forget、ほぼ同時の依頼で2回聞かない、承認待ちの「はい」を提案の返事より優先する、表示名を変える流れで users/show を呼ばない、許可を取り直したときの案内、すぐ変えたことの知らせは伝え方が mention ならメンションの投稿(失敗したらチャット)・承認の問いかけはチャット(要 config.json) |
| `chart-periodic-trend.test.mjs` | チャート: 22時台の投稿数チャートと23時台のランキングまとめ投稿(`chart` モジュール) | 月末日判定(`isLastDayOfMonth`)、22時台・23時台以外のスキップ、22時台の投稿数チャート単独投稿と重複防止・失敗時打ち切り、平日23時台の日次単独投稿と0件スキップ、日曜23時台の日次+週次まとめ、日曜かつ月末日の日次+週次+月次(最大3枚)まとめ、画像アップロード失敗時のフォールバック文(MFM無害化)、投稿失敗時の全期間復元・最大3回再試行(画像削除なし)、投稿途中の学習データ保持、トップ10の強制学習・再学習と本文への追記(`keywordEnabled=false`・投稿失敗時は未学習)(要 config.json) |
| `trend-module.test.mjs` | ワード集計の独立収集(`trend` モジュール) | 初回1ページ取得と `lastNoteId` 保存、2回目以降の `untilId` ページネーション遡り、削除済み `lastNoteId` の停止と巻き戻り防止、1収集周期内の同一ユーザー連投制限・Bot/CW/非公開/自分/`/forget`/`config.trendIgnoredKeywords` 除外、普通名詞・OOV カタカナ名詞の集計、解析失敗時に `lastNoteId` を進めないこと(要 config.json) |
| `chart-render-ranking.test.mjs` | チャート: ランキング画像描画(`chart/render-ranking.ts`) | 同率順位の計算(`rankItems`)、代替テキストの整形と500字上限(`formatRankingAlt`)、1件・10件・同率・長い語句・0件・カスタムタイトル・4桁件数で 1280x768 の PNG が生成される |
| `check-custom-emojis.test.mjs` | 絵文字の追加の確認(`check-custom-emojis` モジュール) | 初回は新しい順に最大5件を古い順で投稿、新着を100件ずつ全件取得(上限10ページ、続きは次の回)、常にまとめ投稿で20件ごとに分割(20/20/5)、CW の注釈(件数・ページ表記・100字を超えるときの呼び名)、3000字を超えるときの再分割、件数は取得した全件数、上限で止まったときの「続きは次の回に」、投稿が全部終わってから最後のIDを保存(途中の失敗では保存しない)、頼まれたときは頼んだ投稿への返信(公開範囲を引き継ぐ)、取得の失敗は権限(401・403)かそれ以外かで文を分け、頼まれたら返事・定期ならマスターにチャット(要 config.json) |
| `talk-thanks.test.mjs` | トーク: 「ありがとう」への返事 | 親愛度 5 以上で好き、-3 以下で嫌い、そのあいだは普通(要 config.json) |
| `know.test.mjs` | 「〇〇って知ってる？」への返答(`know` モジュール) | 質問抽出・除外条件、名詞＋形容詞(語幹含む)の NFKC 照合、学習可否・人名除外・名詞トークン必須、Gemini プロンプト構築とサニタイズ、1〜4回目の繰り返し(無視時親愛度低下・`:meow_disappointed:`)、リモートからの Gemini 応答と 5% 学習・マスター通知・1日上限(モジュール結合は要 config.json) |
| `utils-choose-pool.test.mjs` | 2つの候補のどちらから選ぶか(`src/utils/choose-pool.ts`) | 割合どおりに選ぶ、片方が空のときの切り替え、乱数を1回だけ使う |
| `utils-neutralize-mfm.test.mjs` | 利用者が書いた文字列を、MFM などにならないようにする(`src/utils/neutralize-mfm.ts`) | 記号の全角化、制御文字、ほかの文字は変えない |
| `utils-is-master.test.mjs` | マスターの判定(`src/utils/is-master.ts`) | ローカルで同じユーザー名だけ、他のサーバの同名は除く、未設定なら誰もマスターではない |
| `utils-inc-love-once-a-day.test.mjs` | 親愛度を1日1回だけ上げる(`src/utils/inc-love-once-a-day.ts`) | 同じ日は1回だけ、日付が変われば再び上げる、モジュールのほかのデータは残す |
| `utils-notify-master.test.mjs` | マスターへのチャット通知(`src/utils/notify-master.ts`) | ユーザー名からIDを引いて送信、キャッシュ済みID指定時はAPI省略、未設定時は何もしない、失敗時は例外を投げずコールバックへ渡す |
| `utils-gen-item-with-keyword.test.mjs` | 学習した語句を混ぜたアイテム生成(`src/utils/gen-item-with-keyword.ts`) | 学習した形容詞＋名詞・形容詞＋既存アイテム・既存接頭辞＋名詞・修飾語なし、長さ上限、同日再現性、`learnedBefore` フィルタ |
| `utils-keyword-trend.test.mjs` | 「よく見かけた言葉」の日次・週次・月次集計(`src/utils/keyword-trend.ts`) | 投稿数順の上位取得とリセット、件数付き最大10件取得(`takeTrendWithCount`)、日次・週次・月次の独立カウントとリセット、投稿ID重複・1投稿内重複・1収集周期内同一ユーザー連投の除外、全角・半角(NFKC)と英字の大文字・小文字の合算と最頻表記の選出、同率時の日本語優先、スナップショット取り出しと復元(`takeTrendSnapshot` / `restoreTrendSnapshot`)、単一表記の文字列保持と昇格、`trend.json` 永続化と旧 `_keyword_trend` からの自動移行、旧形式データの互換、特別なプロパティ名の安全性、空配列・既読のみ時の未更新 |
| `utils-learn-trend-keywords.test.mjs` | ランキング上位語句の強制学習と忘却期間リセット(`src/utils/learn-trend-keywords.ts`、`keyword` モジュール) | 未学習語句の新規登録、既学習語句(NFKC・大小文字無視)の `refreshedAt` 更新と `learnedAt` 不変(おみくじ同日再現性)、`/forget` 済み語句の除外、`forget()` での `refreshedAt` による30日カウントリセット(要 config.json) |
| `utils-load-prompt-file.test.mjs` | プロンプトの外部ファイル読み込み(`src/utils/load-prompt-file.ts`) | 相対パス・絶対パス・UTF-8 BOM 除去、`fallback` より優先、未指定・空文字時はログ無しで `fallback`、存在しないファイル・空ファイル・サイズ上限超過・ディレクトリ・文字列以外の指定時はログを出して `fallback` |
| `utils-custom-emojis.test.mjs` | Gemini 向けカスタム絵文字活用(`src/utils/custom-emojis.ts`) | カタログ構築・大文字小文字照合、センシティブ除外と許可／除外カテゴリ、30分キャッシュと失敗時1分再試行、Sudachi 読み抽出とフォールバック、関連優先＋ランダム補完、入力絵文字のエイリアス補足、出力の捏造・センシティブ絵文字除去(URL・コード・時刻保護) |

## 書くときの注意

- **確率で決まる処理は、回数を十分に取り、許容幅に余裕を持たせる。** 割合の確かめでは、許容幅を標準偏差の5倍以上にする
  (乱数を固定できないので、たまたま外れて落ちるのを避けるため)。
- **時計は差し替える。** `node:test` の `mock.timers`(`setTimeout`・`setInterval`・`Date`)で、時間を進めて確かめる。
  学習の予約のように、失敗を外に出す処理(本番では `index.ts` の `uncaughtException` でログに残る)は、テストランナーが
  テストの失敗として扱う。`setTimeout` を自分で差し替えて、予約した処理の失敗を受け取って確かめる(`keyword-learn-interval.test.mjs`)。
- **`@bindThis` のメソッドに代入しない。** `mod.learn = …` と代入すると、デコレーターの setter が**クラス共通の関数**を書き換え、
  ほかのインスタンスにも効いてしまう。差し替えるときは `Object.defineProperty(mod, 'learn', { value: …, configurable: true, writable: true })` で、
  インスタンスに直接定義する。
- モジュールを動かすときは、藍本体(`ai`)を最小限の仮の実装にする(`account`・`moduleData`・`getCollection`・`log`・`post` など、
  そのモジュールが使うものだけ)。`lokijs` は `createRequire` でリポジトリのルートから読み込む。
- `serifs` などの共有のオブジェクトを書き換えたら、`finally` で元に戻す。
- テストのファイルは `tsc` の対象外。型エラーの件数のルール(CLAUDE.md)は、`src/` の変更にだけかかる。
