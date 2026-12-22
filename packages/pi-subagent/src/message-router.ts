/** 树内消息路由：子代理出站消息与子→父入站消息。 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { notStartedError } from "./copy.ts";
import { MSG_STATUS_KEY } from "./event-interpret.ts";
import { formatFrom, type AgentMessage } from "./protocol.ts";
import { pumpQueue, refreshQueueNotes } from "./queue.ts";
import type { AgentRegistry } from "./registry.ts";
import { shared } from "./state.ts";

export async function handleMessage(
	pi: ExtensionAPI,
	registry: AgentRegistry,
	msg: AgentMessage,
	outbound: boolean,
): Promise<{ ok: boolean; verb?: "delivered" | "queued" | "submitted"; ahead?: number; error?: string }> {

	if (msg.to !== "@parent") {
		const queuedId = msg.to.startsWith("@") ? msg.to.slice(1) : msg.to;
		if (registry.lookup(queuedId)?.status === "queued") {
			return { ok: false, error: notStartedError(queuedId) };
		}
	}
	// 入站 @parent 指的就是当前会话；只有主动上行才要求本进程有父代理。
	const d = !outbound && msg.to === "@parent" ? { kind: "parent" as const, message: msg } : registry.route(msg);
	switch (d.kind) {
		case "child": {

			const text = `${formatFrom(d.message.from)}${d.message.message}`;
			const target = registry.lookup(d.childId);

			if (target?.persistent && target.status === "completed") {
				const s = shared();
				const claim = s.queue.claim(registry.admitted());
				if (!claim) {

					const waiting = s.queue.find(d.childId);
					if (waiting?.kind === "wake") {
						waiting.message += `\n${text}`;
						return { ok: true, verb: "queued", ahead: s.queue.aheadOf(d.childId) };
					}
					const ahead = s.queue.enqueue({ kind: "wake", agentId: d.childId, message: text });
					registry.markQueued(d.childId);
					refreshQueueNotes();
					return { ok: true, verb: "queued", ahead };
				}
				try {
					const ok = await registry.deliver(d.childId, text);
					return ok ? { ok: true, verb: "delivered" } : { ok: false, error: `delivery to ${d.childId} failed` };
				} finally {
					s.queue.settle(claim);
					pumpQueue();
				}
			}
			const ok = await registry.deliver(d.childId, text);
			return ok ? { ok: true, verb: "delivered" } : { ok: false, error: `delivery to ${d.childId} failed` };
		}
		case "parent": {
			if (outbound) {

				const ui = shared().ui;
				if (!ui) return { ok: false, error: "父会话通信通道不可用" };
				ui.setStatus(MSG_STATUS_KEY, JSON.stringify(d.message));
				return { ok: true, verb: "submitted" };
			}

			pi.sendMessage(
				{
					customType: "subagent-message",
					content: `${formatFrom(d.message.from)}${d.message.message}`,
					display: true,
					details: { from: d.message.from, message: d.message.message },
				},
				{ deliverAs: "steer", triggerTurn: true },
			);
			return { ok: true, verb: "delivered" };
		}
		case "error": {
			if (!outbound && msg.from) {

				void registry.deliver(msg.from, `[pi-subagent] agent_send to ${msg.to} failed: ${d.reason}`);
			}
			return { ok: false, error: d.reason };
		}
	}
}

export function onChildMessage(msg: AgentMessage): void {
	const s = shared();
	if (s.ended) return;
	if (!s.pi) {
		s.deferred.push(() => onChildMessage(msg));
		return;
	}
	void handleMessage(s.pi, s.registry, msg, false);
}
