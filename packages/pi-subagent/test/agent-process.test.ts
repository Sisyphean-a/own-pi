import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AgentProcess, type AgentProcessOptions } from "../src/agent-process.ts";
import type { AgentActivity } from "../src/event-interpret.ts";
import type { RpcClientOptions } from "../src/rpc-client.ts";
import { clearState, readState, writeState } from "../src/state.ts";
import { resetUsageSwitch } from "../src/usage-accounting.ts";

class FakeClient {
	commands: Array<{ type: string; message?: string }> = [];
	endInputCalls = 0;
	killCalls = 0;
	exitCode: number | null = null;
	isClosed = false;

	args: string[] = [];

	env: NodeJS.ProcessEnv | undefined;

	private onEvent?: (event: { type: string }) => void;
	private onExit?: () => void;
	private exitResolve!: (v: { code: number | null; signal: string | null }) => void;
	private exitPromise = new Promise<{ code: number | null; signal: string | null }>((r) => {
		this.exitResolve = r;
	});

	stats: { tokens: number; toolCalls: number } = { tokens: 100, toolCalls: 2 };

	entries: unknown[] = [];

	entriesFail = false;

	entriesGate: Promise<void> | null = null;

	stateGate: Promise<void> | null = null;

	timeouts: Array<{ type: string; timeoutMs: number | undefined }> = [];

	log: string[] = [];

	promptOk = true;

	lastText = "final answer";

	stderrText = "";

	sessionFile = "/tmp/fake.jsonl";
	sessionId = "sess-1";

	options: RpcClientOptions | undefined;

	constructor(options: RpcClientOptions) {
		this.options = options;
		this.onEvent = options.onEvent;
		this.onExit = options.onExit;
		this.args = options.args;
		this.env = options.env;
	}

	async sendCommand(command: { type: string; message?: string; since?: string }, timeoutMs?: number) {
		this.commands.push(command);
		this.timeouts.push({ type: command.type, timeoutMs });
		this.log.push(command.type);
		switch (command.type) {
			case "prompt":
				return this.promptOk
					? { type: "response", command: "prompt", success: true }
					: { type: "response", command: "prompt", success: false, error: "preflight failed" };
			case "get_state":
				if (this.stateGate) await this.stateGate;
				return {
					type: "response",
					command: "get_state",
					success: true,
					data: { sessionFile: this.sessionFile, sessionId: this.sessionId },
				};
			case "get_session_stats":
				return {
					type: "response",
					command: "get_session_stats",
					success: true,
					data: { tokens: { total: this.stats.tokens }, toolCalls: this.stats.toolCalls },
				};
			case "get_last_assistant_text":
				return {
					type: "response",
					command: "get_last_assistant_text",
					success: true,
					data: { text: this.lastText },
				};
			case "get_entries": {
				if (this.entriesGate) await this.entriesGate;
				if (this.entriesFail) {
					return { type: "response", command: "get_entries", success: false, error: "Entry not found: gone" };
				}

				const since = (command as { since?: string }).since;
				if (since === undefined) {
					return {
						type: "response",
						command: "get_entries",
						success: true,
						data: { entries: this.entries, leafId: null },
					};
				}
				const at = this.entries.findIndex((e) => (e as { id?: string }).id === since);
				if (at === -1) {
					return { type: "response", command: "get_entries", success: false, error: `Entry not found: ${since}` };
				}
				return {
					type: "response",
					command: "get_entries",
					success: true,
					data: { entries: this.entries.slice(at + 1), leafId: null },
				};
			}
			case "abort":
				return { type: "response", command: command.type, success: true };
			default:
				return { type: "response", command: command.type, success: true };
		}
	}

	emitSettled(): void {
		this.onEvent?.({ type: "agent_settled" });
	}

	emitEvent(event: {
		type: string;

		attempt?: number;
		maxAttempts?: number;
		delayMs?: number;
		errorMessage?: unknown;
		assistantMessageEvent?: {
			type: string;
			delta?: unknown;
			toolCall?: { id?: unknown; name?: unknown; arguments?: unknown };
		};
		messages?: Array<{ role?: string; stopReason?: string; errorMessage?: unknown; content?: unknown[] }>;

		method?: string;
		statusKey?: string;
		statusText?: string;
		message?: {
			content?: Array<{
				type?: string;
				text?: unknown;
				thinking?: unknown;
				name?: unknown;
				arguments?: unknown;
				id?: unknown;
			}>;
		};
	}): void {
		this.onEvent?.(event as never);
	}

	emitExit(code: number): void {
		this.exitCode = code;
		this.isClosed = true;
		this.onExit?.();
		this.exitResolve({ code, signal: null });
	}

	endInput(): void {
		this.endInputCalls++;
		this.log.push("endInput");
		this.emitExit(0);
	}

	kill(): void {
		this.killCalls++;
	}

	waitForExit(): Promise<{ code: number | null; signal: string | null }> {
		return this.exitPromise;
	}
}

