import gen from 'random-seed';
import type { Canvas, SKRSContext2D } from '@napi-rs/canvas';
import type { RenderService } from '../../../core/index.js';
import type { CellType } from './maze.js';
import { themes, type MazeTheme } from './themes.js';

const DEFAULT_IMAGE_SIZE = 4096;
const DEFAULT_MARGIN = 96 * 4;

export interface RenderMazeOptions {
	readonly imageSize?: number | undefined;
	readonly margin?: number | undefined;
}

export interface RenderMazeMetadata {
	readonly theme: MazeTheme;
	readonly crossOrientations: readonly ('horizontal' | 'vertical')[];
}

/**
 * Skia(@napi-rs/canvas) を用いて迷路を PNG バッファに描画する。
 * random-seed の乱数消費順(テーマ選択 -> cross セルの立体交差向き)は現行 built/ と完全一致。
 */
function renderMazeCanvas(
	seed: string | number,
	maze: readonly (readonly CellType[])[],
	render: RenderService,
	options: RenderMazeOptions = {},
): { canvas: Canvas; meta: RenderMazeMetadata } {
	const imageSize = options.imageSize ?? DEFAULT_IMAGE_SIZE;
	const margin = options.margin ?? DEFAULT_MARGIN;
	const mazeAreaSize = imageSize - margin * 2;

	const rand = gen.create(String(seed));
	const mazeSize = maze.length;
	const colors = themes[rand(themes.length)] ?? themes[0]!;
	const crossOrientations: ('horizontal' | 'vertical')[] = [];

	const canvas = render.createCanvas(imageSize, imageSize);
	const ctx = canvas.getContext('2d');

	ctx.fillStyle = colors.bg1;
	ctx.fillRect(0, 0, imageSize, imageSize);

	ctx.fillStyle = colors.bg2;
	ctx.fillRect(margin / 2, margin / 2, imageSize - margin, imageSize - margin);

	const cellSize = mazeAreaSize / mazeSize;
	const wallThickness = cellSize / 6;
	const wallSegments: number[] = [];

	function drawCell(
		c: SKRSContext2D,
		x: number,
		y: number,
		size: number,
		left: boolean,
		right: boolean,
		top: boolean,
		bottom: boolean,
		mark: boolean,
	): void {
		const cellMargin = size / 6;
		const markerMargin = size / 3;

		c.fillStyle = colors.road;
		if (left) {
			c.fillRect(x, y + cellMargin, size - cellMargin, size - cellMargin * 2);
		}
		if (right) {
			c.fillRect(x + cellMargin, y + cellMargin, size - cellMargin, size - cellMargin * 2);
		}
		if (top) {
			c.fillRect(x + cellMargin, y, size - cellMargin * 2, size - cellMargin);
		}
		if (bottom) {
			c.fillRect(x + cellMargin, y + cellMargin, size - cellMargin * 2, size - cellMargin);
		}

		if (mark) {
			c.fillStyle = colors.marker;
			c.fillRect(x + markerMargin, y + markerMargin, size - markerMargin * 2, size - markerMargin * 2);
		}

		// 同じ色・線幅の壁線を配列に積み上げ、全セル走査後に1回の stroke() で一括描画する
		const line = (ax: number, ay: number, bx: number, by: number) => {
			wallSegments.push(x + ax, y + ay, x + bx, y + by);
		};

		if (left && right && top && bottom) {
			if (rand(2) === 0) {
				crossOrientations.push('horizontal');
				line(0, cellMargin, size, cellMargin);
				line(0, size - cellMargin, size, size - cellMargin);
				line(cellMargin, 0, cellMargin, cellMargin);
				line(size - cellMargin, 0, size - cellMargin, cellMargin);
				line(cellMargin, size - cellMargin, cellMargin, size);
				line(size - cellMargin, size - cellMargin, size - cellMargin, size);
			} else {
				crossOrientations.push('vertical');
				line(cellMargin, 0, cellMargin, size);
				line(size - cellMargin, 0, size - cellMargin, size);
				line(0, cellMargin, cellMargin, cellMargin);
				line(size - cellMargin, cellMargin, size, cellMargin);
				line(0, size - cellMargin, cellMargin, size - cellMargin);
				line(size - cellMargin, size - cellMargin, size, size - cellMargin);
			}
			return;
		}

		if (left && right && !top && !bottom) {
			line(0, cellMargin, size, cellMargin);
			line(0, size - cellMargin, size, size - cellMargin);
			return;
		}
		if (!left && !right && top && bottom) {
			line(cellMargin, 0, cellMargin, size);
			line(size - cellMargin, 0, size - cellMargin, size);
			return;
		}
		if (!left && right && !top && !bottom) {
			line(cellMargin, cellMargin, size, cellMargin);
			line(cellMargin, cellMargin, cellMargin, size - cellMargin);
			line(cellMargin, size - cellMargin, size, size - cellMargin);
			return;
		}
		if (left && !right && !top && !bottom) {
			line(0, cellMargin, size - cellMargin, cellMargin);
			line(size - cellMargin, cellMargin, size - cellMargin, size - cellMargin);
			line(0, size - cellMargin, size - cellMargin, size - cellMargin);
			return;
		}
		if (!left && !right && !top && bottom) {
			line(cellMargin, cellMargin, size - cellMargin, cellMargin);
			line(cellMargin, cellMargin, cellMargin, size);
			line(size - cellMargin, cellMargin, size - cellMargin, size);
			return;
		}
		if (!left && !right && top && !bottom) {
			line(cellMargin, size - cellMargin, size - cellMargin, size - cellMargin);
			line(cellMargin, 0, cellMargin, size - cellMargin);
			line(size - cellMargin, 0, size - cellMargin, size - cellMargin);
			return;
		}
		if (!left && !top && right && bottom) {
			line(cellMargin, cellMargin, size, cellMargin);
			line(cellMargin, cellMargin, cellMargin, size);
			line(size - cellMargin, size - cellMargin, size, size - cellMargin);
			line(size - cellMargin, size - cellMargin, size - cellMargin, size);
			return;
		}
		if (left && !right && !top && bottom) {
			line(0, cellMargin, size - cellMargin, cellMargin);
			line(size - cellMargin, cellMargin, size - cellMargin, size);
			line(0, size - cellMargin, cellMargin, size - cellMargin);
			line(cellMargin, size - cellMargin, cellMargin, size);
			return;
		}
		if (!left && right && top && !bottom) {
			line(cellMargin, 0, cellMargin, size - cellMargin);
			line(cellMargin, size - cellMargin, size, size - cellMargin);
			line(size - cellMargin, 0, size - cellMargin, cellMargin);
			line(size - cellMargin, cellMargin, size, cellMargin);
			return;
		}
		if (left && !right && top && !bottom) {
			line(cellMargin, 0, cellMargin, cellMargin);
			line(0, cellMargin, cellMargin, cellMargin);
			line(size - cellMargin, 0, size - cellMargin, size - cellMargin);
			line(0, size - cellMargin, size - cellMargin, size - cellMargin);
			return;
		}
		if (!left && right && top && bottom) {
			line(cellMargin, 0, cellMargin, size);
			line(size - cellMargin, 0, size - cellMargin, cellMargin);
			line(size - cellMargin, cellMargin, size, cellMargin);
			line(size - cellMargin, size - cellMargin, size, size - cellMargin);
			line(size - cellMargin, size - cellMargin, size - cellMargin, size);
			return;
		}
		if (left && !right && top && bottom) {
			line(size - cellMargin, 0, size - cellMargin, size);
			line(cellMargin, 0, cellMargin, cellMargin);
			line(0, cellMargin, cellMargin, cellMargin);
			line(0, size - cellMargin, cellMargin, size - cellMargin);
			line(cellMargin, size - cellMargin, cellMargin, size);
			return;
		}
		if (left && right && !top && bottom) {
			line(0, cellMargin, size, cellMargin);
			line(0, size - cellMargin, cellMargin, size - cellMargin);
			line(cellMargin, size - cellMargin, cellMargin, size);
			line(size - cellMargin, size - cellMargin, size, size - cellMargin);
			line(size - cellMargin, size - cellMargin, size - cellMargin, size);
			return;
		}
		if (left && right && top && !bottom) {
			line(0, size - cellMargin, size, size - cellMargin);
			line(cellMargin, 0, cellMargin, cellMargin);
			line(0, cellMargin, cellMargin, cellMargin);
			line(size - cellMargin, 0, size - cellMargin, cellMargin);
			line(size - cellMargin, cellMargin, size, cellMargin);
		}
	}

	for (let x = 0; x < mazeSize; x++) {
		for (let y = 0; y < mazeSize; y++) {
			const actualX = margin + cellSize * x;
			const actualY = margin + cellSize * y;
			const cell = maze[x]?.[y];
			const mark = (x === 0 && y === 0) || (x === mazeSize - 1 && y === mazeSize - 1);

			if (cell === 'left') drawCell(ctx, actualX, actualY, cellSize, true, false, false, false, mark);
			else if (cell === 'right') drawCell(ctx, actualX, actualY, cellSize, false, true, false, false, mark);
			else if (cell === 'top') drawCell(ctx, actualX, actualY, cellSize, false, false, true, false, mark);
			else if (cell === 'bottom') drawCell(ctx, actualX, actualY, cellSize, false, false, false, true, mark);
			else if (cell === 'leftTop') drawCell(ctx, actualX, actualY, cellSize, true, false, true, false, mark);
			else if (cell === 'leftBottom') drawCell(ctx, actualX, actualY, cellSize, true, false, false, true, mark);
			else if (cell === 'rightTop') drawCell(ctx, actualX, actualY, cellSize, false, true, true, false, mark);
			else if (cell === 'rightBottom') drawCell(ctx, actualX, actualY, cellSize, false, true, false, true, mark);
			else if (cell === 'leftRightTop') drawCell(ctx, actualX, actualY, cellSize, true, true, true, false, mark);
			else if (cell === 'leftRightBottom') drawCell(ctx, actualX, actualY, cellSize, true, true, false, true, mark);
			else if (cell === 'leftTopBottom') drawCell(ctx, actualX, actualY, cellSize, true, false, true, true, mark);
			else if (cell === 'rightTopBottom') drawCell(ctx, actualX, actualY, cellSize, false, true, true, true, mark);
			else if (cell === 'leftRight') drawCell(ctx, actualX, actualY, cellSize, true, true, false, false, mark);
			else if (cell === 'topBottom') drawCell(ctx, actualX, actualY, cellSize, false, false, true, true, mark);
			else if (cell === 'cross') drawCell(ctx, actualX, actualY, cellSize, true, true, true, true, mark);
		}
	}

	if (wallSegments.length > 0) {
		ctx.strokeStyle = colors.wall;
		ctx.lineWidth = wallThickness;
		ctx.lineCap = 'square';
		ctx.beginPath();
		for (let i = 0; i < wallSegments.length; i += 4) {
			ctx.moveTo(wallSegments[i]!, wallSegments[i + 1]!);
			ctx.lineTo(wallSegments[i + 2]!, wallSegments[i + 3]!);
		}
		ctx.stroke();
	}

	return {
		canvas,
		meta: { theme: colors, crossOrientations },
	};
}

