/** agent_send 工具注册与执行。 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { queuedWakeResult, TOOL_COPY } from "../copy.ts";
import { MY_AGENT_ID } from "../environment.ts";
import { handleMessage } from "../message-router.ts";
import { SendParamsSchema, type SendParams } from "../schemas.ts";
import { shared, type SubagentState } from "../state.ts";
import { captureUi, ensurePending } from "../surfaces.ts";
import { atId, sendView } from "../views.ts";

export function registerSendTool(pi: ExtensionAPI, s: SubagentState): void {
	const registry = s.registry;

	pi.registerTool({
		name: "agent_send",
		label: "Send Message",
		description: TOOL_COPY.agent_send.description,
		promptSnippet: TOOL_COPY.agent_send.snippet,
		promptGuidelines: [...TOOL_COPY.agent_send.guidelines],
		parameters: SendParamsSchema,

		async execute(_toolCallId, raw, _signal, onUpdate, ctx) {
			captureUi(ctx);

			ensurePending(ctx);
			const params = raw as SendParams;
			const to = params.to?.trim();
			const message = params.message?.trim();

			const target = to ? (to === "@parent" ? to : to.replace(/^@/, "")) : to;
			if (!to) {
				return {
					content: [{ type: "text", text: "`to` is required." }],
					details: { error: "`to` is required." },
					isError: true,
				};
			}
			if (!message) {
				return {
					content: [{ type: "text", text: "`message` is required." }],
					details: { error: "`message` is required." },
					isError: true,
				};
			}

			onUpdate?.({
				content: [{ type: "text", text: `Sending to ${atId(target)}\u2026` }],
				details: { to: target },
			});
			const r = await handleMessage(pi, registry, { to: target, from: MY_AGENT_ID, message }, true);
			if (!r.ok) {
				return {
					content: [{ type: "text", text: r.error ?? "delivery failed" }],
					details: { to: target, error: r.error },
					isError: true,
				};
			}
			const details = {
				to: target,
				message,

				label: registry.lookup(target)?.label,
				agentId: registry.lookup(target)?.agentId,
			};
			if (r.verb === "submitted") {
				return {
					content: [{ type: "text", text: "已向 @parent 提交消息，未确认送达。" }],
					details: { ...details, submitted: true },
				};
			}
			if (r.verb === "queued") {

				return {
					content: [{ type: "text", text: queuedWakeResult(target, r.ahead ?? 0) }],
					details: { ...details, queued: true },
				};
			}
			return {
				content: [{ type: "text", text: `${r.verb} to ${atId(target)}.` }],
				details,
			};
		},

		...sendView,
	});
}
