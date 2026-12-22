import type { AiModule, InstalledHooks } from '../../../core/index.js';
import type { BuiltinModuleContext } from '../../runtime/index.js';

interface ServerStat {
	readonly cpu_usage?: number | undefined;
	readonly cpu?: number | undefined;
}

export interface ServerModuleOptions {
	readonly sampleIntervalMs?: number | undefined;
	readonly checkIntervalMs?: number | undefined;
	readonly warnCooldownMs?: number | undefined;
}

export function createServerModule(options: ServerModuleOptions = {}): AiModule<BuiltinModuleContext> {
	const sampleIntervalMs = options.sampleIntervalMs ?? 1_000;
	const checkIntervalMs = options.checkIntervalMs ?? 3_000;
	const warnCooldownMs = options.warnCooldownMs ?? 60 * 60 * 1000;

	return {
		name: 'server',
		install(ctx): InstalledHooks {
			if (!ctx.config.serverMonitoring) return {};

			const connection = ctx.useSharedConnection('serverStats');
			let recentStat: ServerStat | undefined;
			let warned = false;
			let lastWarnedAt: number | undefined;
			const statsLogs: (ServerStat | undefined)[] = [];

			connection.on('stats', (stats: ServerStat) => {
				recentStat = stats;
			});

			const warn = () => {
				if (warned) return;
				const now = ctx.clock.nowMs();
				if (lastWarnedAt !== undefined && now - lastWarnedAt < warnCooldownMs) return;
				lastWarnedAt = now;
				warned = true;
				void ctx.post({ text: ctx.serifs.server.cpu }).catch((err) => {
					ctx.log('server', `Failed to post CPU warning: ${String(err)}`);
				});
			};

			const check = () => {
				if (statsLogs.length === 0) return;
				const cpuPercentages = statsLogs.map((s) => ((s?.cpu_usage ?? s?.cpu ?? 0) * 100));
				const avg = cpuPercentages.reduce((a, b) => a + b, 0) / cpuPercentages.length;
				if (avg >= 70) {
					warn();
				} else if (avg <= 30) {
					warned = false;
				}
			};

			const sampleTimer = setInterval(() => {
				statsLogs.unshift(recentStat);
				if (statsLogs.length > 60) statsLogs.pop();
			}, sampleIntervalMs);

			const checkTimer = setInterval(() => {
				check();
			}, checkIntervalMs);

			ctx.onStop(() => {
				clearInterval(sampleTimer);
				clearInterval(checkTimer);
				connection.dispose();
			});

			return {};
		},
	};
}