function makeAgent(
	options: Partial<AgentProcessOptions> & { cwd: string },
	deps: { now?: () => number } = {},
): { agent: AgentProcess; fake: FakeClient; clientBuilds: () => number } {
	let fake!: FakeClient;
	let builds = 0;
	const agent = new AgentProcess(
		{ ...options, agentId: options.agentId ?? "a1", label: options.label ?? "test agent" },
		{
			createClient: (opts: RpcClientOptions) => {
				builds++;
				fake = new FakeClient(opts);
				return fake as never;
			},
			now: deps.now,
		},
	);
	return { agent, fake, clientBuilds: () => builds };
}

describe("AgentProcess — spawnAndSend", () => {
	it("moves to running and captures session info on prompt ack", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp", label: "my task" });
		const started = await agent.spawnAndSend("do it");
		assert.deepEqual(started, { ok: true });
		assert.equal(agent.status, "running");
		assert.equal(agent.sessionPath, "/tmp/fake.jsonl");
		assert.equal(agent.sessionId, "sess-1");
		assert.ok(agent.agentId.length > 0);

		assert.deepEqual(
			fake.commands.map((c) => c.type),
			["prompt", "get_state"],
		);
	});

	it("fails with the preflight error and stays failed", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		fake.promptOk = false;
		const started = await agent.spawnAndSend("do it");
		assert.deepEqual(started, { ok: false, error: "preflight failed" });
		assert.equal(agent.status, "failed");
	});

	it("passes model/tools/sessionDir through and sets --name when label is given", () => {
		const { fake } = makeAgent({
			cwd: "/tmp",
			model: "google/gemini-x",
			tools: ["read", "grep"],
			label: "explore",
			sessionDir: "/home/u/.pi/agent/subagent-sessions",
		});
		assert.deepEqual(fake.args, [
			"--model",
			"google/gemini-x",
			"--tools",
			"read,grep,agent_send,agent_stop,agent_spawn",
			"--name",
			"explore",
			"--session-dir",
			"/home/u/.pi/agent/subagent-sessions",
		]);
	});

	it("passes thinking level through as --thinking", () => {
		const { fake } = makeAgent({ cwd: "/tmp", model: "google/gemini-x", label: "explore", thinking: "high" });
		assert.deepEqual(fake.args, ["--model", "google/gemini-x", "--thinking", "high", "--name", "explore"]);
	});

	it("omits --thinking when no level is given (inherit main session)", () => {
		const { fake } = makeAgent({ cwd: "/tmp", model: "google/gemini-x", label: "explore" });
		assert.deepEqual(fake.args, ["--model", "google/gemini-x", "--name", "explore"]);
	});

	it("a stopped agent refuses to spawn: no child, no half-started state", async () => {

		const { agent, clientBuilds } = makeAgent({ cwd: "/tmp", deferClient: true });
		await agent.stop();
		assert.equal(agent.status, "stopped");

		assert.deepEqual(await agent.spawnAndSend("do it"), {
			ok: false,
			error: "agent was stopped before it started",
		});
		assert.equal(clientBuilds(), 0, "no child process was created");
		assert.equal(agent.status, "stopped", "and nothing resurrected it");

		await agent.accountUsage();
		assert.equal(clientBuilds(), 0);
	});

	it("a stop landing mid round trip wins over the late 'running'", async () => {

		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const idle: string[] = [];
		const { agent, fake } = makeAgent({ cwd: "/tmp", persistent: true, onIdle: (outcome) => idle.push(outcome) });
		fake.stateGate = gate;
		const spawning = agent.spawnAndSend("do it");
		await new Promise((r) => setTimeout(r, 0));
		await agent.stop();
		release();

		assert.deepEqual(await spawning, { ok: true }, "the prompt did reach the child");
		assert.equal(agent.status, "stopped");
		assert.equal(agent.stoppedByControl, true);
		fake.emitSettled();
		assert.deepEqual(idle, [], "a stopped agent is not an idle resident");
		assert.equal(agent.status, "stopped", "the late settle does not turn it into a completed turn");
		assert.equal((await agent.waitForCompletion()).status, "stopped");
	});
});

