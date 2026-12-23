import { setTimeout as delay } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext, SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { diagnosticLog } from "../debug-log.js";
import type { Runtime } from "../runtime.js";
import { buildCompactionProjection, hasProcessedSourcePrefix, observationProcessingState, renderSummary, type Entry } from "../session-ledger/index.js";

const OBSERVER_WAIT_MS = 2_000;

async function waitForObservation(observation: NonNullable<Runtime["activeObservation"]>, signal: AbortSignal) {
	const timeout = new AbortController();
	const waitSignal = AbortSignal.any([signal, observation.signal ?? signal, timeout.signal]);
	try {
		return await Promise.race([
			observation.committed.then(
				(committed) => committed ? "committed" as const : "cancelled" as const,
				// 后台整理负责记录原始错误，压缩可以立即交回 Pi。
				() => "failed" as const,
			),
			delay(OBSERVER_WAIT_MS, "timeout" as const, { signal: waitSignal }).catch(() => "cancelled" as const),
		]);
	} finally {
		timeout.abort();
	}
}

export function registerCompactionHook(pi: ExtensionAPI, runtime: Runtime): void {
	pi.on("session_before_compact", async (event: SessionBeforeCompactEvent, ctx: ExtensionContext) => {
		runtime.ensureConfig(ctx.cwd);
		if (runtime.compactHookInFlight) {
			if (runtime.config.showWorkerNotifications && ctx.hasUI) ctx.ui.notify("观察式记忆：已有压缩正在进行，取消重复请求", "warning");
			return { cancel: true };
		}
		const epoch = runtime.sessionEpoch;
		runtime.compactHookInFlight = true;
		let waited: { outcome: Awaited<ReturnType<typeof waitForObservation>>; waitedMs: number } | undefined;
		let usedMemory = false;
		try {
			const snapshot = event.branchEntries as Entry[];
			let entries = snapshot;
			const { firstKeptEntryId, tokensBefore } = event.preparation;
			let covered = !event.customInstructions && hasProcessedSourcePrefix(entries, firstKeptEntryId);
			const observation = runtime.activeObservation;
			if (!covered && !event.customInstructions && event.reason === "threshold" && observation && !observation.signal?.aborted) {
				const { nextEntryIndex, startOffset } = observationProcessingState(snapshot);
				const boundary = snapshot.findIndex((entry) => entry.id === firstKeptEntryId);
				if (nextEntryIndex >= 0 && nextEntryIndex < boundary
					&& snapshot[nextEntryIndex].id === observation.sourceEntryId && startOffset === observation.sourceOffset
					&& snapshot.some((entry) => entry.id === observation.branchLeafId)) {
					const started = performance.now();
					const outcome = await waitForObservation(observation, event.signal);
					waited = { outcome, waitedMs: Math.round(performance.now() - started) };
					if (event.signal.aborted || runtime.sessionEpoch !== epoch) return { cancel: true };
					// Pi 的压缩快照早于观察回执。只从同一分支重读账本，并复核原切点。
					entries = ctx.sessionManager.getBranch() as Entry[];
					if (!snapshot.every((entry, index) => entries[index]?.id === entry.id)) return { cancel: true };
					covered = outcome === "committed" && hasProcessedSourcePrefix(entries, firstKeptEntryId);
				}
			}
			if (!covered) {
				if (runtime.config.showWorkerNotifications && ctx.hasUI) ctx.ui.notify("观察式记忆：本次交由 Pi 原生压缩（指定了摘要重点或存在未处理历史）", "info");
				return;
			}
			const projection = buildCompactionProjection(entries, firstKeptEntryId);
			const summary = renderSummary(projection.reflections, projection.observations);
			if (!summary) return;
			usedMemory = true;
			return { compaction: { summary, firstKeptEntryId, tokensBefore, details: projection.details } };
		} finally {
			if (runtime.sessionEpoch === epoch) runtime.compactHookInFlight = false;
			if (waited) diagnosticLog("compaction.observer_wait", { ...waited, usedMemory });
		}
	});
}
