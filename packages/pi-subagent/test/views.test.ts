import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { agentTitle, atId, sendView, spawnVerb, spawnView, stopView, titleFrom } from "../src/views.ts";

initTheme("dark");

test("atId adds @ exactly once", () => {
	assert.equal(atId("max"), "@max");

	assert.equal(atId("@max"), "@max");
	assert.equal(atId("@parent"), "@parent");
});

test("titleFrom never renders @@ (double-prefix regression)", () => {

	assert.equal(titleFrom({ result: { data: { to: "@parent", message: "hi" } }, args: {} }, "to"), "@parent");

	assert.equal(
		titleFrom({ result: { data: { to: "zoe", label: "Research schema" } }, args: {} }, "to"),
		"@zoe — Research schema",
	);

	assert.equal(titleFrom({ result: { data: { agentId: "max", error: "x" } }, args: {} }, "agentId"), "@max");
});

test("agentTitle: @id — label (widget rows and notification cards share it)", () => {
	assert.equal(agentTitle("max", "check CI"), "@max — check CI");
});

test("spawnVerb: resume words, and the plain ones unchanged", () => {
	assert.equal(spawnVerb(true, "ing"), "Resuming");
	assert.equal(spawnVerb(true, "ed"), "Resumed");
	assert.equal(spawnVerb(false, "ing"), "Starting");
	assert.equal(spawnVerb(false, "ed"), "Started");
});

const theme = new Proxy(
	{},
	{
		get:
			(_, key) =>
			(...args: string[]) =>
				key === "fg" || key === "bg"
					? `${args[1]}`
					: key === "bold"
						? `${args[0]}`
						: key === "italic"
							? `${args[0]}`
							: String(key),
	},
) as never;

const options = { expanded: false } as never;

const runtime = (over: Record<string, unknown> = {}): never =>
	({
		args: { label: "counter", prompt: "check CI" },
		state: {},
		toolCallId: "t1",
		invalidate: (): void => {},
		lastComponent: undefined,
		cwd: "/tmp",
		executionStarted: true,
		argsComplete: true,
		isPartial: false,
		expanded: false,
		showImages: false,
		isError: false,
		...over,
	}) as never;

const args = (resumed: boolean): never =>
	({ label: "counter", prompt: "ci", ...(resumed ? { resume: "/tmp/session.jsonl" } : {}) }) as never;

function processingHeader(resumed: boolean): string {
	const ctx = runtime({ args: args(resumed), isPartial: true, state: { startedAt: Date.now() } });
	const text = spawnView.renderCall(args(resumed), theme, ctx).render(120).join("\n");

	spawnView.renderResult({ details: { label: "counter" } } as never, options, theme, ctx);
	return text;
}

function settledHeader(resumed: boolean): string {
	const ctx = runtime({ args: args(resumed) });
	return spawnView
		.renderResult({ details: { label: "counter" } } as never, options, theme, ctx)
		.render(120)
		.join("\n");
}

test("a resume says resuming…, a fresh spawn still says starting…", () => {
	assert.match(processingHeader(true), /resuming\u2026/);
	assert.match(processingHeader(false), /starting\u2026/);
});

test("a settled resume says resumed, a fresh spawn still says started", () => {
	assert.match(settledHeader(true), /resumed/);
	assert.doesNotMatch(settledHeader(true), /started/);
	assert.match(settledHeader(false), /started/);
	assert.doesNotMatch(settledHeader(false), /resumed/);
});

test("a queued spawn says queued — not started (the quota made it wait)", () => {
	const ctx = runtime({ args: args(true) });
	const text = spawnView
		.renderResult({ details: { label: "counter", queued: true } } as never, options, theme, ctx)
		.render(120)
		.join("\n");
	assert.match(text, /queued/);
	assert.doesNotMatch(text, /resumed|started/);
});

test("a failure is still 'start failed' — the resume wording is about a good path", () => {
	const ctx = runtime({ args: args(true) });
	const text = spawnView
		.renderResult({ details: { label: "counter", error: "session not found" } } as never, options, theme, ctx)
		.render(120)
		.join("\n");
	assert.match(text, /start failed/);
});

test("a queued agent_send says queued — the message is waiting, not delivered", () => {
	const ctx = runtime({ args: { to: "@zoe", message: "hi" } });
	const text = sendView
		.renderResult(
			{ details: { to: "zoe", label: "research", message: "hi", queued: true } } as never,
			options,
			theme,
			ctx,
		)
		.render(120)
		.join("\n");
	assert.match(text, /queued/);
	assert.doesNotMatch(text, /delivered/);
});

test("a cancelled queued wake says cancelled — the agent itself was not stopped", () => {
	const ctx = runtime({ args: { agent_id: "@zoe" } });
	const render = (details: Record<string, unknown>): string =>
		stopView
			.renderResult({ details } as never, options, theme, ctx)
			.render(120)
			.join("\n");
	assert.match(render({ agentId: "zoe", label: "research", canceled: true }), /cancelled/);
	assert.doesNotMatch(render({ agentId: "zoe", label: "research", canceled: true }), /stopped/);

	assert.match(render({ agentId: "zoe", label: "research" }), /stopped/);
});
