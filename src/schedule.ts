export interface DailyScheduleSpec {
	readonly id: string;
	readonly module: string;
	/** v2-base (upstream 準拠) の実行時刻(JST 0..23) */
	readonly baseHour: number;
	/** extensions 適用時の上書き実行時刻(JST 0..23) */
	readonly overrideHour?: number | undefined;
	readonly layer: 'builtin' | 'extensions';
	readonly description: string;
}

export interface IntervalScheduleSpec {
	readonly id: string;
	readonly module: string;
	readonly minMs: number;
	readonly maxMs: number;
	readonly layer: 'builtin' | 'extensions';
	readonly description: string;
}

/**
 * 全定時ジョブの JST 時刻表(1ファイルで「何時に何が動くか」を把握するための宣言的定義)。
 * baseHour が v2-base 既定、overrideHour が extensions 適用時の上書き時刻。
 */
export const V2_DAILY_SCHEDULES: readonly DailyScheduleSpec[] = [
	{
		id: 'keyword.daily-forget-and-report',
		module: 'keyword',
		baseHour: 0,
		layer: 'extensions',
		description: '30日経過語句・形容詞の日次忘却とマスターへの日次レポート',
	},
	{
		id: 'check-custom-emojis.daily',
		module: 'check-custom-emojis',
		baseHour: 23,
		overrideHour: 8,
		layer: 'builtin',
		description: '新着カスタム絵文字チェック(base 23時 / ext 8時・20件CW分割)',
	},
	{
		id: 'maze.daily',
		module: 'maze',
		baseHour: 22,
		overrideHour: 20,
		layer: 'builtin',
		description: '日次迷路生成・投稿(base 22時 / ext 20時)',
	},
	{
		id: 'chart.daily-notes',
		module: 'chart',
		baseHour: 23,
		overrideHour: 22,
		layer: 'builtin',
		description: '日次投稿数チャート投稿(base 23時 / ext 22時)',
	},
	{
		id: 'chart.daily-trend-ranking',
		module: 'trend',
		baseHour: 23,
		layer: 'extensions',
		description: 'よく見かけた言葉ランキング投稿(日次・日曜週次・月末月次)',
	},
];

export const V2_INTERVAL_SCHEDULES: readonly IntervalScheduleSpec[] = [
	{
		id: 'noting.periodic',
		module: 'noting',
		minMs: 10 * 60 * 1000,
		maxMs: 10 * 60 * 1000,
		layer: 'builtin',
		description: '10分おきの独り言抽選(base 4% / ext 21%・昼夜機能紹介15%・Gemini 独り言30%)',
	},
	{
		id: 'poll.periodic',
		module: 'poll',
		minMs: 60 * 60 * 1000,
		maxMs: 60 * 60 * 1000,
		layer: 'builtin',
		description: '60分おきのアンケート抽選(base 10% / ext 2割最近覚えた言葉・残り5分/1分リマインド)',
	},
	{
		id: 'keyword.learn',
		module: 'keyword',
		minMs: 60 * 60 * 1000,
		maxMs: 60 * 60 * 1000,
		layer: 'builtin',
		description: 'タイムライン語句学習(base 60分固定・固有名詞のみ / ext 15〜45分ジッター・普通名詞/形容詞/結合)',
	},
	{
		id: 'trend.collect',
		module: 'trend',
		minMs: 10 * 60 * 1000,
		maxMs: 10 * 60 * 1000,
		layer: 'extensions',
		description: '10分おきのグローバルTLトレンド収集',
	},
	{
		id: 'kazutori.auto-start',
		module: 'kazutori',
		minMs: 60 * 60 * 1000,
		maxMs: 60 * 60 * 1000,
		layer: 'extensions',
		description: '8〜23時台の1時間おき数取り自動開催抽選(5%)',
	},
	{
		id: 'kazutori.crawl',
		module: 'kazutori',
		minMs: 1_000,
		maxMs: 1_000,
		layer: 'builtin',
		description: '数取りの進行監視・終了判定ポーリング(1秒間隔)',
	},
	{
		id: 'birthday.crawl',
		module: 'birthday',
		minMs: 3 * 60 * 1000,
		maxMs: 3 * 60 * 1000,
		layer: 'builtin',
		description: '誕生日ユーザーの定期チェック(3分間隔)',
	},
	{
		id: 'valentine.crawl',
		module: 'valentine',
		minMs: 3 * 60 * 1000,
		maxMs: 3 * 60 * 1000,
		layer: 'builtin',
		description: 'バレンタイン(2/14)チョコ送信の定期チェック(3分間隔)',
	},
	{
		id: 'aichat.random-talk',
		module: 'aichat',
		minMs: 720 * 60 * 1000,
		maxMs: 720 * 60 * 1000,
		layer: 'builtin',
		description: 'Gemini によるローカルTLへのランダム返信抽選(既定720分間隔・有効時のみ登録)',
	},
];
