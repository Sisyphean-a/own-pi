/** RPC 原始事件到领域事件的解释层（纯函数）。 */

import type { WidgetResult } from "./ui/widget.ts";
import type { AgentMessage, RpcEvent } from "./protocol.ts";

export type AgentActivity =
	| { kind: "thinking"; text: string }
	| { kind: "text"; text: string }
	| { kind: "tool"; name: string; args: string; id?: string }
	| { kind: "throttled"; attempt: number; maxAttempts: number; delayMs: number; reason: string };

export type AgentEvent =
	| { type: "settled" }
	| { type: "thinking" }
	| { type: "tool_call"; activity: Extract<AgentActivity, { kind: "tool" }> }
	| { type: "text_delta"; delta: string }
	| { type: "throttled"; activity: Extract<AgentActivity, { kind: "throttled" }> }
	| { type: "agent_failed"; error: string }
	| { type: "agent_msg"; message: AgentMessage }
	| { type: "agent_tree"; event: AgentTreeEvent };

export const MSG_STATUS_KEY = "pi-subagent-msg";

export const TREE_STATUS_KEY = "pi-subagent-tree";

export type AgentTreeEvent =
	| {
			op: "add";
			id: string;
			label: string;
			startedAt: number;
			depth: number;
			status: "running" | "idle";

			parent?: string;
	  }
	| { op: "activity"; id: string; activity: AgentActivity }
	| { op: "remove"; id: string; status: WidgetResult };

function summarizeArgs(name: string, args: unknown): string {
	if (args && typeof args === "object") {
		const a = args as Record<string, unknown>;
		const key =
			name === "bash"
				? "command"
				: name === "read" || name === "write" || name === "edit"
					? "path"
					: name === "grep" || name === "find"
						? "pattern"
						: undefined;
		if (key && typeof a[key] === "string" && a[key]) return a[key];
		const json = JSON.stringify(a);
		if (json.length > 80) {

			return `${Array.from(json).slice(0, 80).join("")}\u2026`;
		}
		return json;
	}
	return "";
}

export function interpretEvent(raw: RpcEvent): AgentEvent[] {
	switch (raw.type) {
		case "agent_settled":
			return [{ type: "settled" }];
		case "auto_retry_start":
			return interpretRetryStart(raw);
		case "auto_retry_end":

			return [];
		case "message_update":
			return interpretMessageUpdate(raw);
		case "extension_ui_request":
			return interpretUiRequest(raw);
		case "agent_end":
			return interpretAgentEnd(raw);
		default:
			return [];
	}
}

function interpretRetryStart(raw: RpcEvent): AgentEvent[] {
	const attempt = raw.attempt;
	const maxAttempts = raw.maxAttempts;
	const delayMs = raw.delayMs;

	if (!isCount(attempt) || !isCount(maxAttempts) || attempt > maxAttempts || !isNonNegativeNumber(delayMs)) {
		return [];
	}
	return [
		{
			type: "throttled",
			activity: { kind: "throttled", attempt, maxAttempts, delayMs, reason: firstLine(raw.errorMessage) },
		},
	];
}

function interpretMessageUpdate(raw: RpcEvent): AgentEvent[] {
	const ae = raw.assistantMessageEvent as
		| { type?: string; delta?: unknown; toolCall?: { name?: unknown; arguments?: unknown; id?: unknown } }
		| undefined;
	if (ae?.type === "text_delta" && typeof ae.delta === "string") {
		return [{ type: "text_delta", delta: ae.delta }];
	}
	if (ae?.type === "thinking_delta") {
		return [{ type: "thinking" }];
	}
	if (ae?.type === "toolcall_end" && typeof ae.toolCall?.name === "string") {
		const activity: Extract<AgentActivity, { kind: "tool" }> = {
			kind: "tool",
			name: ae.toolCall.name,
			args: summarizeArgs(ae.toolCall.name, ae.toolCall.arguments),
		};
		if (typeof ae.toolCall.id === "string") activity.id = ae.toolCall.id;
		return [{ type: "tool_call", activity }];
	}
	return [];
}

