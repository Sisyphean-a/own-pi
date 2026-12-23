import { describe, expect, it, vi } from "vitest";

import { registerCompactionHook } from "../src/hooks/compaction-hook.js";
import type { Runtime } from "../src/runtime.js";
import {
	compactionEntry,
	memoryDetails,
	observation,
	observationsDroppedEntry,
	observationsRecordedEntry,
	oldV2CompactionDetails,
	oldV2ObservationEntry,
	reflection,
	reflectionsRecordedEntry,
	textCustomMessage,
	type TestEntry,
} from "./fixtures/session.js";

function setup(args: { entries: TestEntry[]; observationsPoolMaxTokens?: number; compactHookInFlight?: boolean; showWorkerNotifications?: boolean }) {
	let handler: ((event: unknown, ctx: unknown) => Promise<unknown>) | undefined;
	const pi = {
		on: vi.fn((eventName: string, cb: typeof handler) => {
			expect(eventName).toBe("session_before_compact");
			handler = cb;
		}),
		appendEntry: vi.fn(),
	};
	const runtime = {
		config: {
			observationsPoolMaxTokens: args.observationsPoolMaxTokens ?? 20_000,
			showWorkerNotifications: args.showWorkerNotifications ?? true,
		},
		compactHookInFlight: args.compactHookInFlight ?? false,
		sessionEpoch: 0,
		activeObservation: undefined as Runtime["activeObservation"],
		resolveModel: vi.fn(() => {
			throw new Error("resolveModel must not be called");
		}),
		ensureConfig: vi.fn(),
	};
	registerCompactionHook(pi as any, runtime as any);
	if (!handler) throw new Error("compaction handler was not registered");
	const ctx = {
		cwd: "/tmp/project",
		hasUI: true,
		ui: { notify: vi.fn() },
		sessionManager: { getBranch: vi.fn(() => args.entries) },
	};
	const run = (firstKeptEntryId = args.entries.at(-1)?.id ?? "missing", options: { reason?: string; signal?: AbortSignal; customInstructions?: string } = {}) => handler!({
		preparation: { firstKeptEntryId, tokensBefore: 123 },
		branchEntries: args.entries,
		signal: new AbortController().signal,
		...options,
	}, ctx);
	return { pi, runtime, ctx, run };
}

