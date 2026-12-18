/** 子代理完成报告投递、唤醒通知与失败清理。 */

import type { AgentCompletion } from "./agent-process.ts";
import { type NotificationAgent, nextReportId, notifyCompletion } from "./notification.ts";
import { landedReports, type PendingReport } from "./pending.ts";
import { shared } from "./state.ts";

export interface WakeAgent extends NotificationAgent {
	readonly startedAt: number;
	readonly sessionPath?: string;
	readonly sessionId?: string;
	lastOutput(): Promise<string>;
	getStats(): Promise<{ tokens: number; toolUses: number } | null>;

	accountUsage(): Promise<void>;
}

export interface FailureSeams {

	removeRow(agentId: string): void;

	stop(agentId: string): Promise<unknown>;
}

export function deliverNotification(agent: NotificationAgent, completion: AgentCompletion): void {
	const s = shared();

	if (s.ended) return;
	if (!s.pi) {

		s.deferred.push(() => deliverNotification(agent, completion));
		return;
	}
	const reportId = nextReportId(agent.agentId);
	s.pending?.add(agent, completion, reportId);
	notifyCompletion(s.pi, agent, completion, reportId);
}

export function reconcileReports(settledAt: number): void {
	const s = shared();
	if (s.ended || !s.pi) return;

	if (!s.transcript) return;
	const pending = s.pending;

	if (!pending?.hasPending()) return;
	pending.reconcile(landedReports(s.transcript), settledAt, redeliverReport);
}

export function redeliverReport(report: PendingReport): void {
	const s = shared();
	if (s.ended) return;
	if (!s.pi) {
		s.deferred.push(() => redeliverReport(report));
		return;
	}
	notifyCompletion(s.pi, report.agent, report.completion, report.reportId);
}

export async function notifyWake(agent: WakeAgent, status: "completed" | "failed", gen: number): Promise<void> {
	if (shared().convGen !== gen) return;

	const [, output, stats] = await Promise.all([
		agent.accountUsage().catch(() => {}),
		agent.lastOutput(),
		agent.getStats(),
	]);
	if (shared().convGen !== gen) return;
	deliverNotification(agent, {
		status,
		output: output || (status === "failed" ? "Follow-up turn failed (model API error)." : output),
		stats: {
			tokens: stats?.tokens ?? 0,
			toolUses: stats?.toolUses ?? 0,
			durationMs: Date.now() - agent.startedAt,
		},
		sessionPath: agent.sessionPath,
		sessionId: agent.sessionId,
	});
}

export async function finishFailedWake(agent: WakeAgent, gen: number, seams: FailureSeams): Promise<void> {
	await notifyWake(agent, "failed", gen);
	if (shared().convGen !== gen) return;
	seams.removeRow(agent.agentId);
	if (shared().convGen !== gen) return;
	await seams.stop(agent.agentId);
}