describe("AgentProcess — waitForCompletion", () => {
	it("completes after the first settle", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");

		const completionPromise = agent.waitForCompletion();
		fake.emitSettled();

		const completion = await completionPromise;
		assert.equal(completion.status, "completed");
		assert.equal(completion.output, "final answer");
		assert.equal(completion.stats.tokens, 100);
		assert.equal(completion.stats.toolUses, 2);
		assert.ok(completion.stats.durationMs >= 0);
		assert.equal(completion.sessionPath, "/tmp/fake.jsonl");
	});

	it("hard-stops a child that never settles after timeout", async () => {
		const { agent, fake } = makeAgent({
			cwd: "/tmp",
			timeoutMs: 30,
			abortSettleGraceMs: 20,
		});
		await agent.spawnAndSend("do it");

		const completionPromise = agent.waitForCompletion();

		const completion = await completionPromise;
		assert.equal(completion.status, "stopped");
		assert.ok(
			fake.commands.some((c) => c.type === "abort"),
			"abort was sent",
		);
		assert.equal(fake.endInputCalls, 1, "child was hard-stopped via stdin EOF");
		assert.equal(agent.stoppedByControl, false, "timeout escalation is not a user-controlled stop");

		assert.match(completion.output, /^final answer\n\nStopped: the 30ms timeout expired\./);
		assert.match(completion.output, /`resume`/);
	});

	it("does not hard-stop when the child settles within the abort grace window", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp", timeoutMs: 30, abortSettleGraceMs: 500 });
		await agent.spawnAndSend("do it");

		const completionPromise = agent.waitForCompletion();
		await new Promise((r) => setTimeout(r, 40));
		fake.emitSettled();

		const completion = await completionPromise;
		assert.equal(completion.status, "stopped");
		assert.equal(fake.endInputCalls, 0, "grace settle avoids the hard stop");

		assert.match(completion.output, /^final answer\n\nStopped: the 30ms timeout expired\./);
	});

	it("waits forever when no timeoutMs is given (no hidden deadline)", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");

		let resolved = false;
		const completionPromise = agent.waitForCompletion().then((c) => {
			resolved = true;
			return c;
		});
		await new Promise((r) => setTimeout(r, 120));
		assert.equal(resolved, false, "no deadline → no automatic stop");
		assert.ok(!fake.commands.some((c) => c.type === "abort"), "no abort was sent");

		fake.emitSettled();
		const completion = await completionPromise;
		assert.equal(completion.status, "completed");
	});

	it("marks failed when the child exits non-zero without settling", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");

		const completionPromise = agent.waitForCompletion();
		fake.emitExit(1);

		const completion = await completionPromise;
		assert.equal(completion.status, "failed");
	});

	it("surfaces captured stderr as the output when a failed child left no text", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		fake.lastText = "";
		fake.stderrText = "FATAL: bad API key";

		const completionPromise = agent.waitForCompletion();
		fake.emitExit(1);

		const completion = await completionPromise;
		assert.equal(completion.status, "failed");
		assert.match(completion.output, /^Failed: FATAL: bad API key\./);
		assert.match(completion.output, /`resume`/);
	});
});

describe("AgentProcess — onDelta", () => {
	it("streams text_delta events from message_update", async () => {
		const deltas: string[] = [];
		const { fake } = makeAgent({ cwd: "/tmp", onDelta: (d) => deltas.push(d) });

		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "Hello " },
		});
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "World" },
		});
		fake.emitEvent({ type: "agent_settled" });

		assert.deepEqual(deltas, ["Hello ", "World"]);
	});

	it("ignores non-delta message updates", async () => {
		const deltas: string[] = [];
		const { fake } = makeAgent({ cwd: "/tmp", onDelta: (d) => deltas.push(d) });
		fake.emitEvent({ type: "message_update", assistantMessageEvent: { type: "text_end" } });
		assert.deepEqual(deltas, []);
	});
});

describe("AgentProcess — agent API errors", () => {
	it("marks failed with the API error when agent_end reports stopReason error", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		fake.lastText = "";

		const completionPromise = agent.waitForCompletion();
		fake.emitEvent({
			type: "agent_end",
			messages: [
				{ role: "user", content: [{ type: "text", text: "hi" }] },
				{ role: "assistant", content: [], stopReason: "error", errorMessage: "429 Rate limited" },
			],
		});
		fake.emitSettled();

		const completion = await completionPromise;
		assert.equal(completion.status, "failed");
		assert.match(completion.output, /^Failed: 429 Rate limited\./);
		assert.match(completion.output, /`resume`/);
	});

	it("stays completed when agent_end has no error stop reason", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");

		const completionPromise = agent.waitForCompletion();
		fake.emitEvent({
			type: "agent_end",
			messages: [{ role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "end_turn" }],
		});
		fake.emitSettled();

		const completion = await completionPromise;
		assert.equal(completion.status, "completed");
	});
});

