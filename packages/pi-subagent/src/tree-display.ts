/** 子树遥测显示锚点：向上转发或落在 widget。 */

import { type AgentActivity, type AgentTreeEvent, TREE_STATUS_KEY } from "./event-interpret.ts";
import type { LiveTree } from "./live-tree.ts";
import { shared } from "./state.ts";
import { resolveTreeAnchor } from "./tree-anchor.ts";
import type { AgentWidget } from "./widget.ts";

function applyTreeEvent(widget: AgentWidget, event: AgentTreeEvent): void {
	switch (event.op) {
		case "add":
			widget.addNested({
				agentId: event.id,
				label: event.label,
				startedAt: event.startedAt,
				indent: event.depth,
				status: event.status,
				parentId: event.parent,
			});
			break;
		case "activity":
			widget.updateActivity(event.id, event.activity);
			break;
	}
}

interface SubtreeDisplay {

	onTreeEvent(event: AgentTreeEvent): void;
}

export function createSubtreeDisplay(opts: {
	hasParent: boolean;

	live: LiveTree;

	getWidget(): AgentWidget | undefined;

	forward(event: AgentTreeEvent): void;
}): SubtreeDisplay {
	return {
		onTreeEvent(event: AgentTreeEvent): void {

			const { removed } = opts.live.observe(event);
			switch (resolveTreeAnchor({ hasParent: opts.hasParent })) {
				case "forward":
					opts.forward(event.op === "add" ? { ...event, depth: event.depth + 1 } : event);
					return;
				case "widget": {
					const widget = opts.getWidget();
					if (!widget) return;
					if (event.op === "remove") {
						for (const id of removed) widget.remove(id, id === event.id ? event.status : "stopped");
						return;
					}
					applyTreeEvent(widget, event);
				}
			}
		},
	};
}

export type CompletionReport = { op: "add"; status: "idle" } | { op: "remove"; status: "done" | "failed" | "stopped" };

export function completionReport(
	agent: { persistent?: boolean },
	completion: { status: "completed" | "failed" | "stopped" },
): CompletionReport {
	if (agent.persistent && completion.status === "completed") return { op: "add", status: "idle" };
	return { op: "remove", status: completion.status === "completed" ? "done" : completion.status };
}

export interface TreeTelemetry {
	report(event: AgentTreeEvent): void;
	add(agent: { agentId: string; label: string; startedAt: number }, status: "running" | "idle"): void;
	activity(agent: { agentId: string; getLatestActivity(): AgentActivity | undefined }): void;
	remove(agentId: string, status: "done" | "failed" | "stopped"): void;
}

export function createTreeTelemetry(hasParent: boolean, myAgentId: string): TreeTelemetry {

	const tracked = new Map<string, "running" | "idle">();
	const report = (event: AgentTreeEvent): void => {
		shared().ui?.setStatus(TREE_STATUS_KEY, JSON.stringify(event));
	};
	return {
		report,
		add(agent, status) {
			if (!hasParent) return;
			if (tracked.get(agent.agentId) === status) return;
			tracked.set(agent.agentId, status);

			report({
				op: "add",
				id: agent.agentId,
				label: agent.label,
				startedAt: agent.startedAt,
				depth: 1,
				status,
				parent: myAgentId,
			});
		},
		activity(agent) {
			if (!tracked.has(agent.agentId)) return;
			const activity = agent.getLatestActivity();
			if (!activity) return;
			report({ op: "activity", id: agent.agentId, activity });
		},
		remove(agentId, status) {
			if (!tracked.delete(agentId)) return;
			report({ op: "remove", id: agentId, status });
		},
	};
}
