import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentCompletion } from "../src/agent-process.ts";
import { deliverNotification } from "../src/completion.ts";
import extension from "../src/index.ts";
import { NOTIFICATION_CUSTOM_TYPE, nextReportId, notifyCompletion } from "../src/notification.ts";
import { PendingReports } from "../src/pending.ts";
import type { RegisteredAgent } from "../src/registry.ts";
import { clearState, shared } from "../src/state.ts";

type SendCall = Parameters<ExtensionAPI["sendMessage"]>;

function capture(): { pi: ExtensionAPI; calls: SendCall[] } {
	const calls: SendCall[] = [];
	const pi = {
		sendMessage: (...args: SendCall) => {
			calls.push(args);
		},
	} as unknown as ExtensionAPI;
	return { pi, calls };
}

type Handler = (event: unknown, ctx: unknown) => unknown;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function wireHost(): {
	pi: ExtensionAPI;
	ui: { setWidget(key: string, value: unknown): void; setStatus(): void; requestRender(): void };
	sent: unknown[];
	widgets: () => string[];
	fire: (event: string, payload?: unknown, ctx?: unknown) => Promise<void>;

	sessionManager: { getEntries(): readonly unknown[] };

	reads: () => number;
	land: (index: number, opts?: { tell?: boolean }) => Promise<void>;
	start: (opts?: { transcript?: boolean }) => Promise<void>;
} {
	const handlers = new Map<string, Handler[]>();
	const sent: unknown[] = [];
	const entries: unknown[] = [];
	const widgets = new Map<string, unknown>();
	const ui = {
		setWidget: (key: string, value: unknown): void => {
			if (value === undefined) widgets.delete(key);
			else widgets.set(key, value);
		},
		setStatus: (): void => {},
		requestRender: (): void => {},
	};
	const pi = {
		on: (event: string, handler: Handler): void => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		registerTool: (): void => {},
		registerMessageRenderer: (): void => {},
		sendMessage: (message: unknown): void => {
			sent.push(message);
		},
		getThinkingLevel: (): string => "off",
	} as unknown as ExtensionAPI;
	let reads = 0;
	const sessionManager = {
		getEntries: () => {
			reads++;
			return entries;
		},
	};
	const fire = async (event: string, payload: unknown = {}, ctx: unknown = {}): Promise<void> => {
		for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
	};
	return {
		pi,
		ui,
		sent,
		widgets: () => [...widgets.keys()],
		fire,
		sessionManager,
		reads: () => reads,

		land: async (index, opts = {}) => {
			const message = sent[index] as { customType?: string; details?: unknown };

			if (opts.tell !== false) await fire("message_end", { message: { role: "custom", ...(sent[index] as object) } });
			entries.push({
				type: "custom_message",
				customType: message.customType,
				details: message.details,
			});
		},
		start: async (opts = {}) => {

			const context = { mode: "tui", ui, cwd: "/tmp", ...(opts.transcript === false ? {} : { sessionManager }) };
			await fire("session_start", { reason: "new" }, context);
		},
	};
}

const abe: RegisteredAgent = {
	agentId: "abe",
	label: "counter",
	stoppedByControl: false,
	stop: async () => {},
};

const done: AgentCompletion = {
	status: "completed",
	output: "bg done",
	stats: { tokens: 0, toolUses: 0, durationMs: 0 },
};

describe("notifyCompletion — how a report reaches the parent", () => {

	it("steers, so a waiting model still receives it", () => {
		const { pi, calls } = capture();
		notifyCompletion(pi, abe, done, "abe:1");

		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.[1]?.deliverAs, "steer");
		assert.equal(calls[0]?.[1]?.triggerTurn, true);
	});

	it("wears the type the renderer and the pending line both read", () => {
		const { pi, calls } = capture();
		notifyCompletion(pi, abe, done, "abe:1");

		assert.equal(calls[0]?.[0].customType, NOTIFICATION_CUSTOM_TYPE);
	});

	it("carries the report id where the transcript keeps it, and nowhere the model reads", () => {
		const { pi, calls } = capture();
		notifyCompletion(pi, abe, done, "abe:7");

		const message = calls[0]?.[0];
		assert.ok(message, "the report was handed to pi");
		assert.equal((message.details as { report_id?: string }).report_id, "abe:7");
		assert.doesNotMatch(String(message.content), /abe:7/, "the model does not need the id");
	});

	it("gives every delivery its own id (a resident agent reports again)", () => {
		const first = nextReportId("abe");
		const second = nextReportId("abe");
		assert.notEqual(first, second);
		assert.match(first, /^abe:/);
	});
});

describe("delivery — a report reaches the model exactly once", () => {
	afterEach(() => {
		clearState();
	});

	async function wired(): Promise<Awaited<ReturnType<typeof setup>>> {
		return setup();
	}

	async function setup(opts: { transcript?: boolean } = {}) {
		const h = wireHost();
		extension(h.pi);
		await h.start(opts);
		shared().pending = new PendingReports(h.ui as never);
		return h;
	}

	it("a landed card retires its queued report, so no turn re-sends it", async () => {
		const h = await wired();

		deliverNotification(abe, done);
		assert.equal(h.sent.length, 1, "the report is handed to pi");
		assert.equal(h.widgets().length, 1, "and shown as queued until its card lands");

		await h.land(0);
		assert.equal(h.widgets().length, 0, "the card landing takes the queued line with it");

		for (const turn of [1, 2]) {
			await h.fire("agent_settled");
			await sleep(700);
			assert.equal(h.sent.length, 1, `turn ${turn} ends: a delivered report is never delivered again`);
		}
	});

	it("a report the transcript has is never re-sent, even if no landing event reached us", async () => {
		const h = await wired();

		deliverNotification(abe, done);
		await h.land(0, { tell: false });
		assert.equal(h.widgets().length, 1, "nothing told the widget, so the line is still up");

		await h.fire("agent_settled");
		await sleep(700);

		assert.equal(h.sent.length, 1, "the transcript says it landed: not sent again");
		assert.equal(h.widgets().length, 0, "and the line catches up on its own");
	});

	it("sends nothing blind when there is no transcript to consult", async () => {
		const h = await setup({ transcript: false });

		deliverNotification(abe, done);
		await h.fire("agent_settled");
		await sleep(700);

		assert.equal(h.sent.length, 1, "no evidence, no re-send");
		assert.equal(h.widgets().length, 1, "and the line stays up rather than claim a delivery");
	});

	it("a retried report stops once the transcript proves the retry landed", async () => {
		const h = await wired();

		deliverNotification(abe, done);
		assert.equal(h.sent.length, 1);

		await h.fire("agent_settled");
		await sleep(700);
		assert.equal(h.sent.length, 2, "a report the transcript cannot account for is delivered again");
		assert.equal(h.widgets().length, 1, "the retry keeps the one queued line, not a second");

		await h.land(1, { tell: false });
		await h.fire("agent_settled");
		await sleep(700);

		assert.equal(h.sent.length, 2, "the turn after it sends nothing more");
		assert.equal(h.widgets().length, 0, "the line goes once the transcript has the report");
	});

	it("reads no transcript while nothing is waiting", async () => {
		const h = await wired();

		for (let turn = 0; turn < 3; turn++) {
			await h.fire("agent_settled");
			await sleep(700);
		}
		assert.equal(h.reads(), 0, "no report was ever queued, so there is nothing to reconcile");

		deliverNotification(abe, done);
		await h.land(0);
		await h.fire("agent_settled");
		await sleep(700);
		assert.equal(h.reads(), 0, "the landing already retired it — the settle has nothing to ask about");
	});
});
