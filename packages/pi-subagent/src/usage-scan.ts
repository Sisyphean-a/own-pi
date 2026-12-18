/** 运行中子代理用量的周期扫描与定时器管理。 */

import { USAGE_SCAN_INTERVAL_MS, USAGE_SCAN_TIMEOUT_MS } from "./environment.ts";
import type { RegisteredAgent } from "./registry.ts";
import { readState } from "./state.ts";
import { usageEnabled } from "./usage-accounting.ts";

export function scanRunningUsage(agents: readonly RegisteredAgent[]): void {
	for (const agent of agents) {
		if (agent.status !== "running") continue;
		const bill = agent.accountUsage;
		if (!bill) continue;

		void Promise.resolve()
			.then(() => bill.call(agent, undefined, USAGE_SCAN_TIMEOUT_MS))
			.catch(() => {});
	}
}

export function sweepUsage(): void {
	const s = readState();
	if (!s || s.ended || !s.pi) return;
	scanRunningUsage(s.registry.tracked());
}

export function startUsageScan(): void {
	if (!usageEnabled()) return;
	const s = readState();
	if (!s || s.usageScan) return;
	const timer = setInterval(sweepUsage, USAGE_SCAN_INTERVAL_MS);

	timer.unref();
	s.usageScan = timer;
}

export function stopUsageScan(): void {
	const s = readState();
	if (!s?.usageScan) return;
	clearInterval(s.usageScan);
	s.usageScan = undefined;
}
