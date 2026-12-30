/**
 * 自サーバ向けの独自追加・上書きセリフ辞書(src/builtin/serifs.ts との差分のみ)。
 * AiRuntime の ExtensionPoints.serifsOverrides で builtinSerifs へマージされる。
 */
export const extSerifs = {
	core: {
		tooLong: '長すぎる気がします...(10文字以下にしてください)',

		mom: {
			normal: (name?: string | null) =>
				name ? [`はい、${name}のママですよ～`, `${name}よしよし～`] : ['はい、ママですよ～', 'よしよし～'],
			love: (name?: string | null) =>
				name
					? [`${name}、ふふふ、よーしよし、ぎゅ～`, `${name}のママですよ～`]
					: ['ふふふ、よーしよし、ぎゅ～', 'あなただけのママですよ～'],
			hate: 'こんな子知りません...',
		},

		hold: {
			normal: 'よちよち',
			love: 'ふふふ、よーしよーし',
			hate: 'なんでそんなことしないといけないんですか？',
		},

		baby: {
			normal: '私は赤ちゃんじゃないですよ？',
			love: 'ば、ばぶぅ...///',
			hate: '...触らないでください',
		},

		diet: {
			normal: ['お味噌汁、作りましょうか？', 'ご飯ヨソいましょうか？', 'なにか食べたいものでもあるんですか？'],
			love: (name?: string | null) =>
				name
					? ['はい！特製カレーとかいかがですか？', 'はい！特製オムライスとかいかがですか？', `${name}に私の作ったごはん...食べてほしいです！`]
					: ['はい！特製カレーとかいかがですか？', 'はい！特製オムライスとかいかがですか？', 'あなたに私の作ったごはん...食べてほしいです！'],
			hate: '...そのあたりの草でも食べておいてください',
		},

		sleep: {
			normal: '子守唄歌ってあげましょうか？',
			love: (name?: string | null) => (name ? `${name}、一緒に寝ませんか？...///` : '一緒に寝ませんか？...///'),
			hate: '...',
		},

		nade: 'なでなで～',

		adana: (item?: string | null, name?: string | null) =>
			item
				? name
					? `${name}、「${item}」とかいかがでしょうか？`
					: `「${item}」とかいかがでしょうか？`
				: 'すみません、いまはあだ名が思い浮かばないです...',

		adanaStop: (name?: string | null) =>
			name
				? `わかりました、あだ名はやめて、これからも${name}とお呼びしますね！`
				: 'わかりました、あだ名はやめておきますね！',

		adanaAsk: (item: string, name?: string | null) =>
			name ? `${name}、「${item}」とお呼びしてもいいですか？` : `「${item}」とお呼びしてもいいですか？`,

		adanaAgain: (item: string, name?: string | null) =>
			name ? `${name}、それなら「${item}」はどうでしょうか？` : `それなら「${item}」はどうでしょうか？`,

		adanaNo: (name?: string | null) =>
			name
				? `わかりました、これからも${name}とお呼びしますね！`
				: 'わかりました、またいいあだ名を考えておきますね！',

		adanaOther: (target: string, item: string) => `${target}のあだ名は、「${item}」とかいかがでしょうか？`,

		adanaOtherAgain: (target: string, item: string) => `それなら、${target}のあだ名に「${item}」はどうでしょうか？`,

		adanaOtherOk: (target: string) => `気に入ってもらえてよかったです！ ${target}にも教えてあげてくださいね！`,

		adanaOtherNo: (target: string) => `わかりました、${target}のあだ名は、またいいのを考えておきますね！`,

		adanaMasterRenamedMention: (master: string, from: string, item: string, label: string) =>
			`${master} ${from}に頼まれて、${label}の呼び名を「${item}」にしました！ 戻すときは「〇〇って呼んで」と言ってくださいね`,

		adanaMasterRenamedToMaster: (from: string, item: string, label: string) =>
			`${from}に頼まれて、${label}の呼び名を「${item}」にしました！ 戻すときは「〇〇って呼んで」と言ってくださいね`,

		adanaMasterRenamedToSender: (item: string, label: string) =>
			`${label}のあだ名は、「${item}」にしてみました！ ${label}にも伝えておきました！`,

		adanaMasterLimitDaily: (item: string, label: string) =>
			`${label}のあだ名は、「${item}」とかどうでしょう？ ...あっ、今日はもう、${label}に伝えたんでした！ また明日、お願いしますね`,

		adanaMasterLimitInterval: (item: string, nextAt: number, label: string) =>
			`${label}のあだ名は、「${item}」とかどうでしょう？ ...あっ、${label}には、さっき伝えたばかりでした！ $[unixtime ${nextAt}] からなら、また伝えられます`,

		adanaMasterFailed: (item: string, label: string) =>
			`${label}のあだ名は、「${item}」とかどうでしょう？ ...あれ、${label}にうまく伝えられませんでした...`,

		adanaMasterRenameAsk: (from: string, item: string, label: string, minutes: number) =>
			`${from}に頼まれて、${label}のあだ名を考えました！ 表示名を「${item}」に変えてもいいですか？ ${minutes}分以内に「はい」か「いいえ」で教えてくださいね`,

		adanaMasterRenameAskedToSender: (item: string, label: string) =>
			`${label}のあだ名は、「${item}」とかどうでしょう？ ${label}に、表示名をこれにしていいか聞いてみますね！`,

		adanaMasterRenameApproved: (item: string) => `表示名を「${item}」にしました！`,

		adanaMasterRenameDeclined: 'わかりました、表示名はそのままにしますね',

		adanaMasterRenameExpired: (minutes: number) =>
			`ごめんなさい、${minutes}分を過ぎたので、表示名の変更は取り消しました`,

		adanaMasterRenameFailed: '表示名を変えられませんでした...',

		adanaMasterRenamedNow: (item: string, label: string, callname: boolean, from?: string) =>
			`${label}のあだ名は「${item}」にしましょう！\n${callname ? '呼び名と表示名' : '表示名'}も変えました！${from ? `\n（依頼者：${from}）` : ''}`,

		adanaMasterRenameStopped: (problems: string) => `表示名の変更を止めました。${problems}`,

		adanaForAi: {
			normal: [
				'私のあだ名を、私が考えるんですか...？ ちょっと恥ずかしいので、遠慮しておきますね',
				'自分のあだ名を自分で考えるのは、ちょっと照れちゃいます...',
			],
			love: (name?: string | null) =>
				name
					? [
						`${name}、私のあだ名を私が...？ ふふ、それなら${name}が考えてくれたほうがうれしいです！`,
						`うーん、自分のあだ名は思いつかないです...${name}がつけてくれませんか？`,
					]
					: ['私のあだ名を私が...？ ふふ、それならあなたが考えてくれたほうがうれしいです！'],
			hate: '自分のあだ名くらい、自分で考えます。',
		},

		learnedKeywords: (keywords: readonly string[]) =>
			keywords.length > 0 ? `最近は「${keywords.join('」「')}」を覚えました！` : 'まだ何も覚えていないです…',

		otukare: (name?: string | null) => (name ? `${name}、お疲れ様です！！` : 'お疲れ様です！！'),

		hightouch: {
			normal: (name?: string | null) => (name ? `${name}！ハイターッチ！！` : 'ハイターッチ！！'),
			hate: '触りたくないです...',
		},

		otukaresama: {
			normal: (name?: string | null) =>
				name
					? [`${name}、ありがとうございます♪`, 'いえいえ、まだまだ頑張らないと...です！']
					: ['ありがとうございます♪', '照れちゃいます...'],
			love: (name?: string | null) =>
				name
					? [`ありがとうございます！${name}こそ、疲れてないですか？`]
					: ['ありがとうございます！ご主人様も疲れてないですか？'],
			hate1: '...ありがとうございます',
			hate2: 'あなたのような人のおかげで疲れるんですよ...',
		},

		thanks: {
			normal: (name?: string | null) =>
				name
					? [`${name}、こちらこそいつもありがとうございます♪`]
					: ['こちらこそいつもありがとうございます', '照れちゃいます...'],
			love: (name?: string | null) =>
				name
					? [`私も${name}のおかげでいつも元気でいられます！ありがとうございます！！`]
					: ['私もご主人様のおかげでいつも元気でいられます！ありがとうございます！！'],
			hate: 'なんで感謝されてるんですか...変態...',
		},

		sugoi: {
			normal: ['えへへ...照れちゃいます...'],
			love: (name?: string | null) =>
				name ? [`${name}のほうがすごいですよ！`] : ['ご主人様のほうがすごいですよ！'],
		},

		height: '154cmです！',
		weight: 'なんでそんなこと聞くんですか...？',

		sorry: {
			normal: 'なんで謝るんですか...？',
			hate: '...今さら何ですか？',
		},

		nuge: {
			normal: 'な、なんでですか...///',
			hate: '何言ってるんですか？嫌に決まってるじゃないですか...',
		},

		can: '私についてはここで知ることができます！\n[藍.moe](https://xn--931a.moe/)\n[できること](https://github.com/syuilo/ai/blob/master/torisetu.md)',
	},

	keyword: {
		learned: (word: string, reading?: string | null) =>
			reading ? `($[ruby $[position ${word}] ${reading}]..... 覚えました)` : `(${word}..... 覚えました)`,
	},

	know: {
		known: (word: string) => [
			`「${word}」ですね！知ってますよ♪`,
			`あっ、「${word}」！前に覚えましたよ～`,
			`「${word}」、知ってます！`,
		],
		unknown: (word: string) => [
			`うーん…「${word}」は知らないです…`,
			`「${word}」ですか？まだ知らない言葉ですね…`,
			`ごめんなさい、「${word}」は聞いたことがないです…`,
		],
		learned: (word: string) => [
			`「${word}」…知りませんでした！覚えておきますね♪`,
			`「${word}」って言うんですね！いま覚えましたよ♪`,
		],
		repeatKnown: (word: string) => [
			`「${word}」なら、さっきもお話ししましたよね？ ちゃんと知ってますよ♪`,
			`えっと…「${word}」なら、もう知ってますよ？`,
		],
		repeatUnknown: (word: string) => [
			`うーん…「${word}」は、やっぱりまだ知らないです…ごめんなさい`,
			`「${word}」はさっきも聞かれましたけど、まだ知らないんです…`,
		],
		annoyed: (word: string) => [
			`もう、「${word}」のことは何度も聞かないでください…`,
			`さっきから同じことばっかり…ちょっとしつこいですよ？`,
		],
	},

	reversi: {
		started: (name: string, strength: number) => {
			// 藍から見た強さで書く(選択画面の「かんたん」「むずかしい」は相手から見た難しさなので、あえて表記を変えている)
			const strengthLabels: Record<number, string> = {
				0: '接待',
				2: 'やさしい',
				3: 'ふつう',
				4: 'つよい',
				5: '藍の本気',
			};
			const difficulty = strengthLabels[strength] ?? 'えらー';
			return `対局を${name}と始めました！ (強さ:${difficulty}) #aiReversi`;
		},
		startedSettai: (name: string) => `(${name}の接待を始めました) #aiReversi`,
		iWon: (name: string) => `${name}に勝ちました♪ #aiReversi`,
		iWonButSettai: (name: string) => `(${name}に接待で勝っちゃいました...) #aiReversi`,
		iLose: (name: string) => `${name}に負けました... #aiReversi`,
		iLoseButSettai: (name: string) => `(${name}に接待で負けてあげました...♪) #aiReversi`,
		drawn: (name: string) => `${name}と引き分けました～ #aiReversi`,
		drawnSettai: (name: string) => `(${name}に接待で引き分けました...) #aiReversi`,
		youSurrendered: (name: string) => `${name}が投了しちゃいました #aiReversi`,
		settaiButYouSurrendered: (name: string) =>
			`(${name}を接待していたら投了されちゃいました... ごめんなさい) #aiReversi`,
	},

	kazutori: {
		remind1m: 'あと1分ですよ！',
		finishWithWinner: (user: string, name?: string | null) =>
			name ? `今回は${name}(${user})の勝ちです！またやりましょう♪` : `今回は${user}さんの勝ちです！またやりましょう♪`,
	},

	poll: {
		remind1m: 'あと1分ですよ！',
	},

	reminder: {
		set: (noticeDate: number) => `わかりました！$[unixtime ${noticeDate}]にお知らせしますね！`,
		past: 'もう過ぎてますよ...？',
		tooFar: '遠すぎます...',
		time: (name?: string | null) => (name ? `${name}、時間ですよ！ #remAInder` : '時間ですよ！ #remAInder'),
		timeWithThing: (thing: string, name?: string | null) =>
			name ? `${name}、「${thing}」の時間ですよ！ #remAInder` : `「${thing}」の時間ですよ！ #remAInder`,
		forget: 'えーっと...なに言おうとしたんでしたっけ...？',
		notify: (name?: string | null) => (name ? `${name}、これやりましたか？ #remAInder` : 'これやりましたか？ #remAInder'),
		week: (name?: string | null) =>
			name ? `${name}、もうやりましたよね？？ #remAInder` : 'もうやりましたよね？？ #remAInder',
		month: (name?: string | null) =>
			name ? `${name}、まだやってないんですか（●｀ε´●） #remAInder` : 'まだやってないんですか（●｀ε´●） #remAInder',
		notifyWithThing: (thing: string, name?: string | null) =>
			name ? `${name}、「${thing}」やりましたか？ #remAInder` : `「${thing}」やりましたか？ #remAInder`,
	},

	chart: {
		post: (serverName: string) => `${serverName}の1日あたりの合計投稿数の推移です！`,
		trendPost: (serverName: string) => `${serverName}でよく見かけた言葉をまとめてみました！`,
		trendLearnedNote: 'ランクインした言葉はしっかり覚えておきますね！',
		trend: (keywords: readonly string[]) => `今日よく見かけた言葉は「${keywords.join('」「')}」でした！`,
		trendTitle: {
			daily: (serverName: string) => `今日${serverName}でよく見かけた言葉`,
			weekly: (serverName: string) => `今週${serverName}でよく見かけた言葉`,
			monthly: (month: number, serverName: string) => `${month}月に${serverName}でよく見かけた言葉`,
		},
		weeklyTrendFallback: (keywords: readonly string[], serverName: string) =>
			`今週${serverName}でよく見かけた言葉は「${keywords.join('」「')}」でした！`,
		monthlyTrendFallback: (month: number, keywords: readonly string[], serverName: string) =>
			`${month}月に${serverName}でよく見かけた言葉は「${keywords.join('」「')}」でした！`,
	},

	checkCustomEmojis: {
		cwOncePage: (cw: string, page: number, total: number) => `${cw}(${page}/${total})`,
		bodyOnce: (text: string) => `${text} #AddCustomEmojis`,
		continued: 'たくさんあったので、続きは次の回にお知らせしますね！',
		errorPermission:
			'絵文字を確認しようとしたら、見せてもらえませんでした...\n藍のアカウントに絵文字を管理する権限があるか、トークンに「絵文字を見る」権限(read:admin:emoji)があるか、見直してもらえますか？',
		error:
			'絵文字を確認しようとしたら、エラーが出ちゃいました...\nしばらくしてから、もう一度試してみてください',
	},

	aichat: {
		localOnly: 'ごめんなさい、この機能はこのサーバーの方限定なんです...',
	},

	notingTips: {
		fortune: '今日の運勢が気になったら、私に「おみくじ」ってメンションしてみてください！ ラッキーアイテムも占います！',
		adana: 'あだ名がほしいときは「あだ名つけて」って話しかけてくださいね。私がいろいろ考えちゃいます！',
		callName: '「〇〇って呼んで」って教えてくれたら、その名前でお呼びしますね！',
		reminderSchedule: '忘れちゃいそうな用事があったら、「remind 明日9時 ゴミ出し」みたいに頼んでください。時間になったらお知らせしに行きます！',
		reminderDaily: 'なかなか手がつかない用事があったら「remind 〇〇」って頼んでください。終わるまで毎日確認しに行きます…！ 終わったら「やった」ってお返事してくださいね',
		timer: 'カップ麺の3分とか、ちょっとした時間を計りたいときは「3分タイマー」みたいにメンションしてください！',
		dice: '何かに迷ったら、サイコロに任せちゃいましょう！ 「1d6」みたいに話しかけてくれたら、私がダイスを振ります⚃',
		guessingGame: 'ちょっと暇だなぁってときは、「数当て」って話しかけてみてください。私が思い浮かべた数字を当ててみてください！',
		kazutori: '「数取り」ってメンションしてくれたら、数取りゲームを開始します！',
		maze: '迷路で遊びたくなったら、「迷路」ってメンションしてくださいね。その場で描いてお渡しします！',
		talkComfort: '疲れたときは「疲れた」、褒めてほしいときは「褒めて」って話しかけてくださいね。いっぱい労って、いっぱい褒めちゃいます♪',
		learnedKeywords: 'タイムラインを眺めながら、いろんな言葉をこっそり覚えています…！ 気になったら「何覚えた？」って聞いてみてくださいね',
		know: '「〇〇って知ってる？」って聞いてくれたら、私がその言葉を覚えているかお答えします！ 知らない言葉も、たまにその場で覚えちゃいます♪',
		chart: '「投稿 チャート」や「フォロワー チャート」って話しかけてくれたら、あなたの投稿数やフォロワー数をグラフにします！',
	},
} as const;

export type ExtSerifs = typeof extSerifs;
