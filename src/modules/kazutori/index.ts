import { bindThis } from '@/decorators.js';
import loki from 'lokijs';
import Module from '@/module.js';
import Message from '@/message.js';
import serifs from '@/serifs.js';
import type { User } from '@/misskey/user.js';
import { acct } from '@/utils/acct.js';
import { incLoveOncePerDay } from '@/utils/inc-love-once-a-day.js';

type Game = {
	votes: {
		user: {
			id: string;
			username: string;
			host: User['host'];
		};
		number: number;
	}[];
	isEnded: boolean;
	startedAt: number;
	postId: string;
	reminded5m?: boolean;
	reminded1m?: boolean;
};

const limitMinutes = 15;
const AUTO_START_INTERVAL_MS = 1000 * 60 * 60;
const AUTO_START_RATE = 0.05;
const AUTO_START_HOUR_MIN = 8;
const AUTO_START_HOUR_MAX = 23;
const COOLDOWN_MS = 1000 * 60 * 60;

export default class extends Module {
	public readonly name = 'kazutori';

	private games: loki.Collection<Game>;
	private starting = false;

	@bindThis
	public install() {
		this.games = this.ai.getCollection('kazutori');

		this.crawleGameEnd();
		setInterval(this.crawleGameEnd, 1000);
		setInterval(() => {
			void this.tryAutoStart();
		}, AUTO_START_INTERVAL_MS);

		return {
			mentionHook: this.mentionHook,
			contextHook: this.contextHook
		};
	}

	private getRecentGame(): Game | null {
		const games = this.games.find({});
		return games.length == 0 ? null : games[games.length - 1];
	}

	private async startGame() {
		if (this.starting) return;
		this.starting = true;
		try {
			const post = await this.ai.post({
				text: serifs.kazutori.intro(limitMinutes)
			});

			this.games.insertOne({
				votes: [],
				isEnded: false,
				startedAt: Date.now(),
				postId: post.id
			});

			this.subscribeReply(null, false, post.id);

			this.log('New kazutori game started');
		} finally {
			this.starting = false;
		}
	}

	@bindThis
	private async tryAutoStart(now: Date = new Date(), random: () => number = Math.random) {
		const hour = now.getHours();
		if (hour < AUTO_START_HOUR_MIN || hour > AUTO_START_HOUR_MAX) return false;
		if (random() >= AUTO_START_RATE) return false;
		if (this.starting) return false;

		const recentGame = this.getRecentGame();
		if (recentGame) {
			if (!recentGame.isEnded) return false;
			if (now.getTime() - recentGame.startedAt < COOLDOWN_MS) return false;
		}

		try {
			await this.startGame();
			return true;
		} catch (e) {
			this.log(`Failed to auto-start kazutori game: ${e}`);
			return false;
		}
	}

	@bindThis
	private async mentionHook(msg: Message) {
		if (!msg.includes(['数取り'])) return false;

		const recentGame = this.getRecentGame();

		if (recentGame) {
			// 現在アクティブなゲームがある場合
			if (!recentGame.isEnded) {
				msg.reply(serifs.kazutori.alreadyStarted, {
					renote: recentGame.postId
				});
				return true;
			}

			// 直近のゲームから1時間経ってない場合
			if (Date.now() - recentGame.startedAt < COOLDOWN_MS) {
				msg.reply(serifs.kazutori.matakondo);
				return true;
			}
		}

		await this.startGame();

		return true;
	}

	@bindThis
	private async contextHook(key: any, msg: Message) {
		if (msg.text == null) return {
			reaction: 'hmm'
		};

		const game = this.games.findOne({
			isEnded: false
		});

		// 処理の流れ上、実際にnullになることは無さそうだけど一応
		if (game == null) return;

		// 既に数字を取っていたら
		if (game.votes.some(x => x.user.id == msg.userId)) return {
			reaction: 'confused'
		};

		const match = msg.extractedText.match(/[0-9]+/);
		if (match == null) return {
			reaction: 'hmm'
		};

		const num = parseInt(match[0], 10);

		// 整数じゃない
		if (!Number.isInteger(num)) return {
			reaction: 'hmm'
		};

		// 範囲外
		if (num < 0 || num > 100) return {
			reaction: 'confused'
		};

		this.log(`Voted ${num} by ${msg.user.id}`);

		// 投票
		game.votes.push({
			user: {
				id: msg.user.id,
				username: msg.user.username,
				host: msg.user.host
			},
			number: num
		});

		this.games.update(game);

		return {
			reaction: 'like'
		};
	}

	/**
	 * 終了すべきゲームやリマインドのタイミングがないかチェック
	 */
	@bindThis
	private crawleGameEnd() {
		const game = this.games.findOne({
			isEnded: false
		});

		if (game == null) return;

		const elapsed = Date.now() - game.startedAt;

		// 制限時間が経過していたら
		if (elapsed >= 1000 * 60 * limitMinutes) {
			this.finish(game);
			return;
		}

		// 残り1分(引用リノート)
		if (elapsed >= 1000 * 60 * (limitMinutes - 1) && !game.reminded1m) {
			game.reminded1m = true;
			game.reminded5m = true;
			this.games.update(game);
			Promise.resolve(this.ai.post({
				text: serifs.kazutori.remind1m,
				renoteId: game.postId
			})).catch(e => {
				this.log(`Failed to post 1m kazutori reminder: ${e}`);
			});
			return;
		}

		// 残り5分(純粋リノート)
		if (elapsed >= 1000 * 60 * (limitMinutes - 5) && !game.reminded5m) {
			game.reminded5m = true;
			this.games.update(game);
			Promise.resolve(this.ai.post({
				renoteId: game.postId
			})).catch(e => {
				this.log(`Failed to post 5m kazutori reminder: ${e}`);
			});
		}
	}

	/**
	 * ゲームを終わらせる
	 */
	@bindThis
	private finish(game: Game) {
		game.isEnded = true;
		this.games.update(game);

		this.log('Kazutori game finished');

		// お流れ
		if (game.votes.length <= 1) {
			this.ai.post({
				text: serifs.kazutori.onagare,
				renoteId: game.postId
			});

			return;
		}

		let results: string[] = [];
		let winner: Game['votes'][0]['user'] | null = null;

		for (let i = 100; i >= 0; i--) {
			const users = game.votes
				.filter(x => x.number == i)
				.map(x => x.user);

			if (users.length == 1) {
				if (winner == null) {
					winner = users[0];
					const icon = i == 100 ? '💯' : '🎉';
					results.push(`${icon} **${i}**: $[jelly ${acct(users[0])}]`);
				} else {
					results.push(`➖ ${i}: ${acct(users[0])}`);
				}
			} else if (users.length > 1) {
				results.push(`❌ ${i}: ${users.map(u => acct(u)).join(' ')}`);
			}
		}

		const winnerFriend = winner ? this.ai.lookupFriend(winner.id) : null;
		const name = winnerFriend ? winnerFriend.name : null;

		// 勝ったら1日に1回だけ親愛度を上げる
		if (winnerFriend) incLoveOncePerDay(winnerFriend, this, 'lastWonAt');

		const text = results.join('\n') + '\n\n' + (winner
			? serifs.kazutori.finishWithWinner(acct(winner), name)
			: serifs.kazutori.finishWithNoWinner);

		this.ai.post({
			text: text,
			cw: serifs.kazutori.finish,
			renoteId: game.postId
		});

		this.unsubscribeReply(null);
	}
}
