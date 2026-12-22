/**
 * true ... 黒
 * false ... 白
 */
export type Color = boolean;
export const BLACK: Color = true;
export const WHITE: Color = false;

export type MapCell = 'null' | 'empty';

export interface ReversiOptions {
	isLlotheo: boolean;
	canPutEverywhere: boolean;
	loopedBoard: boolean;
}

interface Undo {
	readonly color: Color;
	readonly pos: number;
	readonly effects: readonly number[];
	readonly turn: Color | null;
}

const DIFF_VECTORS: readonly (readonly [number, number])[] = [
	[0, -1],
	[1, -1],
	[1, 0],
	[1, 1],
	[0, 1],
	[-1, 1],
	[-1, 0],
	[-1, -1],
];

export class Game {
	public readonly map: MapCell[];
	public readonly mapWidth: number;
	public readonly mapHeight: number;
	public readonly board: (Color | null | undefined)[];
	public turn: Color | null = BLACK;
	public readonly opts: ReversiOptions;

	public prevPos = -1;
	public prevColor: Color | null = null;

	private readonly logs: Undo[] = [];

	constructor(map: readonly string[], opts: Partial<ReversiOptions>) {
		this.opts = {
			isLlotheo: opts.isLlotheo ?? false,
			canPutEverywhere: opts.canPutEverywhere ?? false,
			loopedBoard: opts.loopedBoard ?? false,
		};

		this.mapWidth = map[0]?.length ?? 0;
		this.mapHeight = map.length;
		const mapData = map.join('');

		this.board = mapData
			.split('')
			.map((d) => (d === '-' ? null : d === 'b' ? BLACK : d === 'w' ? WHITE : undefined));

		this.map = mapData.split('').map((d) => (d === '-' || d === 'b' || d === 'w' ? 'empty' : 'null'));

		if (!this.canPutSomewhere(BLACK)) {
			this.turn = this.canPutSomewhere(WHITE) ? WHITE : null;
		}
	}

	get blackCount(): number {
		return this.board.filter((x) => x === BLACK).length;
	}

	get whiteCount(): number {
		return this.board.filter((x) => x === WHITE).length;
	}

	posToXy(pos: number): [number, number] {
		const x = pos % this.mapWidth;
		const y = Math.floor(pos / this.mapWidth);
		return [x, y];
	}

	xyToPos(x: number, y: number): number {
		return x + y * this.mapWidth;
	}

	putStone(pos: number): void {
		const color = this.turn;
		if (color === null) return;

		this.prevPos = pos;
		this.prevColor = color;
		this.board[pos] = color;

		const effects = this.effects(color, pos);
		for (const p of effects) {
			this.board[p] = color;
		}

		this.logs.push({
			color,
			pos,
			effects,
			turn: color,
		});

		this.calcTurn();
	}

	private calcTurn(): void {
		if (this.prevColor === null) {
			this.turn = null;
			return;
		}
		this.turn = this.canPutSomewhere(!this.prevColor)
			? !this.prevColor
			: this.canPutSomewhere(this.prevColor)
				? this.prevColor
				: null;
	}

	undo(): void {
		const undo = this.logs.pop();
		if (!undo) return;
		this.prevColor = undo.color;
		this.prevPos = undo.pos;
		this.board[undo.pos] = null;
		for (const p of undo.effects) {
			const color = this.board[p];
			if (typeof color === 'boolean') {
				this.board[p] = !color;
			}
		}
		this.turn = undo.turn;
	}

	mapDataGet(pos: number): MapCell {
		const [x, y] = this.posToXy(pos);
		if (x < 0 || y < 0 || x >= this.mapWidth || y >= this.mapHeight) return 'null';
		return this.map[pos] ?? 'null';
	}

	getPuttablePlaces(color: Color): number[] {
		const out: number[] = [];
		for (let i = 0; i < this.board.length; i++) {
			if (this.canPut(color, i)) out.push(i);
		}
		return out;
	}

	canPutSomewhere(color: Color): boolean {
		return this.getPuttablePlaces(color).length > 0;
	}

	canPut(color: Color, pos: number): boolean {
		if (this.board[pos] !== null) return false;
		if (this.opts.canPutEverywhere) return this.mapDataGet(pos) === 'empty';
		return this.effects(color, pos).length !== 0;
	}

	effects(color: Color, initPos: number): number[] {
		const enemyColor = !color;
		const allEffects: number[] = [];

		for (const [dx, dy] of DIFF_VECTORS) {
			const found: number[] = [];
			let [x, y] = this.posToXy(initPos);

			while (true) {
				x += dx;
				y += dy;

				if (this.opts.loopedBoard) {
					x = ((x % this.mapWidth) + this.mapWidth) % this.mapWidth;
					y = ((y % this.mapHeight) + this.mapHeight) % this.mapHeight;
					if (this.xyToPos(x, y) === initPos) {
						allEffects.push(...found);
						break;
					}
				} else if (x < 0 || y < 0 || x >= this.mapWidth || y >= this.mapHeight) {
					break;
				}

				const pos = this.xyToPos(x, y);
				if (this.mapDataGet(pos) === 'null') break;
				const stone = this.board[pos];
				if (stone === null || stone === undefined) break;
				if (stone === enemyColor) {
					found.push(pos);
				} else if (stone === color) {
					allEffects.push(...found);
					break;
				}
			}
		}

		return allEffects;
	}

	get isEnded(): boolean {
		return this.turn === null;
	}

	get winner(): Color | null | undefined {
		if (!this.isEnded) return undefined;
		if (this.blackCount === this.whiteCount) return null;
		return this.opts.isLlotheo === this.blackCount > this.whiteCount ? WHITE : BLACK;
	}
}
