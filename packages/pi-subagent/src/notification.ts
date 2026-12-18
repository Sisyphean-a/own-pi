/** 完成通知载荷构造、截断与卡片内容。 */

import { randomUUID } from "node:crypto";
import { type ExtensionAPI, truncateTail } from "@earendil-works/pi-coding-agent";
import { stashOverflow, truncationMarker } from "./ui/context.ts";
import type { AgentCompletion } from "./agent-process.ts";
import type { NotificationDetails } from "./types.ts";
import { agentTitle } from "./views.ts";

export function truncateForContext(text: string): string {
	return truncateTail(text).content;
}

export function maybeWriteFullOutput(agentId: string, output: string): string {
	const { stashPath } = stashOverflow(output, agentId, { keep: "tail" });
	return stashPath ? truncationMarker(stashPath) : "";
}

export const NOTIFICATION_CUSTOM_TYPE = "subagent-notification";

export interface NotificationAgent {
	agentId: string;
	label: string;
	model?: string;
	thinking?: string;
	persistent?: boolean;
}

const PROCESS_TAG = randomUUID();
let reportSeq = 0;

export function nextReportId(agentId: string): string {
	return `${agentId}:${PROCESS_TAG}:${++reportSeq}`;
}

export function notifyCompletion(
	pi: ExtensionAPI,
	agent: NotificationAgent,
	completion: AgentCompletion,
	reportId: string,
): void {
	const details: NotificationDetails = {

		report_id: reportId,
		status: completion.status,
		agent_id: agent.agentId,
		label: agentTitle(agent.agentId, agent.label),
		model: agent.model,
		thinking: agent.thinking,

		result: completion.output,

		idle: agent.persistent && completion.status === "completed" ? true : undefined,
		usage: {
			tokens: completion.stats.tokens || null,
			toolUses: completion.stats.toolUses || null,
			durationMs: completion.stats.durationMs || null,
		},
		sessionPath: completion.sessionPath,
		sessionId: completion.sessionId,
	};

	pi.sendMessage(
		{
			customType: NOTIFICATION_CUSTOM_TYPE,
			content: JSON.stringify({
				status: completion.status,
				agent_id: `@${agent.agentId}`,

				result: truncateForContext(completion.output) + maybeWriteFullOutput(agent.agentId, completion.output),

				idle: agent.persistent && completion.status === "completed" ? true : undefined,

				session_path: completion.sessionPath ?? null,
			}),
			display: true,
			details,
		},

		{ deliverAs: "steer", triggerTurn: true },
	);
}