describe("V3 compaction hook", () => {
	it.each([true, false])("关闭通知不改变重复压缩取消和原生交接：%s", async (compactHookInFlight) => {
		const run = setup({ entries: [textCustomMessage("raw-1", "旧事实"), textCustomMessage("raw-2", "保留内容")], showWorkerNotifications: false, compactHookInFlight });
		expect(await run.run("raw-2")).toEqual(compactHookInFlight ? { cancel: true } : undefined);
		expect(run.ctx.ui.notify).not.toHaveBeenCalled();
		expect(run.runtime.resolveModel).not.toHaveBeenCalled();
	});
	it("delegates to native compaction when there is no V3 memory", async () => {
		const entries = [textCustomMessage("raw-1", "aaaa")];
		const { run, runtime, pi } = setup({ entries });

		const result = await run("raw-1");

		expect(result).toBeUndefined();
		expect(runtime.resolveModel).not.toHaveBeenCalled();
		expect(pi.appendEntry).not.toHaveBeenCalled();
		expect(runtime.compactHookInFlight).toBe(false);
	});

	it("first compaction includes current observations and reflections", async () => {
		const obs1 = observation("aaaaaaaaaaaa", { sourceEntryIds: ["raw-1"], tokenCount: 10 });
		const ref1 = reflection("eeeeeeeeeeee", ["aaaaaaaaaaaa"]);
		const entries = [
			textCustomMessage("raw-1", "aaaa"),
			observationsRecordedEntry("om-aaaaaaaaaaaa", { observations: [obs1], coversUpToId: "raw-1" }),
			reflectionsRecordedEntry("om-eeeeeeeeeeee", { reflections: [ref1], coversUpToId: "raw-1" }),
		];
		const { run } = setup({ entries, observationsPoolMaxTokens: 100 });

		const result = await run("raw-1") as any;

		expect(result.compaction.details.fullFold).toBe(true);
		expect(result.compaction.details.observations.map((obs: any) => obs.id)).toEqual(["aaaaaaaaaaaa"]);
		expect(result.compaction.details.reflections).toEqual([ref1]);
		expect(result.compaction.summary).toContain("## 观察");
		expect(result.compaction.summary).toContain("## 反思");
	});

	it("always applies current reflections and drops without waiting for pool pressure", async () => {
		const obs1 = observation("aaaaaaaaaaaa", { tokenCount: 5 });
		const obs2 = observation("bbbbbbbbbbbb", { tokenCount: 5 });
		const ref1 = reflection("eeeeeeeeeeee", ["aaaaaaaaaaaa"]);
		const ref2 = reflection("ffffffffffff", ["bbbbbbbbbbbb"]);
		const entries = [
			textCustomMessage("raw-1", "aaaa"),
			observationsRecordedEntry("om-aaaaaaaaaaaa", { observations: [obs1], coversUpToId: "raw-1" }),
			reflectionsRecordedEntry("om-eeeeeeeeeeee", { reflections: [ref1], coversUpToId: "raw-1" }),
			compactionEntry("cmp-full", { firstKeptEntryId: "raw-1", details: memoryDetails({ fullFold: true, observations: [obs1], reflections: [ref1] }) }),
			textCustomMessage("raw-2", "bbbb"),
			observationsRecordedEntry("om-bbbbbbbbbbbb", { observations: [obs2], coversUpToId: "raw-2" }),
			reflectionsRecordedEntry("om-ffffffffffff", { reflections: [ref2], coversUpToId: "raw-2" }),
			observationsDroppedEntry("om-drop-2", { observationIds: ["aaaaaaaaaaaa"], coversUpToId: "raw-2" }),
		];
		const { run } = setup({ entries, observationsPoolMaxTokens: 100 });

		const result = await run("raw-2") as any;

		expect(result.compaction.details).toMatchObject({ type: "om.folded", version: 1, fullFold: true });
		expect(result.compaction.details.observations.map((obs: any) => obs.id)).toEqual(["bbbbbbbbbbbb"]);
		expect(result.compaction.details.reflections.map((ref: any) => ref.id)).toEqual(["eeeeeeeeeeee", "ffffffffffff"]);
		expect(result.compaction.summary).toContain("## 反思\n[eeeeeeeeeeee]");
		expect(result.compaction.summary).toContain("## 观察");
	});

	it("writes a full V3 projection when observation pool pressure reaches the threshold", async () => {
		const obs1 = observation("aaaaaaaaaaaa", { tokenCount: 80 });
		const obs2 = observation("bbbbbbbbbbbb", { tokenCount: 30 });
		const ref1 = reflection("eeeeeeeeeeee", ["aaaaaaaaaaaa"]);
		const ref2 = reflection("ffffffffffff", ["bbbbbbbbbbbb"]);
		const entries = [
			textCustomMessage("raw-1", "aaaa"),
			observationsRecordedEntry("om-aaaaaaaaaaaa", { observations: [obs1], coversUpToId: "raw-1" }),
			reflectionsRecordedEntry("om-eeeeeeeeeeee", { reflections: [ref1], coversUpToId: "raw-1" }),
			compactionEntry("cmp-full", { firstKeptEntryId: "raw-1", details: memoryDetails({ fullFold: true, observations: [obs1], reflections: [ref1] }) }),
			textCustomMessage("raw-2", "bbbb"),
			observationsRecordedEntry("om-bbbbbbbbbbbb", { observations: [obs2], coversUpToId: "raw-2" }),
			reflectionsRecordedEntry("om-ffffffffffff", { reflections: [ref2], coversUpToId: "raw-2" }),
			observationsDroppedEntry("om-drop-2", { observationIds: ["aaaaaaaaaaaa"], coversUpToId: "raw-2" }),
		];
		const { run } = setup({ entries, observationsPoolMaxTokens: 100 });

		const result = await run("raw-2") as any;

		expect(result.compaction.details.fullFold).toBe(true);
		expect(result.compaction.details.observations.map((obs: any) => obs.id)).toEqual(["bbbbbbbbbbbb"]);
		expect(result.compaction.details.reflections.map((ref: any) => ref.id)).toEqual(["eeeeeeeeeeee", "ffffffffffff"]);
	});

	it("delegates to native compaction when only old V2 memory exists", async () => {
		const entries = [
			textCustomMessage("raw-1", "aaaa"),
			oldV2ObservationEntry("v2-obs"),
			compactionEntry("cmp-v2", { firstKeptEntryId: "raw-1", details: oldV2CompactionDetails() }),
		];
		const { run } = setup({ entries });

		const result = await run("cmp-v2");

		expect(result).toBeUndefined();
	});

	it.each([
		{ reason: "manual", sourceEntryId: "raw-1" },
		{ reason: "overflow", sourceEntryId: "raw-1" },
		{ reason: "threshold", sourceEntryId: "raw-2" },
		{ reason: "threshold", sourceEntryId: "raw-1", sourceOffset: 10 },
		{ reason: "threshold", sourceEntryId: "raw-1", branchLeafId: "other-branch" },
		{ reason: "threshold", sourceEntryId: "raw-1", customInstructions: "保留错误信息" },
	])("压缩无需等待观察时直接交回 Pi：%j", async ({ sourceEntryId, sourceOffset = 0, branchLeafId = "raw-2", ...options }) => {
		const entries = [textCustomMessage("raw-1", "旧事实"), textCustomMessage("raw-2", "保留内容")];
		const { run, runtime, ctx } = setup({ entries });
		runtime.activeObservation = { branchLeafId, sourceEntryId, sourceOffset, committed: new Promise(() => {}) };

		await expect(run("raw-2", options)).resolves.toBeUndefined();
		expect(ctx.sessionManager.getBranch).not.toHaveBeenCalled();
		expect(runtime.resolveModel).not.toHaveBeenCalled();
	});

	it("等待超过两秒时交回 Pi，并允许后台观察继续", async () => {
		const entries = [textCustomMessage("raw-1", "旧事实"), textCustomMessage("raw-2", "保留内容")];
		const { run, runtime } = setup({ entries });
		const observer = new AbortController();
		runtime.activeObservation = { branchLeafId: "raw-2", sourceEntryId: "raw-1", sourceOffset: 0, committed: new Promise(() => {}), signal: observer.signal };
		const started = performance.now();
		await expect(run("raw-2", { reason: "threshold" })).resolves.toBeUndefined();

		expect(performance.now() - started).toBeGreaterThanOrEqual(1_950);
		expect(observer.signal.aborted).toBe(false);
	}, 3_000);

	it("等待后分支已变更时取消压缩，即使新分支有相同切点", async () => {
		const prefix = [textCustomMessage("raw-1", "旧事实"), textCustomMessage("raw-2", "保留内容")];
		const { run, runtime, ctx } = setup({ entries: [...prefix, textCustomMessage("old-leaf", "旧分支")] });
		runtime.activeObservation = { branchLeafId: "old-leaf", sourceEntryId: "raw-1", sourceOffset: 0, committed: Promise.resolve(true) };
		ctx.sessionManager.getBranch.mockReturnValue([...prefix, textCustomMessage("new-leaf", "新分支")]);

		await expect(run("raw-2", { reason: "threshold" })).resolves.toEqual({ cancel: true });
	});

	it("等待时取消压缩，立即结束且不读取会话", async () => {
		const entries = [textCustomMessage("raw-1", "旧事实"), textCustomMessage("raw-2", "保留内容")];
		const { run, runtime, ctx } = setup({ entries });
		runtime.activeObservation = { branchLeafId: "raw-2", sourceEntryId: "raw-1", sourceOffset: 0, committed: new Promise(() => {}) };
		const controller = new AbortController();

		const compaction = run("raw-2", { reason: "threshold", signal: controller.signal });
		controller.abort();

		await expect(compaction).resolves.toEqual({ cancel: true });
		expect(ctx.sessionManager.getBranch).not.toHaveBeenCalled();
		expect(runtime.compactHookInFlight).toBe(false);
	});

	it("cancels duplicate in-flight compaction and notifies the UI", async () => {
		const entries = [textCustomMessage("raw-1", "aaaa")];
		const { run, ctx } = setup({ entries, compactHookInFlight: true });

		await expect(run("raw-1")).resolves.toEqual({ cancel: true });
		expect(ctx.ui.notify).toHaveBeenCalledWith(
			"观察式记忆：已有压缩正在进行，取消重复请求",
			"warning",
		);
	});
});
