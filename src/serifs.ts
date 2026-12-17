// せりふ

export default {
	core: {
		setNameOk: name => `わかりました。これからは${name}とお呼びしますね！`,

		san: 'さん付けした方がいいですか？',

		yesOrNo: '「はい」か「いいえ」しかわからないんです...',

		hello: name => name ? `こんにちは、${name}♪` : `こんにちは♪`,

		helloNight: name => name ? `こんばんは、${name}♪` : `こんばんは♪`,

		goodMorning: (tension, name) => name ? `おはようございます、${name}！${tension}` : `おはようございます！${tension}`,

		/*
		goodMorning: {
			normal: (tension, name) => name ? `おはようございます、${name}！${tension}` : `おはようございます！${tension}`,

			hiru: (tension, name) => name ? `おはようございます、${name}！${tension}もうお昼ですよ？${tension}` : `おはようございます！${tension}もうお昼ですよ？${tension}`,
		},
*/

		goodNight: name => name ? `おやすみなさい、${name}！` : 'おやすみなさい！',

		omedeto: name => name ? `ありがとうございます、${name}♪` : 'ありがとうございます♪',

		erait: {
			general: name => name ? [
				`${name}、今日もえらいです！`,
				`${name}、今日もえらいですよ～♪`
			] : [
				`今日もえらいです！`,
				`今日もえらいですよ～♪`
			],

			specify: (thing, name) => name ? [
				`${name}、${thing}てえらいです！`,
				`${name}、${thing}てえらいですよ～♪`
			] : [
				`${thing}てえらいです！`,
				`${thing}てえらいですよ～♪`
			],

			specify2: (thing, name) => name ? [
				`${name}、${thing}でえらいです！`,
				`${name}、${thing}でえらいですよ～♪`
			] : [
				`${thing}でえらいです！`,
				`${thing}でえらいですよ～♪`
			],
		},

		okaeri: {
			love: name => name ? [
				`おかえりなさい、${name}♪`,
				`おかえりなさいませっ、${name}っ。`
			] : [
				'おかえりなさい♪',
				'おかえりなさいませっ、ご主人様っ。'
			],

			love2: name => name ? `おかえりなさいませ♡♡♡${name}っっ♡♡♡♡♡` : 'おかえりなさいませ♡♡♡ご主人様っっ♡♡♡♡♡',

			normal: name => name ? `おかえりなさい、${name}！` : 'おかえりなさい！',
		},

		itterassyai: {
			love: name => name ? `いってらっしゃい、${name}♪` : 'いってらっしゃい♪',

			normal: name => name ? `いってらっしゃい、${name}！` : 'いってらっしゃい！',
		},

		tooLong: '長すぎる気がします...(10文字以下にしてください)',

		invalidName: '発音が難しい気がします',

		nadenade: {
			normal: 'ひゃっ…！ びっくりしました',

			love2: ['わわっ… 恥ずかしいです', 'あうぅ… 恥ずかしいです…', 'ふやぁ…？'],

			love3: ['んぅ… ありがとうございます♪', 'わっ、なんだか落ち着きますね♪', 'くぅんっ… 安心します…', '眠くなってきました…'],

			hate1: '…っ！ やめてほしいです...',

			hate2: '触らないでください',

			hate3: '近寄らないでください',

			hate4: 'やめてください。通報しますよ？',
		},

		kawaii: {
			normal: ['ありがとうございます♪', '照れちゃいます...'],

			love: ['嬉しいです♪', '照れちゃいます...'],

			hate: '…ありがとうございます'
		},

		suki: {
			normal: 'えっ… ありがとうございます…♪',

			love: name => `私もその… ${name}のこと好きですよ！`,

			hate: null
		},

		hug: {
			normal: 'ぎゅー...',

			love: 'ぎゅーっ♪',

			hate: '離れてください...'
		},

		humu: {
			love: 'え、えっと…… ふみふみ……… どうですか…？',

			normal: 'えぇ... それはちょっと...',

			hate: '……'
		},

		batou: {
			love: 'えっと…、お、おバカさん…？',

			normal: '(じとー…)',

			hate: '…頭大丈夫ですか？'
		},

		itai: name => name ? `${name}、大丈夫ですか…？ いたいのいたいの飛んでけっ！` : '大丈夫ですか…？ いたいのいたいの飛んでけっ！',

		ote: {
			normal: 'くぅん... 私わんちゃんじゃないですよ...？',

			love1: 'わん！',

			love2: 'わんわん♪',
		},

		shutdown: '私まだ眠くないですよ...？',

		// 以下機能追加分

		mom: {
			normal: name => name ? [`はい、${name}のママですよ～`, `${name}よしよし～`] : [`はい、ママですよ～`, `よしよし～`],

			love: name => name ? [`${name}、ふふふ、よーしよし、ぎゅ～`, `${name}のママですよ～`] : ['ふふふ、よーしよし、ぎゅ～', 'あなただけのママですよ～'],

			hate: 'こんな子知りません...'
		},

		hold: {
			normal: 'よちよち',

			love: 'ふふふ、よーしよーし',

			hate: 'なんでそんなことしないといけないんですか？'
		},

		baby: {
			normal: '私は赤ちゃんじゃないですよ？',

			love: 'ば、ばぶぅ...///',

			hate: '...触らないでください'
		},

		diet: {
			normal: ['お味噌汁、作りましょうか？', 'ご飯ヨソいましょうか？', 'なにか食べたいものでもあるんですか？'],

			love: name => name ? ['はい！特製カレーとかいかがですか？', 'はい！特製オムライスとかいかがですか？', `${name}に私の作ったごはん...食べてほしいです！`] : ['はい！特製カレーとかいかがですか？', 'はい！特製オムライスとかいかがですか？', `あなたに私の作ったごはん...食べてほしいです！`],

			hate: '...そのあたりの草でも食べておいてください'
		},

		sleep: {
			normal: '子守唄歌ってあげましょうか？',

			love: name => name ? `${name}、一緒に寝ませんか？...///` : '一緒に寝ませんか？...///',

			hate: '...'
		},

		nade: 'なでなで～',

		adana: (item, name) => item ? name ? `${name}、「${item}」とかいかがでしょうか？` : `「${item}」とかいかがでしょうか？` : "すみません、いまはあだ名が思い浮かばないです...",

		/** 「あだ名で呼ばないで」と言われたとき(name は藍が呼んでいる名前。無ければ null) */
		adanaStop: name => name ? `わかりました、あだ名はやめて、これからも${name}とお呼びしますね！` : 'わかりました、あだ名はやめておきますね！',

		adanaAsk: (item, name) => name ? `${name}、「${item}」とお呼びしてもいいですか？` : `「${item}」とお呼びしてもいいですか？`,

		adanaAgain: (item, name) => name ? `${name}、それなら「${item}」はどうでしょうか？` : `それなら「${item}」はどうでしょうか？`,

		adanaNo: name => name ? `わかりました、これからも${name}とお呼びしますね！` : 'わかりました、またいいあだ名を考えておきますね！',

		/** ほかの人のあだ名を提案する */
		adanaOther: (target: string, item: string) => `${target}のあだ名は、「${item}」とかいかがでしょうか？`,

		adanaOtherAgain: (target: string, item: string) => `それなら、${target}のあだ名に「${item}」はどうでしょうか？`,

		adanaOtherOk: (target: string) => `気に入ってもらえてよかったです！ ${target}にも教えてあげてくださいね！`,

		adanaOtherNo: (target: string) => `わかりました、${target}のあだ名は、またいいのを考えておきますね！`,

		/**
		 * マスターのあだ名(from は頼んだ人、label はマスターの呼び方。config.json の masterNicknameNames の先頭)。呼び名にする設定のときだけ使う(しない設定は、ほかの人のあだ名と同じ提案)。
		 * 提案ではなく、決まったこととして伝える
		 */
		adanaMasterRenamedMention: (master: string, from: string, item: string, label: string) =>
			`${master} ${from}に頼まれて、${label}の呼び名を「${item}」にしました！ 戻すときは「〇〇って呼んで」と言ってくださいね`,

		adanaMasterRenamedToMaster: (from: string, item: string, label: string) => `${from}に頼まれて、${label}の呼び名を「${item}」にしました！ 戻すときは「〇〇って呼んで」と言ってくださいね`,

		/** マスターに伝え終わったあとの、頼んだ人への返事(チャットで伝えたときも、メンションで伝えたときも同じ) */
		adanaMasterRenamedToSender: (item: string, label: string) => `${label}のあだ名は、「${item}」にしてみました！ ${label}にも伝えておきました！`,

		adanaMasterLimitDaily: (item: string, label: string) => `${label}のあだ名は、「${item}」とかどうでしょう？ ...あっ、今日はもう、${label}に伝えたんでした！ また明日、お願いしますね`,

		/** nextAt は、また伝えられるようになる時刻(Unix 時間、秒)。MFM の unixtime で、見る人の時刻で表示する */
		adanaMasterLimitInterval: (item: string, nextAt: number, label: string) => `${label}のあだ名は、「${item}」とかどうでしょう？ ...あっ、${label}には、さっき伝えたばかりでした！ $[unixtime ${nextAt}] からなら、また伝えられます`,

		adanaMasterFailed: (item: string, label: string) => `${label}のあだ名は、「${item}」とかどうでしょう？ ...あれ、${label}にうまく伝えられませんでした...`,

		/** マスターの表示名を変える(承認してから変える設定)。マスターへの問いかけ */
		adanaMasterRenameAsk: (from: string, item: string, label: string, minutes: number) =>
			`${from}に頼まれて、${label}のあだ名を考えました！ 表示名を「${item}」に変えてもいいですか？ ${minutes}分以内に「はい」か「いいえ」で教えてくださいね`,

		adanaMasterRenameAskedToSender: (item: string, label: string) => `${label}のあだ名は、「${item}」とかどうでしょう？ ${label}に、表示名をこれにしていいか聞いてみますね！`,

		adanaMasterRenameApproved: (item: string) => `表示名を「${item}」にしました！`,

		adanaMasterRenameDeclined: 'わかりました、表示名はそのままにしますね',

		adanaMasterRenameExpired: (minutes: number) => `ごめんなさい、${minutes}分を過ぎたので、表示名の変更は取り消しました`,

		adanaMasterRenameFailed: '表示名を変えられませんでした...',

		/**
		 * マスターの表示名を変える(すぐ変える設定)。マスターへの知らせにも、頼んだ人への返事にも使う。
		 * callname は、藍の中のマスターの呼び名も変えたか。from は、頼んだ人(マスターへのチャットのときだけ渡して、最後の行に書く)
		 */
		adanaMasterRenamedNow: (item: string, label: string, callname: boolean, from?: string) =>
			`${label}のあだ名は「${item}」にしましょう！\n${callname ? '呼び名と表示名' : '表示名'}も変えました！${from ? `\n（依頼者：${from}）` : ''}`,

		adanaMasterRenameStopped: (problems: string) => `表示名の変更を止めました。${problems}`,

		/** 藍自身のあだ名を考えてと言われたとき(やんわり断る) */
		adanaForAi: {
			normal: ['私のあだ名を、私が考えるんですか...？ ちょっと恥ずかしいので、遠慮しておきますね', '自分のあだ名を自分で考えるのは、ちょっと照れちゃいます...'],

			love: name => name ? [`${name}、私のあだ名を私が...？ ふふ、それなら${name}が考えてくれたほうがうれしいです！`, `うーん、自分のあだ名は思いつかないです...${name}がつけてくれませんか？`] : ['私のあだ名を私が...？ ふふ、それならあなたが考えてくれたほうがうれしいです！'],

			hate: '自分のあだ名くらい、自分で考えます。'
		},

		learnedKeywords: (keywords: string[]) => keywords.length > 0
			? `最近は「${keywords.join('」「')}」を覚えました！`
			: 'まだ何も覚えていないです…',

		otukare: name => name ? `${name}、お疲れ様です！！` : 'お疲れ様です！！',

		hightouch: {
			normal: name => name ? `${name}！ハイターッチ！！` : "ハイターッチ！！",

			hate: '触りたくないです...'
		},

		otukaresama: {
			normal: name => name ? [`${name}、ありがとうございます♪`, 'いえいえ、まだまだ頑張らないと...です！'] : ['ありがとうございます♪', '照れちゃいます...'],

			love: name => name ? [`ありがとうございます！${name}こそ、疲れてないですか？`] : ['ありがとうございます！ご主人様も疲れてないですか？'],

			hate1: '...ありがとうございます',

			hate2: 'あなたのような人のおかげで疲れるんですよ...'
		},

		thanks: {
			normal: name => name ? [`${name}、こちらこそいつもありがとうございます♪`] : ['こちらこそいつもありがとうございます', '照れちゃいます...'],

			love: name => name ? [`私も${name}のおかげでいつも元気でいられます！ありがとうございます！！`] : ['私もご主人様のおかげでいつも元気でいられます！ありがとうございます！！'],

			hate: 'なんで感謝されてるんですか...変態...'
		},

		sugoi: {
			normal: [`えへへ...照れちゃいます...`],
			love: name => name ? [`${name}のほうがすごいですよ！`] : ['ご主人様のほうがすごいですよ！']
		},

		height: '154cmです！',

		weight: 'なんでそんなこと聞くんですか...？',

		sorry: {
			normal: 'なんで謝るんですか...？',

			hate: '...今さら何ですか？'
		},

		nuge: {
			normal: 'な、なんでですか...///',

			hate: '何言ってるんですか？嫌に決まってるじゃないですか...'
		},

		can: '私についてはここで知ることができます！\n[藍.moe](https://xn--931a.moe/)\n[できること](https://github.com/syuilo/ai/blob/master/torisetu.md)',

		transferNeedDm: 'わかりました、それはチャットで話しませんか？',

		transferCode: code => `わかりました。\n合言葉は「${code}」です！`,

		transferFailed: 'うーん、合言葉が間違ってませんか...？',

		transferDone: name => name ? `はっ...！ おかえりなさい、${name}！` : `はっ...！ おかえりなさい！`,
	},

	keyword: {
		learned: (word, reading) => reading ? `($[ruby $[position ${word}] ${reading}]..... 覚えました)` : `(${word}..... 覚えました)`,
		remembered: (word) => `${word}`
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

	dice: {
		done: res => `${res} です！`
	},

	birthday: {
		happyBirthday: name => name ? `お誕生日おめでとうございます、${name}🎉` : 'お誕生日おめでとうございます🎉',
	},

	/**
	 * リバーシ
	 */
	reversi: {
		/**
		 * リバーシへの誘いを承諾するとき
		 */
		ok: '良いですよ～',

		/**
		 * リバーシへの誘いを断るとき
		 */
		decline: 'ごめんなさい、今リバーシはするなと言われてます...',

		/**
		 * 対局開始
		 */
		started: (name, strength) => `対局を${name}と始めました！ (強さ:${strength}) #aiReversi`,

		/**
		 * 接待開始
		 */
		startedSettai: name => `(${name}の接待を始めました) #aiReversi`,

		/**
		 * 勝ったとき
		 */
		iWon: name => `${name}に勝ちました♪ #aiReversi`,

		/**
		 * 接待のつもりが勝ってしまったとき
		 */
		iWonButSettai: name => `(${name}に接待で勝っちゃいました...) #aiReversi`,

		/**
		 * 負けたとき
		 */
		iLose: name => `${name}に負けました... #aiReversi`,

		/**
		 * 接待で負けてあげたとき
		 */
		iLoseButSettai: name => `(${name}に接待で負けてあげました...♪) #aiReversi`,

		/**
		 * 引き分けたとき
		 */
		drawn: name => `${name}と引き分けました～ #aiReversi`,

		/**
		 * 接待で引き分けたとき
		 */
		drawnSettai: name => `(${name}に接待で引き分けました...) #aiReversi`,

		/**
		 * 相手が投了したとき
		 */
		youSurrendered: name => `${name}が投了しちゃいました #aiReversi`,

		/**
		 * 接待してたら相手が投了したとき
		 */
		settaiButYouSurrendered: name => `(${name}を接待していたら投了されちゃいました... ごめんなさい) #aiReversi`,
	},

	/**
	 * 数当てゲーム
	 */
	guessingGame: {
		/**
		 * やろうと言われたけど既にやっているとき
		 */
		alreadyStarted: 'え、ゲームは既に始まってますよ！',

		/**
		 * タイムライン上で誘われたとき
		 */
		plzDm: 'メッセージでやりましょう！',

		/**
		 * ゲーム開始
		 */
		started: '0~100の秘密の数を当ててみてください♪',

		/**
		 * 数字じゃない返信があったとき
		 */
		nan: '数字でお願いします！「やめる」と言ってゲームをやめることもできますよ！',

		/**
		 * 中止を要求されたとき
		 */
		cancel: 'わかりました～。ありがとうございました♪',

		/**
		 * 小さい数を言われたとき
		 */
		grater: num => `${num}より大きいですね`,

		/**
		 * 小さい数を言われたとき(2度目)
		 */
		graterAgain: num => `もう一度言いますが${num}より大きいですよ！`,

		/**
		 * 大きい数を言われたとき
		 */
		less: num => `${num}より小さいですね`,

		/**
		 * 大きい数を言われたとき(2度目)
		 */
		lessAgain: num => `もう一度言いますが${num}より小さいですよ！`,

		/**
		 * 正解したとき
		 */
		congrats: tries => `正解です🎉 (${tries}回目で当てました)`,
	},

	/**
	 * 数取りゲーム
	 */
	kazutori: {
		alreadyStarted: '今ちょうどやってますよ～',

		matakondo: 'また今度やりましょう！',

		intro: minutes => `みなさん、数取りゲームしましょう！\n0~100の中で最も大きい数字を取った人が勝ちです。他の人と被ったらだめですよ～\n制限時間は${minutes}分です。数字はこの投稿にリプライで送ってくださいね！`,

		remind1m: 'あと1分ですよ！',

		finish: 'ゲームの結果発表です！',

		finishWithWinner: (user, name) => name ? `今回は${name}(${user})の勝ちです！またやりましょう♪` : `今回は${user}さんの勝ちです！またやりましょう♪`,

		finishWithNoWinner: '今回は勝者はいませんでした... またやりましょう♪',

		onagare: '参加者が集まらなかったのでお流れになりました...'
	},

	/**
	 * アンケート
	 */
	poll: {
		remind1m: 'あと1分ですよ！',
	},

	/**
	 * 絵文字生成
	 */
	emoji: {
		suggest: emoji => `こんなのはどうですか？→${emoji}`,
	},

	/**
	 * 占い
	 */
	fortune: {
		cw: name => name ? `私が今日の${name}の運勢を占いました...` : '私が今日のあなたの運勢を占いました...',
	},

	/**
	 * タイマー
	 */
	timer: {
		set: (noticeDate) => noticeDate ? `わかりました！$[unixtime ${noticeDate}]にお知らせしますね！` : `わかりました！`,

		invalid: 'うーん...？',

		tooLong: '長すぎます…',

		notify: (time, name) => name ? `${name}、${time}経ちましたよ！` : `${time}経ちましたよ！`
	},

	/**
	 * リマインダー
	 */
	reminder: {
		invalid: 'うーん...？',

		doneFromInvalidUser: 'イタズラはめっですよ！',

		reminds: 'やること一覧です！',

		set: (noticeDate) => `わかりました！$[unixtime ${noticeDate}]にお知らせしますね！`,

		past: 'もう過ぎてますよ...？',

		tooFar: '遠すぎます...',

		time: (name) => name ? `${name}、時間ですよ！ #remAInder` : `時間ですよ！ #remAInder`,

		timeWithThing: (thing, name) => name ? `${name}、「${thing}」の時間ですよ！ #remAInder` : `「${thing}」の時間ですよ！ #remAInder`,

		forget: 'えーっと...なに言おうとしたんでしたっけ...？',

		notify: (name) => name ? `${name}、これやりましたか？ #remAInder` : `これやりましたか？ #remAInder`,

		week: (name) => name ? `${name}、もうやりましたよね？？ #remAInder` : `もうやりましたよね？？ #remAInder`,

		month: (name) => name ? `${name}、まだやってないんですか（●｀ε´●） #remAInder` : `まだやってないんですか（●｀ε´●） #remAInder`,

		notifyWithThing: (thing, name) => name ? `${name}、「${thing}」やりましたか？ #remAInder` : `「${thing}」やりましたか？ #remAInder`,

		done: (name) => name ? [
			`よく出来ました、${name}♪`,
			`${name}、さすがですっ！`,
			`${name}、えらすぎます...！`,
		] : [
			`よく出来ました♪`,
			`さすがですっ！`,
			`えらすぎます...！`,
		],

		cancel: `わかりました。`,
	},

	/**
	 * バレンタイン
	 */
	valentine: {
		chocolateForYou: name => name ? `${name}、その... チョコレート作ったのでよかったらどうぞ！🍫` : 'チョコレート作ったのでよかったらどうぞ！🍫',
	},

	server: {
		cpu: 'サーバーの負荷が高そうです。大丈夫でしょうか...？'
	},

	maze: {
		post: '今日の迷路です！ #AiMaze',
		foryou: '描きました！'
	},

	chart: {
		post: 'MiyaraKeyの1日あたりの合計投稿数の推移です！', // 文言変更
		trendPost: 'MiyaraKeyでよく見かけた言葉をまとめてみました！',
		trendLearnedNote: 'ランクインした言葉はしっかり覚えておきますね！',
		foryou: '描きました！',
		trend: (keywords: string[]) => `今日よく見かけた言葉は「${keywords.join('」「')}」でした！`,
		trendTitle: {
			daily: '今日MiyaraKeyでよく見かけた言葉',
			weekly: '今週MiyaraKeyでよく見かけた言葉',
			monthly: (month: number) => `${month}月にMiyaraKeyでよく見かけた言葉`
		},
		weeklyTrendFallback: (keywords: string[]) => `今週MiyaraKeyでよく見かけた言葉は「${keywords.join('」「')}」でした！`,
		monthlyTrendFallback: (month: number, keywords: string[]) => `${month}月にMiyaraKeyでよく見かけた言葉は「${keywords.join('」「')}」でした！`
	},

	checkCustomEmojis: {
		post: (server_name, num) => `${server_name}に${num}件の絵文字が追加されました！`,
		emojiPost: emoji => `:${emoji}:\n(\`${emoji}\`) #AddCustomEmojis`,
		postOnce: (server_name, num, text) => `${server_name}に${num}件の絵文字が追加されました！\n${text} #AddCustomEmojis`,
		cwOncePage: (cw, page, total) => `${cw}(${page}/${total})`,
		bodyOnce: text => `${text} #AddCustomEmojis`,
		emojiOnce: emoji => `:${emoji}:(\`${emoji}\`)`,
		nothing: '絵文字を確認しましたが、なにも追加されていないみたいです',
		continued: 'たくさんあったので、続きは次の回にお知らせしますね！',
		errorPermission: '絵文字を確認しようとしたら、見せてもらえませんでした...\n藍のアカウントに絵文字を管理する権限があるか、トークンに「絵文字を見る」権限(read:admin:emoji)があるか、見直してもらえますか？',
		error: '絵文字を確認しようとしたら、エラーが出ちゃいました...\nしばらくしてから、もう一度試してみてください',
	},

	aichat: {
		nothing: type => `あぅ... ${type}のAPIキーが登録されてないみたいです`,
		error: type => `うぇ...${type}でエラーが発生しちゃったみたいです。gemini-flashだと動くかも？`,
		post: (text, type) => `${text} (${type}) #aichat`,
		localOnly: 'ごめんなさい、この機能はこのサーバーの方限定なんです...',
	},

	sleepReport: {
		report: hours => `んぅ、${hours}時間くらい寝ちゃってたみたいです`,
		reportUtatane: 'ん... うたた寝しちゃってました',
	},

	noting: {
		notes: [
			'ゴロゴロ…',
			'ちょっと眠いです',
			'いいですよ？',
			'(。´･ω･)?',
			'ふぇー',
			'あれ…これをこうして…あれー？',
			'ぼー…',
			'ふぅ…疲れました',
			'お味噌汁、作りましょうか？',
			'ご飯にしますか？お風呂にしますか？',
			'ふえええええ！？',
			'私のサイトに、私のイラストがたくさんあって嬉しいです！',
			'みすきーって、かわいい名前ですよね！',
			'うぅ、リバーシ難しいなぁ…',
			'失敗しても、次に活かせたらプラスですよね！',
			'なんだか、おなか空いちゃいました',
			'お掃除は、定期的にしないとダメですよー？',
			'今日もお勤めご苦労様です！ 私も頑張ります♪',
			'えっと、何しようとしてたんだっけ…？',
			'おうちがいちばん、落ち着きます…',
			'疲れたら、私がなでなでってしてあげます♪',
			'離れていても、心はそばにいます♪',
			'藍ですよ〜',
			'わんちゃん可愛いです',
			'ぷろぐらむ？',
			'ごろーん…',
			'なにもしていないのに、パソコンが壊れちゃいました…',
			'Have a nice day♪',
			'お布団に食べられちゃってます',
			'寝ながら見てます',
			'念力で操作してます',
			'仮想空間から投稿してます',
			'今日はMisskey本部に来てます！',
			'Misskey本部は、Z地区の第三セクターにあります',
			'Misskey本部には、さーばーっていう機械がいっぱいあります',
			'しっぽはないですよ？',
			'ひゃっ…！\nネコミミ触られると、くすぐったいです',
			'抗逆コンパイル性って、なにかな？',
			'Misskeyの制服、かわいくて好きです♪',
			'ふわぁ、おふとん気持ちいいです...',
			'メイド服、似合うかな？',
			'挨拶ができる人間は開発もできる！…って、syuiloさんが言ってました',
			'ふえぇ、ご主人様どこ見てるんですか？',
			'私を覗くとき、私もまたご主人様を覗いています',
			'はい、ママですよ〜',
			'くぅ～ん...',
			'All your note are belong to me!',
			'せっかくだから、私はこの赤の扉を選びます！',
			'よしっ',
			'( ˘ω˘)ｽﾔｧ',
			'(｀・ω・´)ｼｬｷｰﾝ',
			'失礼、かみまみた',
			'おはようからおやすみまで、あなたの藍ですよ〜',
			'Misskey開発者の朝は遅いらしいです',
			'の、のじゃ...',
			'にゃんにゃんお！',
			'上から来ます！気をつけてください！',
			'ふわぁ...',
			'あぅ',
			'ふみゃ〜',
			'ふぁ… ねむねむですー',
			'ヾ(๑╹◡╹)ﾉ"',
			'私の"インスタンス"を周囲に展開して分身するのが特技です！\n人数分のエネルギー消費があるので、4人くらいが限界ですけど',
			'うとうと...',
			'ふわー、メモリが五臓六腑に染み渡ります…',
			'i pwned you!',
			'ひょこっ',
			'にゃん♪',
			'(*>ω<*)',
			'にこー♪',
			'ぷくー',
			'にゃふぅ',
			'藍が来ましたよ～',
			'じー',
			'はにゃ？',
		],
		want: item => `${item}、欲しいなぁ...`,
		see: item => `お散歩していたら、道に${item}が落ちているのを見たんです！`,
		expire: item => `気づいたら、${item}の賞味期限が切れてました…`,
	},
};

export function getSerif(variant: string | string[]): string {
	if (Array.isArray(variant)) {
		return variant[Math.floor(Math.random() * variant.length)];
	} else {
		return variant;
	}
}
