import * as fs from 'node:fs';
import { createCanvas, GlobalFonts, type Canvas } from '@napi-rs/canvas';

export interface RenderService {
	readonly fontFamily: string;
	createCanvas(width: number, height: number): Canvas;
}

export interface CreateRenderServiceOptions {
	fontPath?: string | undefined;
	fontFamily?: string | undefined;
}

const registeredKeys = new Map<string, boolean>();

/**
 * @napi-rs/canvas(Skia) ラッパー。
 * fontPath が存在すれば GlobalFonts.registerFromPath で登録し、失敗・未存在時は sans-serif にフォールバックする。
 */
export function createRenderService(options: CreateRenderServiceOptions = {}): RenderService {
	const fontPath = options.fontPath ?? './font.ttf';
	const desiredFamily = options.fontFamily ?? 'CustomFont';
	let activeFamily = 'sans-serif';

	if (fs.existsSync(fontPath)) {
		const cacheKey = `${fontPath}::${desiredFamily}`;
		let ok = registeredKeys.get(cacheKey);
		if (ok === undefined) {
			ok = GlobalFonts.registerFromPath(fontPath, desiredFamily) !== null;
			registeredKeys.set(cacheKey, ok);
		}
		if (ok) activeFamily = desiredFamily;
	}

	return {
		fontFamily: activeFamily,
		createCanvas(width: number, height: number): Canvas {
			return createCanvas(width, height);
		},
	};
}
