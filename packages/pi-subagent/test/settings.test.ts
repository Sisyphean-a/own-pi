import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ExtensionAPI, ModelRegistry } from "@earendil-works/pi-coding-agent";
import extension from "../src/index.ts";
import { loadSubagentSettings, SUBAGENT_SETTINGS_KEY } from "../src/settings.ts";
import { clearState } from "../src/state.ts";

const tempRoots: string[] = [];

function tempDir(prefix: string): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	tempRoots.push(dir);
	return dir;
}

function writeSettings(home: string, cwd: string | undefined, section: unknown): void {
	const agentDir = path.join(home, ".pi", "agent");
	mkdirSync(agentDir, { recursive: true });
	const globalFile = path.join(agentDir, "settings.json");
	writeFileSync(globalFile, JSON.stringify({ [SUBAGENT_SETTINGS_KEY]: section }), "utf8");
	if (cwd) {
		const projectDir = path.join(cwd, ".pi");
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(path.join(projectDir, "settings.json"), JSON.stringify({ [SUBAGENT_SETTINGS_KEY]: section }), "utf8");
	}
}

function stubRegistry(models: { provider: string; id: string }[]): ModelRegistry {
	return {
		getAvailable: () => models as unknown as ReturnType<ModelRegistry["getAvailable"]>,
		find: () => undefined,
	} as unknown as ModelRegistry;
}

function toolHarness(): {
	tools: Map<string, { execute: (...args: any[]) => Promise<any> }>;
	pi: ExtensionAPI;
	calls: { thinkingLookups: number };
} {
	const tools = new Map<string, { execute: (...args: any[]) => Promise<any> }>();
	const calls = { thinkingLookups: 0 };
	const pi = {
		on: () => {},
		registerTool: (tool: { name: string; execute: (...args: any[]) => Promise<any> }) => tools.set(tool.name, tool),
		registerMessageRenderer: () => {},
		sendMessage: () => {},
		getThinkingLevel: () => {
			calls.thinkingLookups++;
			return "high";
		},
	} as unknown as ExtensionAPI;
	return { tools, pi, calls };
}

describe("loadSubagentSettings", () => {
	afterEach(() => {
		clearState();
		delete process.env.PI_SUBAGENT_MAX_AGENTS;
	});

	it("returns an empty config when settings files are absent", () => {
		const home = tempDir("pi-subagent-home-");
		assert.deepEqual(loadSubagentSettings({ homeDir: home, env: {} }), {});
	});

	it("reads model and thinking from the global pi-subagent section", () => {
		const home = tempDir("pi-subagent-home-");
		writeSettings(home, undefined, { model: " openai/gpt-4o ", thinking: "LOW" });
		assert.deepEqual(loadSubagentSettings({ homeDir: home, env: {} }), {
			model: "openai/gpt-4o",
			thinking: "low",
		});
	});

	it("merges global and project sections field by field, with project winning", () => {
		const home = tempDir("pi-subagent-home-");
		const cwd = tempDir("pi-subagent-cwd-");
		mkdirSync(path.join(home, ".pi", "agent"), { recursive: true });
		writeFileSync(
			path.join(home, ".pi", "agent", "settings.json"),
			JSON.stringify({ [SUBAGENT_SETTINGS_KEY]: { model: "openai/gpt-4o", thinking: "low" } }),
			"utf8",
		);
		mkdirSync(path.join(cwd, ".pi"), { recursive: true });
		writeFileSync(
			path.join(cwd, ".pi", "settings.json"),
			JSON.stringify({ [SUBAGENT_SETTINGS_KEY]: { thinking: "high" } }),
			"utf8",
		);
		assert.deepEqual(loadSubagentSettings({ homeDir: home, cwd, env: {} }), {
			model: "openai/gpt-4o",
			thinking: "high",
		});
	});

	it("reports invalid thinking values instead of silently ignoring them", () => {
		const home = tempDir("pi-subagent-home-");
		writeSettings(home, undefined, { thinking: "turbo" });
		const settings = loadSubagentSettings({ homeDir: home, env: {} });
		assert.match(settings.error ?? "", /pi-subagent\.thinking/);
		assert.match(settings.error ?? "", /off, minimal, low, medium, high, xhigh, max/);
	});

	it("reports an invalid model type and non-object section", () => {
		const home = tempDir("pi-subagent-home-");
		writeSettings(home, undefined, { model: 42 });
		assert.match(loadSubagentSettings({ homeDir: home, env: {} }).error ?? "", /pi-subagent\.model/);

		writeSettings(home, undefined, "gpt-4o");
		assert.match(loadSubagentSettings({ homeDir: home, env: {} }).error ?? "", /expected an object/);
	});

	it("ignores a broken settings file", () => {
		const home = tempDir("pi-subagent-home-");
		const agentDir = path.join(home, ".pi", "agent");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(path.join(agentDir, "settings.json"), "{not json", "utf8");
		assert.deepEqual(loadSubagentSettings({ homeDir: home, env: {} }), {});
	});

	it("honors PI_CODING_AGENT_DIR", () => {
		const home = tempDir("pi-subagent-home-");
		const customAgentDir = tempDir("pi-subagent-agent-");
		mkdirSync(customAgentDir, { recursive: true });
		writeFileSync(
			path.join(customAgentDir, "settings.json"),
			JSON.stringify({ [SUBAGENT_SETTINGS_KEY]: { model: "google/gemini-2.0-flash" } }),
			"utf8",
		);
		assert.deepEqual(loadSubagentSettings({ homeDir: home, env: { PI_CODING_AGENT_DIR: customAgentDir } }), {
			model: "google/gemini-2.0-flash",
		});
	});
});

