import { parentPort } from 'node:worker_threads';
import { Game, type Color, type ReversiOptions } from './engine.js';

export type WorkerRequest =
	| {
			readonly type: 'init';
			readonly map: readonly string[];
			readonly opts: Partial<ReversiOptions>;
			readonly botColor: Color;
			readonly strength: number;
	  }
	| {
			readonly type: 'applyMove';
			readonly pos: number;
	  };

export type WorkerResponse =
	| {
			readonly type: 'move';
			readonly pos: number;
			readonly currentTurn: number;
	  }
	| {
			readonly type: 'idle';
			readonly currentTurn: number;
	  };

class ReversiThinker {
	private engine: Game | null = null;
	private botColor: Color = true;
	private strength = 4;
	private sumiIndexes: number[] = [];
	private sumiNearIndexes: number[] = [];
	private maxTurn = 0;
	private currentTurn = 0;

	private get isSettai(): boolean {
		return this.strength === 0;
	}

	init(req: Extract<WorkerRequest, { type: 'init' }>): WorkerResponse[] {
		this.engine = new Game(req.map, req.opts);
		this.botColor = req.botColor;
		this.strength = req.strength;
		this.currentTurn = 0;
		this.maxTurn =
			this.engine.map.filter((p) => p === 'empty').length -
			this.engine.board.filter((x) => x != null).length;

		this.computeSumiIndexes(this.engine);

		const responses: WorkerResponse[] = [];
		while (this.engine.turn === this.botColor) {
			const pos = this.think(this.engine);
			if (pos === null) break;
			this.engine.putStone(pos);
			this.currentTurn++;
			responses.push({ type: 'move', pos, currentTurn: this.currentTurn });
		}
		if (responses.length === 0) {
			responses.push({ type: 'idle', currentTurn: this.currentTurn });
		}
		return responses;
	}

	applyMove(pos: number): WorkerResponse[] {
		if (!this.engine) return [{ type: 'idle', currentTurn: this.currentTurn }];
		this.engine.putStone(pos);
		this.currentTurn++;

		const responses: WorkerResponse[] = [];
		while (this.engine.turn === this.botColor) {
			const nextPos = this.think(this.engine);
			if (nextPos === null) break;
			this.engine.putStone(nextPos);
			this.currentTurn++;
			responses.push({ type: 'move', pos: nextPos, currentTurn: this.currentTurn });
		}
		// 藍がパスまたは終局で手番がない場合も必ず idle を返し、メインスレッドの思考タイムアウトを解除する
		if (responses.length === 0) {
			responses.push({ type: 'idle', currentTurn: this.currentTurn });
		}
		return responses;
	}

	private computeSumiIndexes(engine: Game): void {
		this.sumiIndexes = [];
		this.sumiNearIndexes = [];

		const getCell = (x: number, y: number) => {
			if (x < 0 || y < 0 || x >= engine.mapWidth || y >= engine.mapHeight) return 'null';
			return engine.mapDataGet(engine.xyToPos(x, y));
		};

		engine.map.forEach((pix, i) => {
			if (pix === 'null') return;
			const [x, y] = engine.posToXy(i);
			const isNotSumi =
				(getCell(x - 1, y - 1) === 'empty' && getCell(x + 1, y + 1) === 'empty') ||
				(getCell(x, y - 1) === 'empty' && getCell(x, y + 1) === 'empty') ||
				(getCell(x + 1, y - 1) === 'empty' && getCell(x - 1, y + 1) === 'empty') ||
				(getCell(x - 1, y) === 'empty' && getCell(x + 1, y) === 'empty');

			if (!isNotSumi) this.sumiIndexes.push(i);
		});

		const sumiSet = new Set(this.sumiIndexes);
		const isSumiAt = (x: number, y: number): boolean => {
			if (x < 0 || y < 0 || x >= engine.mapWidth || y >= engine.mapHeight) return false;
			return sumiSet.has(engine.xyToPos(x, y));
		};

		engine.map.forEach((pix, i) => {
			if (pix === 'null' || sumiSet.has(i)) return;
			const [x, y] = engine.posToXy(i);
			const isSumiNear =
				isSumiAt(x - 1, y - 1) ||
				isSumiAt(x, y - 1) ||
				isSumiAt(x + 1, y - 1) ||
				isSumiAt(x + 1, y) ||
				isSumiAt(x + 1, y + 1) ||
				isSumiAt(x, y + 1) ||
				isSumiAt(x - 1, y + 1) ||
				isSumiAt(x - 1, y);

			if (isSumiNear) this.sumiNearIndexes.push(i);
		});
	}

	private staticEval(engine: Game): number {
		let score = engine.getPuttablePlaces(this.botColor).length;

		for (const index of this.sumiIndexes) {
			const stone = engine.board[index];
			if (stone === this.botColor) {
				score += 1000;
			} else if (stone !== null && stone !== undefined) {
				score -= 1000;
			}
		}

		for (const index of this.sumiNearIndexes) {
			const stone = engine.board[index];
			if (stone === this.botColor) {
				score -= 10;
			} else if (stone !== null && stone !== undefined) {
				score += 10;
			}
		}

		if (engine.opts.isLlotheo) score = -score;
		if (this.isSettai) score = -score;
		return score;
	}

	private think(engine: Game): number | null {
		const cans = engine.getPuttablePlaces(this.botColor);
		if (cans.length === 0) return null;

		const maxDepth = this.isSettai ? 5 : this.strength;

		const dive = (pos: number, alpha = -Infinity, beta = Infinity, depth = 0): number => {
			engine.putStone(pos);

			const isBotTurn = engine.turn === this.botColor;

			if (engine.turn === null) {
				const winner = engine.winner;
				if (winner === null) {
					engine.undo();
					return 0;
				}
				const base = 10_000;
				const score = engine.opts.isLlotheo
					? winner
						? base - engine.blackCount * 100
						: base - engine.whiteCount * 100
					: winner
						? base + engine.blackCount * 100
						: base + engine.whiteCount * 100;

				engine.undo();

				return this.isSettai
					? winner !== this.botColor
						? score
						: -score
					: winner === this.botColor
						? score
						: -score;
			}

			if (depth === maxDepth) {
				const score = this.staticEval(engine);
				engine.undo();
				return score;
			}

			const nextCans = engine.getPuttablePlaces(engine.turn);
			let value = isBotTurn ? -Infinity : Infinity;
			let a = alpha;
			let b = beta;
			const nextDepth = this.strength >= 4 && this.maxTurn - this.currentTurn <= 12 ? Infinity : depth + 1;

			for (const p of nextCans) {
				if (isBotTurn) {
					const score = dive(p, a, beta, nextDepth);
					value = Math.max(value, score);
					a = Math.max(a, value);
					if (value >= beta) break;
				} else {
					const score = dive(p, alpha, b, nextDepth);
					value = Math.min(value, score);
					b = Math.min(b, value);
					if (value <= alpha) break;
				}
			}

			engine.undo();
			return value;
		};

		const scores = cans.map((p) => dive(p));
		let bestIdx = 0;
		let bestScore = scores[0] ?? -Infinity;
		for (let i = 1; i < scores.length; i++) {
			const s = scores[i]!;
			if (s > bestScore) {
				bestScore = s;
				bestIdx = i;
			}
		}
		return cans[bestIdx] ?? null;
	}
}

if (parentPort) {
	const thinker = new ReversiThinker();
	parentPort.on('message', (req: WorkerRequest) => {
		const responses = req.type === 'init' ? thinker.init(req) : thinker.applyMove(req.pos);
		for (const res of responses) {
			parentPort?.postMessage(res);
		}
	});
}