describe("AgentProcess — latest activity", () => {
	it("tracks streamed text as the latest activity", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "Found 5 files" },
		});
		assert.deepEqual(agent.getLatestActivity(), { kind: "text", text: "Found 5 files" });
	});

	it("tracks thinking while the agent is reasoning", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "thinking_delta", delta: "Let me analyze the structure" },
		});
		assert.deepEqual(agent.getLatestActivity(), { kind: "thinking", text: "" });
	});

	it("summarizes tool calls with the friendly argument key", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: {
				type: "toolcall_end",
				toolCall: { name: "bash", arguments: { command: "sleep 20" } },
			},
		});
		assert.deepEqual(agent.getLatestActivity(), { kind: "tool", name: "bash", args: "sleep 20" });
	});

	it("summarizes tool calls with JSON when no friendly key exists", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: {
				type: "toolcall_end",
				toolCall: { name: "custom_tool", arguments: { foo: 1 } },
			},
		});
		assert.deepEqual(agent.getLatestActivity(), { kind: "tool", name: "custom_tool", args: '{"foo":1}' });
	});

	it("returns undefined before any message_update", async () => {
		const { agent } = makeAgent({ cwd: "/tmp" });
		assert.equal(agent.getLatestActivity(), undefined);
	});

	it("shows a retry wait while pi is backing off, and drops it on the next real activity", () => {

		const events: Array<AgentActivity | undefined> = [];
		const { agent, fake } = makeAgent({ cwd: "/tmp", onActivityChange: (a) => events.push(a) });

		fake.emitEvent({
			type: "auto_retry_start",
			attempt: 2,
			maxAttempts: 3,
			delayMs: 4000,
			errorMessage: "429 Rate limited",
		});

		const throttled = { kind: "throttled", attempt: 2, maxAttempts: 3, delayMs: 4000, reason: "429 Rate limited" };
		assert.deepEqual(events, [throttled], "the widget row is told what it is waiting for");
		assert.deepEqual(agent.getLatestActivity(), throttled);

		assert.deepEqual(agent.getEvents(), []);

		fake.emitEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "back" } });
		assert.deepEqual(agent.getLatestActivity(), { kind: "text", text: "back" });
	});

	it("fires onActivityChange for thinking and tool transitions", async () => {
		const events: Array<AgentActivity | undefined> = [];
		const { fake } = makeAgent({ cwd: "/tmp", onActivityChange: (a) => events.push(a) });

		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "thinking_delta", delta: "analyzing…" },
		});
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "toolcall_end", toolCall: { name: "bash", arguments: { command: "ls" } } },
		});
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "done" },
		});

		assert.deepEqual(events, [
			{ kind: "thinking", text: "" },
			{ kind: "tool", name: "bash", args: "ls" },
		]);
	});

	it("records every tool call and collapses consecutive thinking", async () => {
		const events: Array<AgentActivity | undefined> = [];
		const { agent, fake } = makeAgent({ cwd: "/tmp", onActivityChange: (a) => events.push(a) });

		fake.emitEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "one" } });
		fake.emitEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "two" } });

		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "toolcall_end", toolCall: { name: "read", arguments: { path: "a.ts" } } },
		});
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "toolcall_end", toolCall: { name: "read", arguments: { path: "b.ts" } } },
		});

		assert.deepEqual(events, [
			{ kind: "thinking", text: "" },
			{ kind: "tool", name: "read", args: "a.ts" },
			{ kind: "tool", name: "read", args: "b.ts" },
		]);
		assert.deepEqual(
			agent.getEvents().map((e) => e.kind),
			["thinking", "tool", "tool"],
		);
	});

	it("accumulates thinking, tool, and text events in order", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		const starter = agent.spawnAndSend("prompt");
		fake.emitEvent({ type: "agent_settled" });
		await starter;

		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "thinking_delta", delta: "reasoning..." },
		});
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "toolcall_end", toolCall: { name: "bash", arguments: { command: "ls" } } },
		});
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "hello" },
		});
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: " world" },
		});

		assert.deepEqual(agent.getEvents(), [
			{ kind: "thinking" },
			{ kind: "tool", name: "bash", args: "ls" },
			{ kind: "text", text: "hello world" },
		]);
	});

	it("records each toolcall_end as its own tool event", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		const starter = agent.spawnAndSend("prompt");
		fake.emitEvent({ type: "agent_settled" });
		await starter;

		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: {
				type: "toolcall_end",
				toolCall: { id: "call_1", name: "bash", arguments: { command: "echo hi" } },
			},
		});
		fake.emitEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "x" } });
		fake.emitEvent({
			type: "message_update",
			assistantMessageEvent: {
				type: "toolcall_end",
				toolCall: { id: "call_2", name: "read", arguments: { path: "a.ts" } },
			},
		});
		fake.emitEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "y" } });

		assert.deepEqual(agent.getEvents(), [
			{ kind: "tool", name: "bash", args: "echo hi", id: "call_1" },
			{ kind: "text", text: "x" },
			{ kind: "tool", name: "read", args: "a.ts", id: "call_2" },
			{ kind: "text", text: "y" },
		]);
	});
});

