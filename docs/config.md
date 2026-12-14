# 設定(`config.json`)

`config.json` は、リポジトリ(Docker ならスタック)のルートに置く。Git 管理外で、イメージにも入れない。
書き方の見本は `example.json`、各項目の型は `src/config.ts`。**変えたら、Bot を再起動する**
(Docker は `docker compose up -d --force-recreate`。`restart` では反映されないことがある)。

真偽値と数値は二重引用符を付けずに書く(`true` / `false`、`0.6` など。`aichatRandomTalkProbability`・`aichatRandomTalkIntervalMinutes` のみ文字列でもよい)。
ドキュメントやコミットには、実際の値(接続先、ユーザー名、トークンなど)を書かない。

## 接続と基本

| 項目 | 既定 | 内容 |
|---|---|---|
| `host` | (必須) | Misskey サーバーの URL(`https://` から。末尾の `/` は付けない)。WebSocket と API の URL は、これから作る |
| `i` | (必須) | 藍として動かすアカウントのアクセストークン。秘密の値 |
| `master` | なし | マスターのユーザー名(このサーバーのユーザー)。管理コマンド、日次レポート、マスターのあだ名で使う。無ければ、これらは使わない |
| `serverName` | `このサーバー` | カスタム絵文字チェックの投稿に書く、サーバーの呼び名 |
| `memoryDir` | `.`(ルート) | 記憶(`memory.json`)の保存先。Docker では `data` にする(書き込めるのは `data/` だけ) |

## 機能の入り切り

| 項目 | 既定 | 内容 |
|---|---|---|
| `notingEnabled` | 有効 | `false` で、独り言(ランダムな投稿)をやめる。書かなければ有効 |
| `chartEnabled` | 有効 | `false` で、チャート機能と、キーワードの集計をやめる。書かなければ有効 |
| `keywordEnabled` | 無効 | `true` で、語句の学習を使う([features.md](features.md)、形態素解析が要る) |
| `reversiEnabled` | 無効 | `true` で、リバーシの対局を使う |
| `serverMonitoring` | 無効 | `true` で、サーバー監視を使う |
| `checkEmojisEnabled` | 無効 | `true` で、カスタム絵文字チェックを使う(常に20件ごとのまとめ投稿・CW 折りたたみ。`checkEmojisAtOnce` は残っていても無視する)。藍のアカウントに管理者権限と「絵文字を見る」権限のトークンが要る |

## 語句の学習と形態素解析

| 項目 | 既定 | 内容 |
|---|---|---|
| `keywordProperRate` | `0.6` | 覚える語を、固有名詞から選ぶ確率(0〜1)。範囲外・数でない値は既定値。[features.md](features.md) の「学習」 |
| `trendIgnoredKeywords` | `[]` | 「よく見かけた言葉」のランキング集計だけから除外する語句(文字列の配列。NFKC・大文字小文字をそろえて照合。学習には影響しない) |
| `sudachi` | `sudachipy` | sudachipy のコマンドのパス([morph-analyzer.md](morph-analyzer.md)) |

## aichat(AI との会話)

| 項目 | 既定 | 内容 |
|---|---|---|
| `geminiProApiKey` | なし | Gemini の API キー。秘密の値 |
| `geminiModel` | `gemini-3.5-flash-lite` | 通常時・`&gemini-flash`・Gemini 独り言で使う Gemini のモデル ID |
| `geminiProModel` | `gemini-3.8-flash` | `&gemini-pro` 指定時に使う Gemini のモデル ID |
| `geminiCustomEmojiEnabled` | 無効(`false`) | `true` で、`aichat`(Gemini) と Gemini 独り言(`noting`)でサーバーのカスタム絵文字を扱う(入力内の絵文字の意味理解・返答への使用・実在チェック) |
| `geminiCustomEmojiCategories` | `[]`(全カテゴリ) | `geminiCustomEmojiEnabled: true` のとき、出力候補に含めるカスタム絵文字のカテゴリ名の配列(空・未指定なら全カテゴリを対象) |
| `geminiCustomEmojiIgnoredCategories` | `[]` | `geminiCustomEmojiEnabled: true` のとき、出力候補から除外するカスタム絵文字のカテゴリ名の配列(`geminiCustomEmojiCategories` と併用時は除外を優先。`isSensitive: true` の絵文字は設定にかかわらず常に除外) |
| `pLaMoApiKey` | なし | PLaMo の API キー。秘密の値 |
| `prompt` | 内蔵のプロンプト | aichat のプロンプト(口調や返答のルール)。書けば置き換わる |
| `promptFile` | なし | aichat のプロンプトを読み込むファイルパス(相対パスは作業ディレクトリ基準。UTF-8・上限 100KB・前後の空白と改行は除く)。読み込めたときは `prompt` より優先し、読み込み失敗・サイズ超過・空ファイルのときはログを出して `prompt`(未設定なら内蔵プロンプト)にフォールバックする。Docker では `data/` の下に置いて `"data/prompt.txt"` のように指定する(または compose で別途マウントする)。ファイルを変えたら Bot を再起動する |
| `aichatLocalOnly` | 無効(`false`) | `true` のとき、`aichat` コマンドをこのサーバーのローカルユーザーのみに限定する(リモートからの呼び出しは断る) |
| `aichatRandomTalkEnabled` | 無効 | `true` で、藍からタイムラインの誰かに話しかける |
| `aichatRandomTalkProbability` | `0.02` | 話しかける確率(0〜1 の小数。1 に近いほど出やすい) |
| `aichatRandomTalkIntervalMinutes` | `720` | タイムラインを見て、話しかけるかを決める間隔(分) |
| `aichatGroundingWithGoogleSearchAlwaysEnabled` | 無効 | `true` で、メンションへの返答で、いつも Google 検索を使う |
| `notingGeminiEnabled` | 無効 | `true` で、独り言(`noting`)の一部に Gemini で生成した投稿を混ぜる(`geminiProApiKey` が必要) |
| `notingGeminiRate` | `0.3` | 独り言を Gemini で生成する確率(0〜1。範囲外は既定値) |
| `notingGeminiPrompt` | 内蔵の独り言プロンプト | Gemini 独り言用のプロンプト。書けば置き換わる |
| `notingGeminiPromptFile` | なし | Gemini 独り言用のプロンプトを読み込むファイルパス(相対パスは作業ディレクトリ基準。UTF-8・上限 100KB・前後の空白と改行は除く)。読み込めたときは `notingGeminiPrompt` より優先し、読み込み失敗・サイズ超過・空ファイルのときはログを出して `notingGeminiPrompt`(未設定なら内蔵プロンプト)にフォールバックする。Docker での置き場所と再起動の扱いは `promptFile` と同じ |