export function renderMazeWithMeta(
	seed: string | number,
	maze: readonly (readonly CellType[])[],
	render: RenderService,
	options: RenderMazeOptions = {},
): { buffer: Buffer; meta: RenderMazeMetadata } {
	const { canvas, meta } = renderMazeCanvas(seed, maze, render, options);
	return { buffer: canvas.toBuffer('image/png'), meta };
}

export async function renderMazeWithMetaAsync(
	seed: string | number,
	maze: readonly (readonly CellType[])[],
	render: RenderService,
	options: RenderMazeOptions = {},
): Promise<{ buffer: Buffer; meta: RenderMazeMetadata }> {
	const { canvas, meta } = renderMazeCanvas(seed, maze, render, options);
	const buffer = await canvas.encode('png');
	return { buffer, meta };
}

export function renderMaze(
	seed: string | number,
	maze: readonly (readonly CellType[])[],
	render: RenderService,
	options: RenderMazeOptions = {},
): Buffer {
	return renderMazeWithMeta(seed, maze, render, options).buffer;
}

export async function renderMazeAsync(
	seed: string | number,
	maze: readonly (readonly CellType[])[],
	render: RenderService,
	options: RenderMazeOptions = {},
): Promise<Buffer> {
	return (await renderMazeWithMetaAsync(seed, maze, render, options)).buffer;
}