describe("AgentProcess — persistent / in-tree messages", () => {
	it("persistent flags through to the process", () => {
		const { agent } = makeAgent({ cwd: "/tmp", persistent: true });
		assert.equal(agent.persistent, true);
		const { agent: plain } = makeAgent({ cwd: "/tmp" });
		assert.equal(plain.persistent, false);
	});

	it("sendMessage delivers a prompt with streamingBehavior steer (unified delivery)", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		const ok = await agent.sendMessage("[from ] focus on errors");
		assert.equal(ok, true);
		const last = fake.commands[fake.commands.length - 1];
		assert.equal(last?.type, "prompt");
		assert.equal((last as { streamingBehavior?: string })?.streamingBehavior, "steer");
		assert.equal((last as { message?: string })?.message, "[from ] focus on errors");
	});

	it("sendMessage returns false on a failed preflight", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		fake.promptOk = false;
		assert.equal(await agent.sendMessage("hi"), false);
	});

	it("sendMessage wakes an idle persistent agent back to running", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp", persistent: true });
		await agent.spawnAndSend("do it");
		const done = agent.waitForCompletion();
		fake.emitSettled();
		await done;
		assert.equal(agent.status, "completed");
		assert.equal(await agent.sendMessage("continue"), true);
		assert.equal(agent.status, "running");
	});

	it("a woken agent streams its follow-up output (issue #30: the widget excerpt must move)", async () => {
		const deltas: string[] = [];
		const { agent, fake } = makeAgent({ cwd: "/tmp", persistent: true, onDelta: (d) => deltas.push(d) });
		await agent.spawnAndSend("count to 3");
		const done = agent.waitForCompletion();
		fake.emitSettled();
		await done;

		await agent.sendMessage("count to 5");
		fake.emitEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "1 2 3" } });
		fake.emitEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: " 4 5" } });

		assert.deepEqual(deltas, ["1 2 3", " 4 5"], "唤醒轮的增量必须送出来");
		assert.deepEqual(agent.getLatestActivity(), { kind: "text", text: "1 2 3 4 5" }, "摘要要跟上，widget 才有内容");
	});

	it("a settle after wake returns the persistent agent to completed (idle)", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp", persistent: true });
		await agent.spawnAndSend("do it");
		const done = agent.waitForCompletion();
		fake.emitSettled();
		await done;
		await agent.sendMessage("continue");
		fake.emitSettled();
		assert.equal(agent.status, "completed");
	});

	it("onIdle fires with completed when a woken persistent agent settles", async () => {
		const outcomes: string[] = [];
		const { agent, fake } = makeAgent({ cwd: "/tmp", persistent: true, onIdle: (o) => outcomes.push(o) });
		await agent.spawnAndSend("do it");
		const done = agent.waitForCompletion();
		fake.emitSettled();
		await done;
		assert.deepEqual(outcomes, [], "no onIdle before a wake");
		await agent.sendMessage("continue");
		fake.emitSettled();
		assert.deepEqual(outcomes, ["completed"], "completed on a clean follow-up settle");
	});

	it("a failed follow-up reports failed — never disguised as idle", async () => {
		const outcomes: string[] = [];
		const { agent, fake } = makeAgent({ cwd: "/tmp", persistent: true, onIdle: (o) => outcomes.push(o) });
		await agent.spawnAndSend("do it");
		const done = agent.waitForCompletion();
		fake.emitSettled();
		await done;
		await agent.sendMessage("continue");

		fake.emitEvent({
			type: "agent_end",
			messages: [{ role: "assistant", stopReason: "error", errorMessage: "API boom" }],
		} as never);
		fake.emitSettled();
		assert.deepEqual(outcomes, ["failed"]);
		assert.equal(agent.status, "failed");
	});

	it("in-tree messages from the child fire onMessage", () => {
		const received: Array<{ to: string; from: string; message: string }> = [];
		const { fake } = makeAgent({ cwd: "/tmp", onMessage: (m) => received.push(m) });
		fake.emitEvent({
			type: "extension_ui_request",
			method: "setStatus",
			statusKey: "pi-subagent-msg",
			statusText: JSON.stringify({ to: "@parent", from: "a1", message: "need help" }),
		} as never);
		assert.deepEqual(received, [{ to: "@parent", from: "a1", message: "need help" }]);
	});

	it("identity env is passed to the child", () => {
		const { fake } = makeAgent({ cwd: "/tmp", env: { PI_SUBAGENT_AGENT_ID: "a1", PI_SUBAGENT_PARENT: "" } });
		assert.ok(fake.env);
		assert.equal(fake.env.PI_SUBAGENT_AGENT_ID, "a1");
	});
});

describe("AgentProcess — stop", () => {
	it("graceful stop flags stoppedByControl and ends stdin", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");

		await agent.stop();
		assert.equal(agent.status, "stopped");
		assert.equal(agent.stoppedByControl, true);
		assert.equal(fake.endInputCalls, 1);
	});

	it("interrupts a pending waitForCompletion with status stopped", async () => {
		const { agent } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");

		const completionPromise = agent.waitForCompletion();
		await agent.stop();

		const completion = await completionPromise;
		assert.equal(completion.status, "stopped");
	});
});

