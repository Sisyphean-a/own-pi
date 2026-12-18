/** Pi 生命周期事件注册与通知卡片渲染注册。 */

import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { reconcileReports } from "./completion.ts";
import {
	REDELIVERY_DELAY_MS,
	SHUTDOWN_BILL_TIMEOUT_MS,
	SHUTDOWN_BILL_WAIT_MS,
} from "./environment.ts";
import { scheduleOrphanFallback } from "./extension-state.ts";
import { NOTIFICATION_CUSTOM_TYPE } from "./notification.ts";
import { pumpQueue } from "./queue.ts";
import { renderNotification } from "./render.ts";
import { shared, type StatusSink, type SubagentState } from "./state.ts";
import { captureUi } from "./surfaces.ts";
import { startUsageScan, stopUsageScan } from "./usage-scan.ts";

export function registerToolResultGuard(pi: ExtensionAPI): void {

	pi.on("tool_result", async (event) => {
		if (event.toolName !== "agent_spawn" && event.toolName !== "agent_stop" && event.toolName !== "agent_send") {
			return undefined;
		}
		const details = event.details as { error?: unknown } | undefined;
		if (!details || details.error === undefined) return undefined;
		return { isError: true };
	});
}

export function registerNotificationRenderer(pi: ExtensionAPI): void {
	pi.registerMessageRenderer(NOTIFICATION_CUSTOM_TYPE, renderNotification);
}

export function registerSessionEvents(pi: ExtensionAPI, s: SubagentState): void {
	const registry = s.registry;

	pi.registerMessageRenderer(NOTIFICATION_CUSTOM_TYPE, renderNotification);

	pi.on("message_end", async (event) => {
		shared().pending?.settle(event.message);
	});

	pi.on("agent_settled", async () => {
		const settledAt = Date.now();
		const gen = shared().convGen;

		setTimeout(() => {

			if (shared().convGen !== gen) return;
			reconcileReports(settledAt);
		}, REDELIVERY_DELAY_MS);
	});

	pi.on("session_start", async (event, ctx) => {

		captureUi(ctx);

		shared().transcript = ctx.sessionManager;

		startUsageScan();
		if (event.reason !== "reload") return;
		const s = shared();
		s.adopted = true;
		s.pi = pi;
		s.ui = ctx.ui as StatusSink;

		const ui = ctx.mode === "tui" ? (ctx.ui as ExtensionUIContext) : undefined;
		s.widget?.rebind(ui);
		s.pending?.rebind(ui);

		while (s.deferred.length > 0) {
			const job = s.deferred.shift();
			if (!job) break;
			try {
				await job();
			} catch {

			}
		}

		pumpQueue();
	});

	pi.on("session_shutdown", async (event) => {

		stopUsageScan();

		if (event.reason === "reload") {
			const s = shared();
			s.pi = null;
			s.adopted = false;
			s.ui = undefined;
			s.transcript = undefined;
			s.widget?.rebind(undefined);
			s.pending?.rebind(undefined);
			s.detachGen++;
			scheduleOrphanFallback(s, s.detachGen);
			return;
		}

		const survivors = registry.survivors();
		if (survivors.length > 0) {
			pi.sendMessage(
				{
					customType: "subagent-session-end",
					content: `These agents ended with the session and are no longer addressable: ${survivors.join(", ")}.`,
					display: false,
				},
				{ triggerTurn: false },
			);
		}

		const s = shared();

		s.queue.clear();

		const handle = s.pi;
		s.ended = true;
		s.pi = null;
		s.transcript = undefined;

		s.convGen++;

		if (handle) {
			const running = registry.tracked();
			const bills = Promise.all(
				running.map((a) => (a.accountUsage?.(handle, SHUTDOWN_BILL_TIMEOUT_MS) ?? Promise.resolve()).catch(() => {})),
			);

			let timer: NodeJS.Timeout | undefined;
			await Promise.race([
				bills,
				new Promise((resolve) => {
					timer = setTimeout(resolve, SHUTDOWN_BILL_WAIT_MS);
				}),
			]);
			clearTimeout(timer);
		}

		await registry.shutdown();

		shared().liveTree.clear();
		shared().pending?.dispose();
	});
}
