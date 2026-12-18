/** widget、pending 与子→父状态通道等 UI 表面适配。 */

import type { AgentProcess } from "./agent-process.ts";
import { MY_AGENT_ID } from "./environment.ts";
import { PendingReports } from "./pending.ts";
import type { WidgetSurface } from "./registry.ts";
import { shared, type StatusSink } from "./state.ts";
import { AgentWidget } from "./widget.ts";

export function ensurePending(ctx: { mode: string; ui: unknown }): void {
	const s = shared();
	if (s.pending || ctx.mode !== "tui") return;

	s.pending = new PendingReports(ctx.ui as any);
}

export function ensureWidget(ctx: { mode: string; ui: unknown }): AgentWidget | null {

	captureUi(ctx);
	const s = shared();
	if (s.widget) return s.widget;
	if (ctx.mode !== "tui") return null;

	s.widget = new AgentWidget(ctx.ui as any);
	return s.widget;
}

export function captureUi(ctx: { mode: string; ui: unknown }): void {
	shared().ui = ctx.ui as StatusSink;
}

export function widgetSurface(): WidgetSurface {
	const s = shared();
	const w = s.widget;
	return {
		add: (agent, status = "running", ahead) => {

			if (status !== "queued") s.liveTree.add(agent.agentId, MY_AGENT_ID);
			w?.add(agent as AgentProcess, status, ahead);
		},

		remove: (agentId, result) => {
			const ids = s.liveTree.remove(agentId);
			if (!w) return;

			w.remove(agentId, result);
			for (const id of ids) if (id !== agentId) w.remove(id, "stopped");
		},
		setStatus: (agentId, status) => {
			w?.setStatus(agentId, status);

			if (status === "queued") return;

			const agent = s.registry.lookup(agentId);

			if (agent) s.tree.add({ agentId, label: agent.label, startedAt: agent.startedAt ?? Date.now() }, status);
		},
		setQueueNote: (agentId, ahead) => w?.setQueueNote(agentId, ahead),
		setRunning: (agentId, startedAt) => w?.setRunning(agentId, startedAt),
		dispose: () => w?.dispose(),
	};
}

export function treeWidget(): AgentWidget | undefined {
	return shared().widget ?? undefined;
}