describe("AgentProcess — usage accounting", () => {

	let seq = 0;
	const settledTurn = () => ({
		id: `t${++seq}`,
		type: "message",
		message: { role: "assistant", provider: "p", model: "m" },
	});

	type Appended = { kind: string; provider: string; model: string; usage: unknown; note?: string };

	const spentTurn = () => ({
		id: `t${++seq}`,
		type: "message",
		message: {
			role: "assistant",
			provider: "p",
			model: "m",
			usage: {
				input: 10,
				output: 2,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 12,
				cost: { input: 0.01, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.02 },
			},
		},
	});

	const spend = (input: number) => ({
		id: `s${++seq}`,
		type: "message",
		message: {
			role: "assistant",
			provider: "p",
			model: "m",
			usage: {
				input,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: input,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		},
	});

	const sinkFor = (records: Appended[]) =>
		({
			appendUsage: (record: Appended): void => {
				records.push(record);
			},
		}) as never;

	it("gives the client a line cap big enough for a whole session", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");

		assert.equal(fake.options?.maxLineChars, 64 * 1024 * 1024);
	});

	it("drops a bill whose read outlived the conversation", async () => {
		const first = { appendUsage: (): void => void written.push("old") };
		const second = { appendUsage: (): void => void written.push("new") };
		const written: string[] = [];
		writeState({ ended: false, pi: first, convGen: 7 } as unknown as never);
		try {
			const { agent, fake } = makeAgent({ cwd: "/tmp" });
			await agent.spawnAndSend("do it");
			fake.entries = [spend(10)];

			let release!: () => void;
			fake.entriesGate = new Promise<void>((resolve) => {
				release = resolve;
			});
			const bill = agent.accountUsage();
			await new Promise((r) => setTimeout(r, 5));

			const state = readState();
			assert.ok(state);
			state.convGen = 8;
			state.pi = second as never;
			release();
			await bill;

			assert.deepEqual(written, [], "neither conversation gets the money");
		} finally {
			clearState();
		}
	});

	it("does not bill into a later conversation", async () => {
		writeState({ ended: false, pi: {} } as unknown as never);
		try {
			const { agent, fake } = makeAgent({ cwd: "/tmp" });
			await agent.spawnAndSend("do it");
			fake.entries = [spend(10)];

			const state = readState();
			assert.ok(state, "the fixture wrote a state for the spawn");
			state.convGen++;
			fake.log.length = 0;

			await agent.accountUsage();

			assert.deepEqual(fake.log, [], "no read for a conversation that is gone");
		} finally {
			clearState();
		}
	});

	it("reads the child's session when a turn ends", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		fake.entries = [settledTurn()];
		fake.log.length = 0;

		const completionPromise = agent.waitForCompletion();
		fake.emitSettled();
		await completionPromise;

		assert.ok(fake.log.includes("get_entries"), "the completion path bills what the turn spent");
	});

	it("reads the child before its stdin is closed (agent_stop)", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		fake.entries = [settledTurn()];
		fake.log.length = 0;

		await agent.stop();

		assert.deepEqual(fake.log, ["get_entries", "endInput"]);
	});

	it("still reads a terminal agent's session at stop (drain-held leftovers)", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		const completionPromise = agent.waitForCompletion();
		fake.emitSettled();
		await completionPromise;

		fake.entries = [settledTurn(), settledTurn()];
		fake.log.length = 0;
		await agent.stop();

		assert.deepEqual(fake.log, ["get_entries", "endInput"]);
	});

	it("reads the session's history when resuming (so it is not billed twice)", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp", resumeSessionPath: "/tmp/fake.jsonl" });
		fake.entries = [settledTurn(), settledTurn()];

		await agent.spawnAndSend("do it");

		assert.deepEqual(fake.log, ["prompt", "get_state", "get_entries"]);
	});

	it("does not read the session at spawn when the agent is fresh", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		assert.deepEqual(fake.log, ["prompt", "get_state"]);
	});

	describe("PI_SUBAGENT_USAGE", () => {
		const withSwitch = async (value: string, body: () => Promise<void>): Promise<void> => {
			const before = process.env.PI_SUBAGENT_USAGE;
			process.env.PI_SUBAGENT_USAGE = value;

			resetUsageSwitch();
			try {
				await body();
			} finally {
				if (before === undefined) delete process.env.PI_SUBAGENT_USAGE;
				else process.env.PI_SUBAGENT_USAGE = before;
				resetUsageSwitch();
			}
		};

		it("=off: the terminal bill reads nothing and writes nothing", async () => {
			await withSwitch("off", async () => {
				const { agent, fake } = makeAgent({ cwd: "/tmp" });
				await agent.spawnAndSend("do it");
				fake.entries = [spentTurn()];
				fake.log.length = 0;
				const records: Appended[] = [];

				await agent.accountUsage(sinkFor(records));
				assert.deepEqual(fake.log, [], "not even the RPC goes out");
				assert.deepEqual(records, [], "and nothing is appended to the parent");

				const done = agent.waitForCompletion();
				fake.emitSettled();
				await done;
				assert.deepEqual(
					fake.log.filter((c) => c === "get_entries"),
					[],
					"a finished turn is not read either",
				);
				assert.deepEqual(records, []);
			});
		});

		it("=off: a resumed spawn does not even read the baseline", async () => {
			await withSwitch(" off ", async () => {
				const { agent, fake } = makeAgent({ cwd: "/tmp", resumeSessionPath: "/tmp/fake.jsonl" });
				fake.entries = [settledTurn(), settledTurn()];

				await agent.spawnAndSend("do it");

				assert.deepEqual(fake.log, ["prompt", "get_state"]);
			});
		});

		it("an unreadable value is not `off` — billing stays on", async () => {

			await withSwitch("false", async () => {
				const { agent, fake } = makeAgent({ cwd: "/tmp" });
				await agent.spawnAndSend("do it");
				fake.entries = [spentTurn()];
				const records: Appended[] = [];

				await agent.accountUsage(sinkFor(records));

				assert.equal(records.length, 1, "only the documented spelling turns it off");
			});
		});
	});

	it("writes through an explicit sink (the handle shutdown still holds)", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		fake.entries = [spentTurn()];

		const records: Appended[] = [];
		await agent.accountUsage({
			appendUsage: (record: Appended): void => {
				records.push(record);
			},
		} as never);

		assert.equal(records.length, 1);
		assert.equal(records[0].provider, "p");
		assert.equal(records[0].model, "m");
	});

	it("passes its timeout to the RPC (a wedged child cannot hold the exit)", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		fake.entries = [spentTurn()];
		fake.timeouts.length = 0;

		await agent.accountUsage(undefined, 1500);

		assert.deepEqual(fake.timeouts, [{ type: "get_entries", timeoutMs: 1500 }]);
	});

	it("sends `since` for the second read and bills only what came after it", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		const first = spend(10);
		fake.entries = [first];

		const records: Appended[] = [];
		await agent.accountUsage(sinkFor(records));
		assert.equal(records.length, 1);
		assert.equal((records[0].usage as { input: number }).input, 10);

		fake.entries = [first, spend(7)];
		await agent.accountUsage(sinkFor(records));

		const reads = fake.commands.filter((c) => c.type === "get_entries") as Array<{ since?: string }>;
		assert.deepEqual(
			reads.map((c) => c.since),
			[undefined, (first as { id: string }).id],
			"the first read is whole, every later one starts at the cursor",
		);
		assert.equal(records.length, 2);
		assert.equal((records[1].usage as { input: number }).input, 7, "the history is not read again");
	});

	it("bounds an incremental read at 1.5s and leaves the first (whole) read at the default", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		const first = spend(10);
		fake.entries = [first];

		fake.timeouts.length = 0;
		await agent.accountUsage();
		fake.entries = [first, spend(7)];
		await agent.accountUsage();

		assert.deepEqual(fake.timeouts, [
			{ type: "get_entries", timeoutMs: undefined },
			{ type: "get_entries", timeoutMs: 1500 },
		]);
	});

	it("bills nothing when the same tail comes back twice", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		const [a, b] = [spend(10), spend(5)];
		fake.entries = [a, b];

		const records: Appended[] = [];
		await agent.accountUsage(sinkFor(records));
		assert.equal((records[0].usage as { input: number }).input, 15);

		await agent.accountUsage(sinkFor(records));
		assert.equal(records.length, 1, "the tail is not billed twice");
	});

	it("bills only what follows a cursor that sits mid-list", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");

		const [older, cursor] = [spend(1), spend(2)];
		fake.entries = [older, cursor];

		const records: Appended[] = [];
		await agent.accountUsage(sinkFor(records));
		assert.equal((records[0].usage as { input: number }).input, 3);

		fake.entries = [older, cursor, spend(7)];
		await agent.accountUsage(sinkFor(records));
		assert.equal(records.length, 2);
		assert.equal((records[1].usage as { input: number }).input, 7);
	});
	it("bills once when two terminal paths call it at the same time", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		const [a, b] = [spend(10), spend(5)];
		fake.entries = [a, b];

		const records: Appended[] = [];

		await Promise.all([agent.accountUsage(sinkFor(records)), agent.accountUsage(sinkFor(records))]);

		assert.equal(records.length, 1, "one tail, one bill");
		assert.equal((records[0].usage as { input: number }).input, 15);
		const reads = fake.commands.filter((c) => c.type === "get_entries") as Array<{ since?: string }>;
		assert.equal(reads.length, 2);
		assert.equal(reads[1].since, (b as { id: string }).id, "the second read starts where the first stopped");
	});

	it("bills nothing and keeps the cursor when an incremental read fails", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp" });
		await agent.spawnAndSend("do it");
		const first = spend(10);
		fake.entries = [first];

		const records: Appended[] = [];
		await agent.accountUsage(sinkFor(records));
		assert.equal(records.length, 1);

		fake.entries = [first, spend(7)];
		fake.entriesFail = true;
		await agent.accountUsage(sinkFor(records));
		assert.equal(records.length, 1, "a failed read bills nothing");

		fake.entriesFail = false;
		await agent.accountUsage(sinkFor(records));
		assert.equal(records.length, 2);
		assert.equal((records[1].usage as { input: number }).input, 7);
	});

	it("bills nothing for the whole run when the resume baseline cannot be read", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp", resumeSessionPath: "/tmp/fake.jsonl" });
		fake.entriesFail = true;
		fake.entries = [spend(300)];

		const started = await agent.spawnAndSend("do it");
		assert.deepEqual(started, { ok: true }, "a baseline failure is not a spawn failure");

		fake.entriesFail = false;
		fake.entries = [spend(300), spend(7)];
		const records: Appended[] = [];
		await agent.accountUsage(sinkFor(records));
		await agent.accountUsage(sinkFor(records));

		assert.equal(records.length, 0, "no baseline, no bill — the history would be counted twice");
	});

	it("gives the run up when the resume baseline times out", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp", resumeSessionPath: "/tmp/fake.jsonl" });
		fake.entries = [spend(300)];
		const original = fake.sendCommand.bind(fake);
		fake.sendCommand = async (command: { type: string; message?: string; since?: string }) => {
			if (command.type === "get_entries") throw new Error('RPC timeout waiting for "get_entries" response');
			return original(command);
		};

		await agent.spawnAndSend("do it");
		const records: Appended[] = [];
		await agent.accountUsage(sinkFor(records));
		assert.equal(records.length, 0);
	});

	it("does not read a dead conversation's child when it has no handle to write through", async () => {
		writeState({ ended: true, pi: null } as unknown as never);
		try {
			const { agent, fake } = makeAgent({ cwd: "/tmp" });
			await agent.spawnAndSend("do it");
			fake.entries = [spend(10)];
			fake.log.length = 0;

			await agent.accountUsage();

			assert.deepEqual(fake.log, [], "the exit path already billed this agent");
		} finally {
			clearState();
		}
	});

	it("still reads during a reload's detached window (no handle, not ended)", async () => {
		writeState({ ended: false, pi: null } as unknown as never);
		try {
			const { agent, fake } = makeAgent({ cwd: "/tmp" });
			await agent.spawnAndSend("do it");
			fake.entries = [spend(10)];
			fake.log.length = 0;

			await agent.accountUsage();

			assert.deepEqual(fake.log, ["get_entries"]);
		} finally {
			clearState();
		}
	});

	it("still reads with a caller-held sink, even when the conversation is over", async () => {
		writeState({ ended: true, pi: null } as unknown as never);
		try {
			const { agent, fake } = makeAgent({ cwd: "/tmp" });
			await agent.spawnAndSend("do it");
			fake.entries = [spend(10)];
			fake.log.length = 0;

			const records: Appended[] = [];
			await agent.accountUsage(sinkFor(records));

			assert.deepEqual(fake.log, ["get_entries"]);
			assert.equal(records.length, 1);
		} finally {
			clearState();
		}
	});
});

