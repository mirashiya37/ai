import type { Canvas } from '@napi-rs/canvas';
import type { RenderService } from '../../../core/index.js';

const WIDTH = 1024 + 256;
const HEIGHT = 512 + 256;
const MARGIN = 128;
const TITLE_TEXT_SIZE = 35;
const LINE_WIDTH = 16;
const Y_AXIS_THICKNESS = 2;
const Y_AXIS_TICKS = 4;

const COLORS = {
	bg: '#434343',
	text: '#e0e4cc',
	yAxis: '#5a5a5a',
	dataset: ['#ff4e50', '#c2f725', '#69d2e7', '#f38630', '#f9d423'],
} as const;

export interface ChartDataset {
	readonly title?: string | undefined;
	readonly data: readonly number[];
}

export interface ChartSpec {
	readonly title?: string | undefined;
	readonly datasets: readonly ChartDataset[];
}

function renderChartCanvas(chart: ChartSpec, render: RenderService): Canvas {
	const canvas = render.createCanvas(WIDTH, HEIGHT);
	const ctx = canvas.getContext('2d');

	ctx.fillStyle = COLORS.bg;
	ctx.beginPath();
	ctx.fillRect(0, 0, WIDTH, HEIGHT);

	const chartAreaX = MARGIN;
	let chartAreaY = MARGIN;
	const chartAreaWidth = WIDTH - MARGIN * 2;
	let chartAreaHeight = HEIGHT - MARGIN * 2;

	if (chart.title) {
		ctx.font = `${TITLE_TEXT_SIZE}px ${render.fontFamily}`;
		const measured = ctx.measureText(chart.title);
		ctx.fillStyle = COLORS.text;
		ctx.fillText(chart.title, WIDTH / 2 - measured.width / 2, 128);

		chartAreaY += TITLE_TEXT_SIZE;
		chartAreaHeight -= TITLE_TEXT_SIZE;
	}

	const firstDataset = chart.datasets[0];
	if (!firstDataset || firstDataset.data.length === 0) {
		return canvas;
	}

	const xAxisCount = firstDataset.data.length;
	const seriesCount = chart.datasets.length;

	let lowerBound = Infinity;
	let upperBound = -Infinity;
	for (let xAxis = 0; xAxis < xAxisCount; xAxis++) {
		let v = 0;
		for (let s = 0; s < seriesCount; s++) {
			v += chart.datasets[s]?.data[xAxis] ?? 0;
		}
		if (v > upperBound) upperBound = v;
		if (v < lowerBound) lowerBound = v;
	}

	const yAxisSteps = niceScale(lowerBound, upperBound, Y_AXIS_TICKS);
	const yAxisStepsMin = yAxisSteps[0] ?? 0;
	const yAxisStepsMax = yAxisSteps[yAxisSteps.length - 1] ?? 1;
	const yAxisRange = yAxisStepsMax - yAxisStepsMin || 1;

	ctx.lineWidth = Y_AXIS_THICKNESS;
	ctx.lineCap = 'round';
	ctx.strokeStyle = COLORS.yAxis;
	const denom = Math.max(1, yAxisSteps.length - 1);
	for (let i = 0; i < yAxisSteps.length; i++) {
		const step = yAxisSteps[yAxisSteps.length - i - 1] ?? 0;
		const y = i * (chartAreaHeight / denom);
		ctx.beginPath();
		ctx.moveTo(chartAreaX, chartAreaY + y);
		ctx.lineTo(chartAreaX + chartAreaWidth, chartAreaY + y);
		ctx.stroke();

		ctx.font = `20px ${render.fontFamily}`;
		ctx.fillStyle = COLORS.text;
		ctx.fillText(String(step), chartAreaX, chartAreaY + y - 8);
	}

	const normalized: number[][] = Array.from({ length: seriesCount }, () => []);
	for (let xAxis = 0; xAxis < xAxisCount; xAxis++) {
		for (let s = 0; s < seriesCount; s++) {
			normalized[s]!.push((chart.datasets[s]?.data[xAxis] ?? 0) / yAxisRange);
		}
	}

	const perXAxisWidth = chartAreaWidth / xAxisCount;
	let newUpperBound = -Infinity;
	for (let xAxis = 0; xAxis < xAxisCount; xAxis++) {
		let v = 0;
		for (let s = 0; s < seriesCount; s++) {
			v += normalized[s]![xAxis] ?? 0;
		}
		if (v > newUpperBound) newUpperBound = v;
	}
	if (newUpperBound === 0 || !Number.isFinite(newUpperBound)) {
		newUpperBound = 1;
	}

	ctx.lineWidth = LINE_WIDTH;
	ctx.lineCap = 'round';
	const topRatio = yAxisStepsMax === 0 ? 0 : ((yAxisStepsMax - upperBound) / yAxisStepsMax) * chartAreaHeight;

	for (let xAxis = 0; xAxis < xAxisCount; xAxis++) {
		const heights: number[] = [];
		for (let s = 0; s < seriesCount; s++) {
			const v = normalized[s]![xAxis] ?? 0;
			heights.push((v / newUpperBound) * (chartAreaHeight - topRatio));
		}

		for (let s = seriesCount - 1; s >= 0; s--) {
			ctx.strokeStyle = COLORS.dataset[s % COLORS.dataset.length] ?? '#ff4e50';

			let total = 0;
			for (let i = 0; i < s; i++) {
				total += heights[i] ?? 0;
			}
			const h = heights[s] ?? 0;
			const x = chartAreaX + perXAxisWidth * (xAxisCount - 1 - xAxis) + perXAxisWidth / 2;
			const yTop = chartAreaY + chartAreaHeight - (total + h);
			const yBottom = chartAreaY + chartAreaHeight - total;

			ctx.globalAlpha = 1 - xAxis / xAxisCount;
			ctx.beginPath();
			ctx.moveTo(x, yTop);
			ctx.lineTo(x, yBottom);
			ctx.stroke();
		}
	}

	return canvas;
}

export function renderChart(chart: ChartSpec, render: RenderService): Buffer {
	return renderChartCanvas(chart, render).toBuffer('image/png');
}

export async function renderChartAsync(chart: ChartSpec, render: RenderService): Promise<Buffer> {
	return await renderChartCanvas(chart, render).encode('png');
}

function niceScale(lowerBound: number, upperBound: number, ticks: number): number[] {
	if (lowerBound === upperBound) {
		return lowerBound === 0 ? [0, 1] : [0, Math.abs(upperBound)];
	}
	const steps: number[] = [];
	const range = upperBound - lowerBound;

	let tiks = ticks + 1;
	if (tiks < 2) tiks = 2;
	else if (tiks > 2) tiks -= 2;

	const tempStep = range / tiks;
	const mag = Math.floor(Math.log10(Math.abs(tempStep)));
	const magPow = Math.pow(10, mag);
	const magMsd = Math.max(1, Math.trunc(tempStep / magPow));
	const stepSize = magMsd * magPow;

	const lb = stepSize * Math.floor(lowerBound / stepSize);
	const ub = stepSize * Math.ceil(upperBound / stepSize);
	let val = lb;
	while (steps.length < 100) {
		steps.push(val);
		val += stepSize;
		if (val > ub) break;
	}
	return steps;
}