function interpretUiRequest(raw: RpcEvent): AgentEvent[] {

	if (typeof raw.statusText !== "string") return [];
	if (raw.method !== "setStatus") return [];
	if (raw.statusKey === MSG_STATUS_KEY) return interpretMsgStatus(raw.statusText);
	if (raw.statusKey === TREE_STATUS_KEY) return interpretTreeStatus(raw.statusText);
	return [];
}

function interpretMsgStatus(statusText: string): AgentEvent[] {
	try {
		const parsed = JSON.parse(statusText) as { to?: unknown; from?: unknown; message?: unknown };
		if (typeof parsed.to === "string" && typeof parsed.message === "string") {
			return [
				{
					type: "agent_msg",
					message: {
						to: parsed.to,
						from: typeof parsed.from === "string" ? parsed.from : "",
						message: parsed.message,
					},
				},
			];
		}
	} catch {

	}
	return [];
}

function interpretTreeStatus(statusText: string): AgentEvent[] {
	try {
		const event = parseTreeEvent(JSON.parse(statusText));
		return event ? [{ type: "agent_tree", event }] : [];
	} catch {
		return [];
	}
}

function interpretAgentEnd(raw: RpcEvent): AgentEvent[] {

	if (raw.willRetry === true) return [];
	const messages = raw.messages as Array<{ role?: string; stopReason?: string; errorMessage?: unknown }> | undefined;
	if (!Array.isArray(messages)) return [];
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m?.role === "assistant" && m.stopReason === "error") {
			return [
				{
					type: "agent_failed",
					error: typeof m.errorMessage === "string" && m.errorMessage ? m.errorMessage : "Agent model API error",
				},
			];
		}
	}
	return [];
}

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonNegativeNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function firstLine(text: unknown, max = 40): string {
	const lines = typeof text === "string" ? text.split(/\r?\n/) : [];
	const line = lines.map((l) => l.trim()).find((l) => l) ?? "";

	const chars = Array.from(line);
	return chars.length > max ? `${chars.slice(0, max - 1).join("")}\u2026` : line;
}

function parseTreeEvent(value: unknown): AgentTreeEvent | undefined {
	if (!value || typeof value !== "object") return undefined;
	const v = value as Record<string, unknown>;
	if (typeof v.id !== "string" || !v.id) return undefined;
	switch (v.op) {
		case "add":
			if (typeof v.label !== "string" || typeof v.startedAt !== "number" || typeof v.depth !== "number") {
				return undefined;
			}
			if (v.status !== "running" && v.status !== "idle") return undefined;
			return {
				op: "add",
				id: v.id,
				label: v.label,
				startedAt: v.startedAt,
				depth: v.depth,
				status: v.status,

				...(typeof v.parent === "string" && v.parent ? { parent: v.parent } : {}),
			};
		case "activity":
			return isActivity(v.activity) ? { op: "activity", id: v.id, activity: v.activity } : undefined;
		case "remove":
			if (v.status !== "done" && v.status !== "failed" && v.status !== "stopped") return undefined;
			return { op: "remove", id: v.id, status: v.status as WidgetResult };
		default:
			return undefined;
	}
}

function isActivity(value: unknown): value is AgentActivity {
	if (!value || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	if (v.kind === "thinking" || v.kind === "text") return typeof v.text === "string";
	if (v.kind === "tool") return typeof v.name === "string" && typeof v.args === "string";

	if (v.kind === "throttled") {
		return (
			isCount(v.attempt) &&
			isCount(v.maxAttempts) &&
			v.attempt <= v.maxAttempts &&
			isNonNegativeNumber(v.delayMs) &&
			typeof v.reason === "string"
		);
	}
	return false;
}