describe("AgentProcess — a queued agent has no child yet", () => {
	it("builds no client at construction, and nothing touches one before admission", async () => {
		const { agent, clientBuilds } = makeAgent({ cwd: "/tmp", deferClient: true });
		assert.equal(clientBuilds(), 0, "a waiting spawn must not cost a pi process");

		await agent.stop();
		assert.equal(agent.status, "stopped");
		assert.equal(agent.stoppedByControl, true);
		assert.equal(clientBuilds(), 0, "stop() does not conjure a client to signal");

		const other = makeAgent({ cwd: "/tmp", deferClient: true });
		assert.equal(await other.agent.sendMessage("hi"), false, "there is no child to steer yet");
		assert.equal(other.clientBuilds(), 0);
		await other.agent.accountUsage();
		assert.equal(other.clientBuilds(), 0);
	});

	it("builds the client on admission", async () => {
		const { agent, clientBuilds } = makeAgent({ cwd: "/tmp", deferClient: true });
		await agent.spawnAndSend("do it");
		assert.equal(clientBuilds(), 1, "admission is the moment the child exists");
	});

	it("starts its clock at admission, not at construction", async () => {
		const clock = { t: 1_000 };
		const { agent } = makeAgent({ cwd: "/tmp", deferClient: true }, { now: () => clock.t });

		clock.t = 61_000;
		await agent.spawnAndSend("do it");

		assert.equal(agent.startedAt, 61_000);
	});

	it("measures the timeoutMs deadline from admission, so queue time does not eat it", async () => {
		const { agent, fake } = makeAgent({ cwd: "/tmp", timeoutMs: 200, abortSettleGraceMs: 50 });
		await agent.spawnAndSend("do it");

		agent.startedAt = Date.now() - 1_000;

		const completionPromise = agent.waitForCompletion();

		await new Promise((r) => setTimeout(r, 30));
		fake.emitSettled();

		const completion = await completionPromise;
		assert.equal(completion.status, "stopped", "the deadline ran from admission");
		assert.ok(fake.commands.some((c) => c.type === "abort"));
	});
});
