import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentCompletion } from "../src/agent-process.ts";
import { createLiveTree } from "../src/live-tree.ts";
import { AgentRegistry, type RegisteredAgent, type WidgetSurface } from "../src/registry.ts";
import { finishWhenDrained } from "../src/spawn-session.ts";
import { createSubtreeDisplay } from "../src/tree-display.ts";

const completion = (status: AgentCompletion["status"] = "completed"): AgentCompletion => ({
	status,
	output: `${status} output`,
	stats: { tokens: 1, toolUses: 0, durationMs: 1 },
});

function fakeAgent(agentId: string, label: string) {
	const record = { agentId, label, stops: 0, idle: 0 };
	const agent: RegisteredAgent = {
		agentId,
		label,
		stoppedByControl: false,
		stop: async () => {
			record.stops++;
		},
	};
	return { agent, record };
}

interface Harness {
	live: ReturnType<typeof createLiveTree>;
	registry: AgentRegistry;

	widget: WidgetSurface | null;
	notified: string[];

	telemetry(fromAgent: string): (event: Parameters<ReturnType<typeof createSubtreeDisplay>["onTreeEvent"]>[0]) => void;
	settle(): Promise<void>;
}

function harness(opts: { tui: boolean }): Harness {
	const live = createLiveTree();
	const notified: string[] = [];

	const widget: WidgetSurface = {
		add: (agent) => {
			live.add(agent.agentId, "");
			if (!opts.tui) return;
			void agent;
		},
		remove: (agentId) => {
			live.remove(agentId);
			if (!opts.tui) return;
		},
		setStatus: () => {},
		dispose: () => {},
	};

	const registry = new AgentRegistry({
		notify: (agent) => {
			notified.push(agent.agentId);
		},
		getWidget: () => widget,
	});

	return {
		live,
		registry,
		widget: opts.tui ? widget : null,
		notified,

		telemetry: (_from: string) =>
			createSubtreeDisplay({
				hasParent: false,
				live,
				getWidget: () => undefined,
				forward: () => {},
			}).onTreeEvent,
		async settle() {
			for (let i = 0; i < 10; i++) await Promise.resolve();
		},
	};
}

describe("nested spawn lifecycle — the drain rule end to end", () => {
	for (const tui of [true, false]) {
		const mode = tui ? "TUI" : "no widget (rpc / headless)";

		it(`${mode}: a parent whose child is still running is held, not stopped`, async () => {
			const h = harness({ tui });
			const outer = fakeAgent("outer", "Outer");
			h.registry.register(outer.agent);

			h.telemetry("outer")({
				op: "add",
				id: "inner",
				label: "Inner",
				startedAt: 0,
				depth: 1,
				status: "running",
				parent: "outer",
			});
			assert.equal(h.live.hasLiveDescendants("outer"), true);

			const finishing = finishWhenDrained({
				agentId: "outer",
				live: h.live,
				onHeld: () => h.registry.markIdle("outer"),
				finish: () => h.registry.complete(outer.agent, completion()),
			});
			await h.settle();

			assert.equal(outer.record.stops, 0, "outer must not be stopped while inner runs");
			assert.deepEqual(h.notified, [], "outer must not report yet");
			assert.ok(h.registry.lookup("outer"), "outer stays addressable");

			h.telemetry("outer")({ op: "remove", id: "inner", status: "done" });
			await finishing;

			assert.equal(outer.record.stops, 1, "outer is stopped once the subtree is empty");
			assert.deepEqual(h.notified, ["outer"], "outer reports exactly once");
			assert.equal(h.registry.lookup("outer"), undefined, "outer leaves the registry");
		});

		it(`${mode}: a parent with no descendants finishes immediately`, async () => {
			const h = harness({ tui });
			const solo = fakeAgent("solo", "Solo");
			h.registry.register(solo.agent);

			await finishWhenDrained({
				agentId: "solo",
				live: h.live,
				onHeld: () => assert.fail("nothing to hold"),
				finish: () => h.registry.complete(solo.agent, completion()),
			});

			assert.equal(solo.record.stops, 1);
			assert.deepEqual(h.notified, ["solo"]);
		});

		it(`${mode}: descendants at any depth keep the parent held`, async () => {

			const h = harness({ tui });
			const a = fakeAgent("a", "A");
			h.registry.register(a.agent);
			h.telemetry("a")({ op: "add", id: "b", label: "B", startedAt: 0, depth: 1, status: "running", parent: "a" });
			h.telemetry("a")({ op: "add", id: "c", label: "C", startedAt: 0, depth: 2, status: "running", parent: "b" });

			const finishing = finishWhenDrained({
				agentId: "a",
				live: h.live,
				onHeld: () => h.registry.markIdle("a"),
				finish: () => h.registry.complete(a.agent, completion()),
			});
			await h.settle();
			assert.equal(a.record.stops, 0, "a grandchild still running holds A");

			h.telemetry("a")({ op: "remove", id: "c", status: "done" });
			await h.settle();
			assert.equal(a.record.stops, 0, "B is still alive, so A still waits");

			h.telemetry("a")({ op: "remove", id: "b", status: "done" });
			await finishing;
			assert.equal(a.record.stops, 1, "A is released only when the whole subtree is gone");
			assert.deepEqual(h.notified, ["a"]);
		});
	}
});
