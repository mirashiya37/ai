export interface DailyScheduleSpec {
	readonly id: string;
	readonly module: string;
	readonly hour: number;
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
 * Milestone 2〜3 で各モジュール登録時にこの定義を参照する。
 */
export const V2_DAILY_SCHEDULES: readonly DailyScheduleSpec[] = [
	{
		id: 'keyword.daily-forget-and-report',
		module: 'keyword',
		hour: 0,
		layer: 'extensions',
		description: '30日経過語句・形容詞の日次忘却とマスターへの日次レポート',
	},
	{
		id: 'check-custom-emojis.daily',
		module: 'check-custom-emojis',
		hour: 8,
		layer: 'builtin',
		description: '新着カスタム絵文字チェック(拡張で8時・20件CW分割)',
	},
	{
		id: 'maze.daily',
		module: 'maze',
		hour: 20,
		layer: 'builtin',
		description: '日次迷路生成・投稿(拡張で20時へ変更)',
	},
	{
		id: 'chart.daily-notes',
		module: 'chart',
		hour: 22,
		layer: 'builtin',
		description: '日次投稿数チャート投稿(拡張で22時へ変更)',
	},
	{
		id: 'chart.daily-trend-ranking',
		module: 'chart',
		hour: 23,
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
		description: '10分おきの独り言抽選',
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
		id: 'keyword.learn',
		module: 'keyword',
		minMs: 15 * 60 * 1000,
		maxMs: 45 * 60 * 1000,
		layer: 'extensions',
		description: '15〜45分ジッターでのタイムライン語句学習',
	},
	{
		id: 'kazutori.auto-start',
		module: 'kazutori',
		minMs: 60 * 60 * 1000,
		maxMs: 60 * 60 * 1000,
		layer: 'extensions',
		description: '8〜23時台の1時間おき数取り自動開催抽選',
	},
];
