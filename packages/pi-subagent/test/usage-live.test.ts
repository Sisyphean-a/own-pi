import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentStatus } from "../src/agent-process.ts";
import extension, { scanRunningUsage, startUsageScan, stopUsageScan, sweepUsage } from "../src/index.ts";
import type { RegisteredAgent } from "../src/registry.ts";
import { clearState, readState, shared } from "../src/state.ts";
import { parseUsageSwitch, resetUsageSwitch, usageEnabled } from "../src/usage-accounting.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

function fakeAgent(
	agentId: string,
	status: AgentStatus | undefined,
	calls: string[],
	behaviour: "ok" | "reject" | "throw" | "none" = "ok",
): RegisteredAgent {
	const agent: RegisteredAgent = {
		agentId,
		label: agentId,
		stoppedByControl: false,
		stop: async () => {},
		...(status ? { status } : {}),
	};
	if (behaviour === "none") return agent;
	if (behaviour === "throw") {

		agent.accountUsage = (() => {
			calls.push(agentId);
			throw new Error("sync boom");
		}) as RegisteredAgent["accountUsage"];
		return agent;
	}
	agent.accountUsage = async () => {
		calls.push(agentId);
		if (behaviour === "reject") throw new Error("child is wedged");
	};
	return agent;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function host(): { pi: ExtensionAPI; fire: (event: string, payload?: unknown, ctx?: unknown) => Promise<void> } {
	const handlers = new Map<string, Handler[]>();
	const pi = {
		on: (event: string, handler: Handler): void => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		registerTool: (): void => {},
		registerMessageRenderer: (): void => {},
		sendMessage: (): void => {},
		getThinkingLevel: (): string => "off",
	} as unknown as ExtensionAPI;
	const fire = async (event: string, payload: unknown = {}, ctx: unknown = {}): Promise<void> => {
		for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
	};
	return { pi, fire };
}

function loadedHost(): ReturnType<typeof host> {
	const h = host();
	extension(h.pi);
	return h;
}

const startup = { reason: "startup" };

afterEach(() => {
	stopUsageScan();
	clearState();
	delete process.env.PI_SUBAGENT_USAGE;
});

describe("the sweep only bills agents that are spending", () => {
	it("asks the running ones and leaves finished, idle and unstarted ones alone", async () => {
		const calls: string[] = [];
		scanRunningUsage([
			fakeAgent("running", "running", calls),
			fakeAgent("idle", "completed", calls),
			fakeAgent("failed", "failed", calls),
			fakeAgent("stopped", "stopped", calls),
			fakeAgent("queued", "queued", calls),
			fakeAgent("unknown", undefined, calls),
			fakeAgent("noSeam", "running", calls, "none"),
		]);
		await settle();

		assert.deepEqual(calls, ["running"], "one read for the running agent, nothing for the rest");
	});

	it("never awaits a cycle, so a hung child cannot hold the timer", async () => {
		let release!: () => void;
		let settled = false;
		const stuck = fakeAgent("stuck", "running", []);
		stuck.accountUsage = () =>
			new Promise<void>((resolve) => {
				release = () => {
					settled = true;
					resolve();
				};
			});
		const calls: string[] = [];

		scanRunningUsage([stuck, fakeAgent("free", "running", calls)]);
		await settle();

		assert.deepEqual(calls, ["free"], "the sibling was billed while the first child is still thinking");
		assert.equal(settled, false, "the sweep returned without waiting for it");

		release();
		await settle();
		assert.equal(settled, true);
	});

	it("bounds each read and passes no sink (a sweep may skip a cycle, never a gate)", async () => {
		const seen: Array<{ sink: unknown; timeoutMs: number | undefined }> = [];
		const agent = fakeAgent("abe", "running", []);
		agent.accountUsage = async (sink, timeoutMs) => {
			seen.push({ sink, timeoutMs });
		};

		scanRunningUsage([agent]);
		await settle();

		assert.deepEqual(seen, [{ sink: undefined, timeoutMs: 2000 }]);
	});
});

describe("a failed bill costs only itself", () => {
	it("keeps billing the siblings, in this cycle and the next", async () => {
		const calls: string[] = [];
		const agents = [
			fakeAgent("rejects", "running", calls, "reject"),
			fakeAgent("throws", "running", calls, "throw"),
			fakeAgent("first", "running", calls),
			fakeAgent("second", "running", calls),
		];

		scanRunningUsage(agents);
		await settle();
		scanRunningUsage(agents);
		await settle();

		assert.deepEqual(calls, ["rejects", "throws", "first", "second", "rejects", "throws", "first", "second"]);
	});
});

describe("the guards a cycle re-reads", () => {
	it("bills nothing once the conversation has ended", async () => {
		loadedHost();
		const calls: string[] = [];
		shared().registry.register(fakeAgent("abe", "running", calls), "running");

		sweepUsage();
		await settle();
		assert.deepEqual(calls, ["abe"], "a live conversation is swept");

		shared().ended = true;
		calls.length = 0;
		sweepUsage();
		await settle();
		assert.deepEqual(calls, [], "no read into a conversation that is over");
	});

	it("bills nothing while no instance owns the handle (the reload gap)", async () => {
		loadedHost();
		const calls: string[] = [];
		shared().registry.register(fakeAgent("abe", "running", calls), "running");
		shared().pi = null;

		sweepUsage();
		await settle();

		assert.deepEqual(calls, []);
	});
});

describe("the sweep timer", () => {
	it("does not arm at all when accounting is off", () => {
		loadedHost();
		process.env.PI_SUBAGENT_USAGE = "off";

		startUsageScan();

		assert.equal(readState()?.usageScan, undefined, "off means off: no timer, so no read and no record");
	});

	it("fires on its period", async () => {
		loadedHost();
		const calls: string[] = [];
		shared().registry.register(fakeAgent("swept", "running", calls));

		const armed = new Map<unknown, () => void>();
		const realSet = globalThis.setInterval;
		const realClear = globalThis.clearInterval;

		globalThis.setInterval = ((fn: () => void) => {
			armed.set(fn, fn);

			return { unref: () => {} } as unknown as NodeJS.Timeout;
		}) as unknown as typeof setInterval;
		globalThis.clearInterval = (() => {}) as typeof clearInterval;
		try {
			startUsageScan();
			assert.equal(armed.size, 1, "armed with one sweep");

			for (const fire of armed.values()) fire();
			await settle();
			assert.deepEqual(calls, ["swept"], "a tick is what reaches the agent");
		} finally {
			globalThis.setInterval = realSet;
			globalThis.clearInterval = realClear;
		}
	});

	it("does nothing at all when no state exists (driven outside the extension)", () => {
		clearState();
		assert.doesNotThrow(() => sweepUsage());
	});

	it("cannot keep the process alive", () => {
		loadedHost();
		startUsageScan();
		const timer = readState()?.usageScan;
		assert.ok(timer, "the sweep is armed");
		assert.equal(timer.hasRef(), false, "bookkeeping must never hold the exit");
	});

	it("is armed once per conversation, however often a session starts", async () => {
		const a = host();
		extension(a.pi);
		await a.fire("session_start", startup);
		const first = readState()?.usageScan;
		assert.ok(first);

		await a.fire("session_start", startup);
		assert.equal(readState()?.usageScan, first, "a second start reuses the running sweep");
	});

	it("is cleared by session_shutdown, so the successor arms its own", async () => {
		const a = host();
		extension(a.pi);
		await a.fire("session_start", startup);
		const departed = readState()?.usageScan;
		assert.ok(departed);

		await a.fire("session_shutdown", { reason: "reload" });
		assert.equal(readState()?.usageScan, undefined, "the departing instance lets go of the timer");

		const b = host();
		extension(b.pi);
		await b.fire("session_start", { reason: "reload" }, { mode: "tui", ui: {} });
		const successor = readState()?.usageScan;

		assert.ok(successor, "the successor has a sweep");
		assert.notEqual(successor, departed, "a cleared timer is not resurrected");
	});

	it("a second module instance does not arm a second sweep", async () => {
		const stateUrl = new URL("../src/state.ts", import.meta.url).href;
		const indexUrl = new URL("../src/index.ts", import.meta.url).href;

		const a = host();
		extension(a.pi);
		await a.fire("session_start", startup);
		const armed = readState()?.usageScan;
		assert.ok(armed);

		const freshState = (await import(`${stateUrl}?fresh=1`)) as typeof import("../src/state.ts");
		const fresh = (await import(`${indexUrl}?fresh=1`)) as typeof import("../src/index.ts");
		assert.equal(freshState.readState(), readState(), "one parked state, two module instances");

		const b = host();
		fresh.default(b.pi);
		await b.fire("session_start", { reason: "reload" }, { mode: "tui", ui: {} });

		assert.equal(readState()?.usageScan, armed, "the successor adopted the running sweep instead of adding one");
	});
});

describe("PI_SUBAGENT_USAGE parsing", () => {
	it("only `off` turns the chain off, trimmed and case-insensitive", () => {
		for (const raw of ["off", "OFF", " Off ", "\toff\n"]) assert.equal(parseUsageSwitch(raw), false, raw);
	});

	it("unset, blank and everything else keep it on", () => {
		for (const raw of [undefined, "", "  ", "on", "true", "1", "false", "0", "of", "offf"]) {
			assert.equal(parseUsageSwitch(raw), true, String(raw));
		}
	});

	it("is resolved once, not on every call", () => {
		const before = process.env.PI_SUBAGENT_USAGE;
		try {
			process.env.PI_SUBAGENT_USAGE = "off";
			resetUsageSwitch();
			assert.equal(usageEnabled(), false);

			process.env.PI_SUBAGENT_USAGE = "on";
			assert.equal(usageEnabled(), false, "the resolved value stays put");
		} finally {
			if (before === undefined) delete process.env.PI_SUBAGENT_USAGE;
			else process.env.PI_SUBAGENT_USAGE = before;
			resetUsageSwitch();
		}
	});
});
