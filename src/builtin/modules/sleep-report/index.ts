import type { AiModule, InstalledHooks } from '../../../core/index.js';
import type { BuiltinModuleContext } from '../../runtime/index.js';

export function createSleepReportModule(): AiModule<BuiltinModuleContext> {
	return {
		name: 'sleep-report',
		install(ctx): InstalledHooks {
			const now = ctx.clock.nowMs();
			const sleepMs = now - ctx.lastSleepedAt;
			const sleepHours = sleepMs / 1000 / 60 / 60;

			if (sleepHours >= 1) {
				void ctx
					.post({ text: ctx.serifs.sleepReport.report(Math.round(sleepHours)) })
					.catch((err) => ctx.log('sleep-report', `Failed to post sleep report: ${String(err)}`));
			} else if (sleepHours >= 0.1) {
				void ctx
					.post({ text: ctx.serifs.sleepReport.reportUtatane })
					.catch((err) => ctx.log('sleep-report', `Failed to post utatane report: ${String(err)}`));
			}

			return {};
		},
	};
}
