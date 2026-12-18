/** 活跃子代理状态 widget：行渲染、折叠与刷新。 */

import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { WidgetResult, WidgetRow, WidgetStatus } from "./ui/widget.ts";
import { StatusWidget } from "./ui/widget.ts";
import type { AgentProcess } from "./agent-process.ts";
import type { AgentActivity } from "./event-interpret.ts";
import { agentTitle } from "./views.ts";

export function queuedRows(ahead: number): WidgetRow[] {
	return [{ style: "thinking", content: `queued (${ahead} ahead)` }];
}

export class AgentWidget {
	private readonly widget: StatusWidget;

	constructor(ui: ExtensionUIContext) {

		this.widget = new StatusWidget(ui, "Agents");
	}

	rebind(ui: ExtensionUIContext | undefined): void {
		this.widget.rebind(ui);
	}

	add(agent: AgentProcess, status: "running" | "idle" | "queued" = "running", ahead?: number): void {
		this.widget.add({
			id: agent.agentId,
			title: agentTitle(agent.agentId, agent.label),
			startedAt: agent.startedAt,
			status,

			rows:
				status === "idle"
					? []
					: status === "queued"
						? queuedRows(ahead ?? 0)
						: activityToRows(agent.getLatestActivity()),
		});
	}

	addNested(agent: {
		agentId: string;
		label: string;
		startedAt: number;
		indent: number;
		status: "running" | "idle";

		parentId?: string;
	}): void {
		const idle = agent.status === "idle";
		this.widget.upsert({
			id: agent.agentId,
			title: agentTitle(agent.agentId, agent.label),
			startedAt: agent.startedAt,
			status: idle ? "idle" : "running",
			indent: agent.indent,

			...(idle ? { rows: [] } : {}),
		});
	}

	remove(agentId: string, result?: WidgetResult): void {
		this.widget.remove(agentId, result);
	}

	setStatus(agentId: string, status: WidgetStatus): void {

		if (status === "idle") this.widget.updateRows(agentId, []);
		this.widget.updateStatus(agentId, status);
	}

	setQueueNote(agentId: string, ahead: number | undefined): void {
		this.widget.updateRows(agentId, ahead === undefined ? [] : queuedRows(ahead));
	}

	setRunning(agentId: string, startedAt: number): void {
		this.widget.updateRows(agentId, []);
		this.widget.start(agentId, startedAt);
	}

	updateActivity(agentId: string, activity: AgentActivity | undefined): void {
		this.widget.updateRows(agentId, activityToRows(activity));
	}

	dispose(): void {
		this.widget.dispose();
	}
}

export function activityToRows(activity: AgentActivity | undefined): WidgetRow[] {
	if (!activity) return [];
	if (activity.kind === "thinking") return [{ style: "thinking", content: "Thinking..." }];

	if (activity.kind === "throttled") {
		const secs = Math.round(activity.delayMs / 1000);

		const wait = secs > 0 ? ` in ${secs}s` : "";
		const why = activity.reason ? `: ${activity.reason}` : "";
		return [
			{
				style: "thinking",
				content: `retry ${activity.attempt}/${activity.maxAttempts}${wait}${why}`,
			},
		];
	}

	if (activity.kind === "tool")
		return [{ style: "tool", content: `${activity.name}: ${activity.args.replace(/\s+/g, " ")}` }];
	return [{ style: "text", content: activity.text }];
}