## マスターのあだ名(独自機能)

「マスターのあだ名」と頼まれたときの動作を決める。**既定はオフ**。動作の詳細は [nickname.md](nickname.md) の「マスターのあだ名」。
`master` が無いか、呼び名にも表示名にもしない設定(`masterNicknameUpdateName` が `false` で、表示名の変更も使わない)のときは、使わない。
使わないときは、「マスターのあだ名」も「〇〇さんのあだ名」と同じ扱い(マスターには何も送らない)。

| 項目 | 既定 | 内容 |
|---|---|---|
| `masterNicknameNames` | `[]` | 「〇〇のあだ名」の〇〇がこれならマスターとみなす名前(文字列の配列。複数可。敬称は付いても付かなくてもよい)。`@<master>`(このサーバーのユーザー)は、書かなくてもマスター。**先頭の名前は、マスターへの通知や頼んだ人への返事、`/nickname` のコマンドの返事で、マスターを呼ぶ言い方にも使う**(空なら「ご主人様」) |
| `masterNicknameNotify` | `off` | 呼び名を変えた・表示名を変えたことを、マスターに知らせる伝え方(呼び名にも表示名にもしない設定のときは、使われない)。`off`(呼び名にする設定のときは、`chat` と同じく、チャットで知らせる)、`mention`(メンション)、`chat`(チャット) |
| `masterNicknameMentionVisibility` | `public` | `mention` のとき、マスターへのメンションの公開範囲の上限。`public`、`home`、`specified`(頼んだ人とマスターだけのダイレクト)。頼まれた投稿がこれより広くても、ここまでに狭める。フォロワー限定で頼まれたときは、いつもダイレクト |
| `masterNicknameUpdateName` | `false` | `true` で、考えたあだ名を、マスターの呼び名にする |
| `masterNicknamePerUserDaily` | `1` | 同じ人が1日(日本時間の0時区切り)に頼める回数。`0` で制限しない |
| `masterNicknameIntervalMinutes` | `180` | マスターに伝える間隔(**分**)。誰からの依頼でもまとめて数える。`0` で制限しない |
| `masterRenameEnabled` | `false` | `true` で、マスターの Misskey の表示名を、頼まれたあだ名に変える機能を使えるようにする。実際に使うには、マスターがチャットで許可(`/nickname rename setup`)してオン(`/nickname rename on`)にする |
| `masterRenameMode` | `approval` | 表示名を変える方式。`approval`(マスターが承認してから)、`immediate`(すぐ) |
| `masterRenameApprovalMinutes` | `60` | 承認を待つ時間(分) |

`masterNickname…` と `masterRename…` の多くは、マスターがチャットの `/nickname` コマンドで変えられる。コマンドで変えた値は、`config.json` より優先する
(`/nickname reset` で、`config.json` の値に戻る)。詳しくは [nickname.md](nickname.md) の「マスターのあだ名」。

## 書き方の例(接続先などは仮の値)

```jsonc
{
	"host": "https://misskey.example.com",
	"i": "<アクセストークン>",
	"master": "<マスターのユーザー名>",
	"memoryDir": "data",
	"keywordEnabled": true,
	"masterNicknameNames": ["マスター"],
	"masterNicknameNotify": "mention",
	"masterNicknameUpdateName": true
}
```