describe("agent_spawn applies pi-subagent settings", () => {
	afterEach(() => {
		clearState();
		delete process.env.PI_SUBAGENT_MAX_AGENTS;
		delete process.env.PI_CODING_AGENT_DIR;
	});

		function setup(cwd: string): {
		tools: Map<string, { execute: (...args: any[]) => Promise<any> }>;
		ctx: Record<string, unknown>;
		signal: AbortSignal;
		calls: { thinkingLookups: number };
	} {
		const home = tempDir("pi-subagent-home-");
		process.env.PI_CODING_AGENT_DIR = path.join(home, ".pi", "agent");
		process.env.PI_SUBAGENT_MAX_AGENTS = "0";
		const { tools, pi, calls } = toolHarness();
		extension(pi);
		const controller = new AbortController();
		controller.abort();
		return {
			tools,
			calls,
			ctx: {
				mode: "text",
				ui: {},
				cwd,
				modelRegistry: stubRegistry([{ provider: "openai", id: "gpt-4o" }]),
				model: { provider: "anthropic", id: "claude-sonnet-4" },
			},
			signal: controller.signal,
		};
	}

	it("uses configured model and thinking when agent_spawn omits them", async () => {
		const cwd = tempDir("pi-subagent-cwd-");
		mkdirSync(path.join(cwd, ".pi"), { recursive: true });
		writeFileSync(
			path.join(cwd, ".pi", "settings.json"),
			JSON.stringify({ [SUBAGENT_SETTINGS_KEY]: { model: "openai/gpt-4o", thinking: "low" } }),
			"utf8",
		);
		const { tools, ctx, signal, calls } = setup(cwd);
		const result = await tools
			.get("agent_spawn")!
			.execute("call-1", { prompt: "hi", label: "probe" }, signal, undefined, ctx);
		assert.equal(result.isError, true);
		assert.equal(result.details.error, "cancelled before start");
		assert.equal(calls.thinkingLookups, 0, "configured thinking replaces the session lookup");
	});

	it("lets an explicit model override an unavailable configured model", async () => {
		const cwd = tempDir("pi-subagent-cwd-");
		mkdirSync(path.join(cwd, ".pi"), { recursive: true });
		writeFileSync(
			path.join(cwd, ".pi", "settings.json"),
			JSON.stringify({ [SUBAGENT_SETTINGS_KEY]: { model: "missing-model" } }),
			"utf8",
		);
		const { tools, ctx, signal } = setup(cwd);
		const result = await tools
			.get("agent_spawn")!
			.execute("call-2", { prompt: "hi", label: "probe", model: "openai/gpt-4o" }, signal, undefined, ctx);
		assert.equal(result.isError, true);
		assert.equal(result.details.error, "cancelled before start");
		assert.ok(!String(result.details.error).includes("missing-model"));
	});

	it("reports invalid settings as a spawn error", async () => {
		const cwd = tempDir("pi-subagent-cwd-");
		mkdirSync(path.join(cwd, ".pi"), { recursive: true });
		writeFileSync(
			path.join(cwd, ".pi", "settings.json"),
			JSON.stringify({ [SUBAGENT_SETTINGS_KEY]: { thinking: "turbo" } }),
			"utf8",
		);
		const { tools, ctx, signal } = setup(cwd);
		const result = await tools
			.get("agent_spawn")!
			.execute("call-3", { prompt: "hi", label: "probe" }, signal, undefined, ctx);
		assert.equal(result.isError, true);
		assert.match(result.details.error, /pi-subagent\.thinking/);
	});
});
