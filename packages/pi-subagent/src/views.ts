/** 三个工具卡片的视图与参数摘要。 */

import { durationMeta } from "./ui/spinner.ts";
import { createToolView } from "./ui/view.ts";
import type { SubagentDetails } from "./types.ts";

export function atId(id: string): string {
	return id.startsWith("@") ? id : `@${id}`;
}

export function agentTitle(agentId: string, label: string): string {
	return `${atId(agentId)} — ${label}`;
}

export function titleFrom(ctx: { result?: { data?: unknown }; args?: unknown }, idKey: string): string {
	const data = (ctx.result?.data as ({ label?: string } & Record<string, unknown>) | undefined) ?? {};
	const args = ctx.args as Record<string, unknown> | undefined;
	const id = data[idKey] ?? args?.[idKey];
	const label = data.label;
	if (id && label) return agentTitle(String(id), label);
	return label ?? (id ? atId(String(id)) : "");
}

export function spawnVerb(resumed: boolean, tense: "ing" | "ed"): string {
	if (resumed) return tense === "ing" ? "Resuming" : "Resumed";
	return tense === "ing" ? "Starting" : "Started";
}

export const spawnView = createToolView<Record<string, unknown>, SubagentDetails>({
	name: "agent_spawn",
	title: (ctx) => {
		const d = ctx.result?.data;
		return String((ctx.args as { label?: unknown }).label ?? d?.label ?? d?.task ?? "");
	},
	tail: (ctx) => {
		if (ctx.status === "error") return "start failed";

		if (ctx.result?.data?.queued) return "queued";

		const resumed = Boolean((ctx.args as { resume?: unknown } | undefined)?.resume);
		if (ctx.status === "processing") {

			const d = ctx.result?.data;
			if (d?.events?.length) return "working\u2026";
			return `${spawnVerb(resumed, "ing").toLowerCase()}\u2026`;
		}

		return spawnVerb(resumed, "ed").toLowerCase();
	},
	meta: (ctx) => {
		const d = ctx.result?.data;
		const args = ctx.args as { model?: unknown; thinking?: unknown } | undefined;
		const parts: string[] = [];
		const model = d?.model ?? args?.model;
		if (model) parts.push(String(model));
		const thinking = d?.thinking ?? args?.thinking;
		if (thinking) parts.push(String(thinking));

		if (d?.startedAt != null) {
			const dur = durationMeta(ctx.status, d.startedAt, d.endedAt);
			if (dur) parts.push(dur);
		}
		return parts;
	},
	body: {
		rows: {
			of: (ctx) => {
				const d = ctx.result?.data;

				const events = d?.events ?? [];
				return d?.task ? [{ kind: "prompt", text: d.task }, ...events] : events;
			},
			rows: [
				{
					content: (_ctx, ev) => {
						const e = ev as { kind: string; name?: string; args?: string; text?: string };
						if (e.kind === "prompt") return { style: "muted", content: e.text ?? "" };
						if (e.kind === "thinking") return { style: "thinking", content: "Thinking..." };
						if (e.kind === "tool") return { style: "tool", content: `${e.name ?? ""}: ${e.args ?? ""}` };
						return { style: "text", content: e.text ?? "" };
					},
				},
			],
		},
	},

	footer: (ctx) => ctx.result?.data?.sessionPath,
});

export const stopView = createToolView<Record<string, unknown>, Record<string, unknown>>({
	name: "agent_stop",
	title: (ctx) => titleFrom(ctx, "agentId"),
	tail: (ctx) => {
		if (ctx.status === "error") return "stop failed";
		if (ctx.status === "processing") return "stopping\u2026";

		if ((ctx.result?.data as { canceled?: unknown } | undefined)?.canceled) return "cancelled";
		return "stopped";
	},
});

export const sendView = createToolView<Record<string, unknown>, Record<string, unknown>>({
	name: "agent_send",
	title: (ctx) => titleFrom(ctx, "to"),
	tail: (ctx) => {
		if (ctx.status === "error") return "failed";
		if (ctx.status === "processing") return "sending\u2026";

		if (ctx.result?.data?.submitted) return "submitted";
		if (ctx.result?.data?.queued) return "queued";
		return "delivered";
	},

	preview: "head",
	body: { text: (ctx) => (ctx.result?.data as { message?: string } | undefined)?.message ?? "" },
});
