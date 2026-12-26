import type { Canvas, SKRSContext2D } from '@napi-rs/canvas';
import type { RenderService } from '../../core/index.js';

export interface TrendEntry {
	readonly keyword: string;
	readonly count: number;
}

export interface RankedTrendEntry extends TrendEntry {
	readonly rank: number;
}

const WIDTH = 1024 + 256;
const HEIGHT = 512 + 256;
const MARGIN_X = 80;
const TITLE_Y = 78;
const DIVIDER_Y = 104;
const LIST_TOP = 132;
const LIST_BOTTOM = HEIGHT - 56;
const MAX_ROW_HEIGHT = 76;

const COLORS = {
	bg: '#434343',
	text: '#e0e4cc',
	subText: '#b5b8a4',
	divider: '#5a5a5a',
	barTrack: '#505050',
	bars: ['#ff4e50', '#c2f725', '#69d2e7', '#f38630', '#f9d423'] as const,
};

/** 同率順位を付けた一覧を返す(件数が同じなら同じ順位、次は飛ばす) */
export function rankItems(items: readonly TrendEntry[]): RankedTrendEntry[] {
	let prevRank = 1;
	return items.map((item, i) => {
		const rank = i > 0 && item.count === items[i - 1]!.count ? prevRank : i + 1;
		prevRank = rank;
		return { ...item, rank };
	});
}

/** ランキング画像の代替テキスト(Misskey ドライブの comment 用、500字以内に収める) */
export function formatRankingAlt(items: readonly TrendEntry[], title = '今日よく見かけた言葉'): string {
	if (items.length === 0) return title;
	const ranked = rankItems(items);
	const body = ranked.map((item) => `${item.rank}. ${item.keyword}(${item.count}件)`).join(' / ');
	const text = `${title}: ${body}`;
	if (text.length <= 500) return text;
	let out = '';
	for (const ch of text) {
		if (out.length + ch.length > 499) break;
		out += ch;
	}
	return out + '…';
}

function fillRoundedRect(
	ctx: SKRSContext2D,
	x: number,
	y: number,
	w: number,
	h: number,
	radius: number,
): void {
	if (w <= 0 || h <= 0) return;
	const r = Math.min(radius, w / 2, h / 2);
	ctx.beginPath();
	ctx.moveTo(x + r, y);
	ctx.arcTo(x + w, y, x + w, y + h, r);
	ctx.arcTo(x + w, y + h, x, y + h, r);
	ctx.arcTo(x, y + h, x, y, r);
	ctx.arcTo(x, y, x + w, y, r);
	ctx.closePath();
	ctx.fill();
}

function truncateText(ctx: SKRSContext2D, text: string, maxWidth: number): string {
	if (ctx.measureText(text).width <= maxWidth) return text;
	const ellipsis = '…';
	const chars = Array.from(text);
	let low = 0;
	let high = chars.length - 1;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (ctx.measureText(chars.slice(0, mid).join('') + ellipsis).width <= maxWidth) {
			low = mid;
		} else {
			high = mid - 1;
		}
	}
	return low > 0 ? chars.slice(0, low).join('') + ellipsis : ellipsis;
}

/**
 * 「よく見かけた言葉」の横棒グラフ画像を Skia(@napi-rs/canvas) で 1280x768 PNG バッファとして生成する。
 */
function renderRankingCanvas(
	render: RenderService,
	items: readonly TrendEntry[],
	title = '今日よく見かけた言葉',
): Canvas {
	const fontFamily = render.fontFamily;

	const canvas = render.createCanvas(WIDTH, HEIGHT);
	const ctx = canvas.getContext('2d');

	// 背景
	ctx.fillStyle = COLORS.bg;
	ctx.fillRect(0, 0, WIDTH, HEIGHT);

	// タイトル
	ctx.font = `36px ${fontFamily}`;
	ctx.fillStyle = COLORS.text;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'alphabetic';
	ctx.fillText(title, WIDTH / 2, TITLE_Y);

	// タイトル下の区切り線
	ctx.strokeStyle = COLORS.divider;
	ctx.lineWidth = 2;
	ctx.beginPath();
	ctx.moveTo(MARGIN_X, DIVIDER_Y);
	ctx.lineTo(WIDTH - MARGIN_X, DIVIDER_Y);
	ctx.stroke();

	if (items.length === 0) {
		return canvas;
	}

	const ranked = rankItems(items);
	const availableHeight = LIST_BOTTOM - LIST_TOP;
	const rowHeight = Math.min(MAX_ROW_HEIGHT, availableHeight / ranked.length);
	const totalRowsHeight = rowHeight * ranked.length;
	const startY = LIST_TOP + (availableHeight - totalRowsHeight) / 2;
	const barHeight = Math.min(30, Math.max(18, Math.floor(rowHeight * 0.48)));
	const fontSize = Math.min(26, Math.max(20, Math.floor(rowHeight * 0.44)));

	const rankRightX = MARGIN_X + 56;
	const labelX = rankRightX + 20;
	const labelMaxWidth = 310;
	const barX = labelX + labelMaxWidth + 24;
	const countRightX = WIDTH - MARGIN_X;
	const maxCount = Math.max(1, ...ranked.map((item) => item.count));

	ctx.font = `${fontSize}px ${fontFamily}`;
	ctx.textBaseline = 'middle';

	const countAreaWidth = Math.max(96, Math.ceil(ctx.measureText(`${maxCount}件`).width) + 20);
	const barMaxWidth = countRightX - countAreaWidth - barX;

	for (let i = 0; i < ranked.length; i++) {
		const item = ranked[i]!;
		const centerY = startY + rowHeight * i + rowHeight / 2;

		// 順位
		ctx.fillStyle = COLORS.subText;
		ctx.textAlign = 'right';
		ctx.fillText(`${item.rank}.`, rankRightX, centerY);

		// 語句
		ctx.fillStyle = COLORS.text;
		ctx.textAlign = 'left';
		ctx.fillText(truncateText(ctx, item.keyword, labelMaxWidth), labelX, centerY);

		// バーの背景トラック
		const barY = centerY - barHeight / 2;
		ctx.fillStyle = COLORS.barTrack;
		fillRoundedRect(ctx, barX, barY, barMaxWidth, barHeight, barHeight / 2);

		// 実バー(同率順位は同じ色にする)
		const barW = Math.max(barHeight, (item.count / maxCount) * barMaxWidth);
		ctx.fillStyle = COLORS.bars[(item.rank - 1) % COLORS.bars.length]!;
		fillRoundedRect(ctx, barX, barY, barW, barHeight, barHeight / 2);

		// 件数
		ctx.fillStyle = COLORS.text;
		ctx.textAlign = 'right';
		ctx.fillText(`${item.count}件`, countRightX, centerY);
	}

	return canvas;
}

/**
 * 「よく見かけた言葉」の横棒グラフ画像を Skia(@napi-rs/canvas) で 1280x768 PNG バッファとして生成する。
 */
export function renderRanking(
	render: RenderService,
	items: readonly TrendEntry[],
	title = '今日よく見かけた言葉',
): Buffer {
	return renderRankingCanvas(render, items, title).toBuffer('image/png');
}

/**
 * 「よく見かけた言葉」の横棒グラフ画像を非同期(libuv スレッドプール)で PNG エンコードする。
 */
export async function renderRankingAsync(
	render: RenderService,
	items: readonly TrendEntry[],
	title = '今日よく見かけた言葉',
): Promise<Buffer> {
	return await renderRankingCanvas(render, items, title).encode('png');
}
