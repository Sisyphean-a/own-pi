/** agent_stop 工具注册与执行。 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { canceledWakeResult, TOOL_COPY } from "../copy.ts";
import { stripIdRef } from "../protocol.ts";
import { refreshQueueNotes } from "../queue.ts";
import { StopParamsSchema, type StopParams } from "../schemas.ts";
import { shared, type SubagentState } from "../state.ts";
import { stopView } from "../views.ts";

export function registerStopTool(pi: ExtensionAPI, s: SubagentState): void {
	const registry = s.registry;
	const tree = s.tree;

	pi.registerTool({
		name: "agent_stop",
		label: "Stop Agent",
		description: TOOL_COPY.agent_stop.description,
		promptSnippet: TOOL_COPY.agent_stop.snippet,
		promptGuidelines: [...TOOL_COPY.agent_stop.guidelines],
		parameters: StopParamsSchema,

		async execute(_toolCallId, raw, _signal, onUpdate) {

			const params = raw as StopParams;

			const agentId = stripIdRef(params.agent_id);

			const queued = shared().queue.remove(agentId);
			const agent = registry.lookup(agentId);
			if (queued?.kind === "wake") {

				registry.markIdle(agentId);
				refreshQueueNotes();
				return {
					content: [{ type: "text", text: canceledWakeResult(agentId) }],
					details: { agentId, label: agent?.label, canceled: true },
				};
			}
			if (queued) refreshQueueNotes();

			if (!agent) {

				return {
					content: [{ type: "text", text: `agent ${params.agent_id} is not running any more.` }],
					details: { agentId, error: `agent ${params.agent_id} is not running any more` },
					isError: true,
				};
			}

			onUpdate?.({
				content: [{ type: "text", text: `Stopping ${agent.label}\u2026` }],
				details: { label: agent.label, agentId },
			});
			try {
				const stopped = await registry.stopAndRemove(agentId);
				if (stopped) tree.remove(agentId, "stopped");
				if (!stopped) {

					const message = `agent ${params.agent_id} had already finished.`;
					return {
						content: [{ type: "text", text: message }],
						details: { agentId, label: agent.label, error: message },
						isError: true,
					};
				}
				return {
					content: [{ type: "text", text: `Stopped agent @${agentId}.` }],
					details: { agentId, label: agent.label },
				};
			} catch (err) {

				const message = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: message }],
					details: { agentId, label: agent.label, error: message },
					isError: true,
				};
			}
		},

		...stopView,
	});
}
