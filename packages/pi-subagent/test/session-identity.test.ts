import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { AGENT_NAMES } from "../src/name-gen.ts";
import { AgentRegistry } from "../src/registry.ts";
import { identityPath, isUsableAgentId, recordedAgentId, resolveSpawnId, writeIdentity } from "../src/session-identity.ts";

const dir = mkdtempSync(join(tmpdir(), "pi-subagent-identity-"));
after(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;

const sessionPath = (): string => join(dir, `session-${++n}.jsonl`);

const seams = (
	generated = "kai",
): { claimAgentId(id: string): boolean; nextAgentId(): string } & {
	claimed: string[];
} => {
	const claimed: string[] = [];
	return {
		claimed,
		claimAgentId: (id: string): boolean => {
			if (claimed.includes(id)) return false;
			claimed.push(id);
			return true;
		},
		nextAgentId: () => {
			claimed.push(generated);
			return generated;
		},
	};
};

describe("the identity sidecar", () => {
	it("round-trips the id beside the session file", () => {
		const path = sessionPath();
		writeIdentity(path, { agentId: "kane", label: "reviewer", model: "sonnet", startedAt: 1 });

		assert.equal(identityPath(path), `${path}.agent.json`, "beside the session, ours to name");
		assert.deepEqual(JSON.parse(readFileSync(identityPath(path), "utf8")), {
			agentId: "kane",
			label: "reviewer",
			model: "sonnet",
			startedAt: 1,
		});
		assert.equal(recordedAgentId(path), "kane");
	});

	it("says nothing rather than throwing for a missing, broken or partial file", () => {
		const missing = sessionPath();
		assert.equal(recordedAgentId(missing), undefined);

		const broken = sessionPath();
		writeFileSync(identityPath(broken), "{not json", "utf8");
		assert.equal(recordedAgentId(broken), undefined);

		const partial = sessionPath();
		writeFileSync(identityPath(partial), JSON.stringify({ label: "no id here" }), "utf8");
		assert.equal(recordedAgentId(partial), undefined);
	});

	it("a hand-edited value that is not an id we could address is ignored", () => {

		const cases: unknown[] = ["@parent", "parent", "Kane With Space", "s".repeat(300), 42, "", null];
		for (const value of cases) {
			const path = sessionPath();
			writeFileSync(identityPath(path), JSON.stringify({ agentId: value }), "utf8");
			assert.equal(recordedAgentId(path), undefined, `must ignore ${JSON.stringify(value)}`);
		}
	});

	it("every name the pool hands out would survive a resume", () => {

		const rejected = AGENT_NAMES.filter((name) => !isUsableAgentId(name));
		assert.deepEqual(rejected, [], "a generated name must be usable as an id");
	});

	it("accepts what we ourselves generate", () => {
		const path = sessionPath();
		writeFileSync(identityPath(path), JSON.stringify({ agentId: "kane-2" }), "utf8");
		assert.equal(recordedAgentId(path), "kane-2");
	});

	it("an unwritable location is not an error (a spawn must not fail for bookkeeping)", () => {
		assert.doesNotThrow(() =>
			writeIdentity(join(dir, "no-such-dir", "x.jsonl"), { agentId: "a", label: "b", startedAt: 0 }),
		);
	});
});

describe("resolveSpawnId — the session's own id when it is still available", () => {
	it("takes the recorded id back", () => {
		const path = sessionPath();
		writeIdentity(path, { agentId: "kane", label: "reviewer", startedAt: 1 });
		const s = seams();
		assert.equal(resolveSpawnId(path, s), "kane");
	});

	it("falls back to a generated one when nothing usable is recorded", () => {
		assert.equal(resolveSpawnId(sessionPath(), seams("zoe")), "zoe", "no sidecar");
		const broken = sessionPath();
		writeFileSync(identityPath(broken), "[]", "utf8");
		assert.equal(resolveSpawnId(broken, seams("zoe")), "zoe", "unreadable sidecar");
	});

	it("a plain spawn never looks at a sidecar", () => {
		const s = seams("zoe");
		assert.equal(resolveSpawnId(undefined, s), "zoe");
	});

	it("two resumes of one session do not both get its id", () => {

		const path = sessionPath();
		writeIdentity(path, { agentId: "kane", label: "reviewer", startedAt: 1 });
		const registry = new AgentRegistry({ notify: () => {}, getWidget: () => null });

		const first = resolveSpawnId(path, registry);
		const second = resolveSpawnId(path, registry);

		assert.equal(first, "kane", "the first resume keeps the session's identity");
		assert.notEqual(second, "kane", "the second must not share it");
		assert.match(second, /^[a-z]+$/, "it falls back to a generated name");
	});

	it("an id held by a live agent is not taken over", () => {
		const path = sessionPath();
		writeIdentity(path, { agentId: "kane", label: "reviewer", startedAt: 1 });
		const registry = new AgentRegistry({ notify: () => {}, getWidget: () => null });
		assert.equal(resolveSpawnId(path, registry), "kane");
		registry.register(
			{
				agentId: "kane",
				label: "still here",
				stoppedByControl: false,
				stop: async () => {},
			},
			"running",
		);

		assert.notEqual(resolveSpawnId(path, registry), "kane");
	});

	it("a finished agent's id is free again (that is what resume means)", async () => {
		const path = sessionPath();
		writeIdentity(path, { agentId: "kane", label: "reviewer", startedAt: 1 });
		const registry = new AgentRegistry({ notify: () => {}, getWidget: () => null });
		const agent = { agentId: "kane", label: "old", stoppedByControl: false, stop: async () => {} };
		registry.register(agent, "running");

		await registry.stopAndRemove("kane");

		assert.equal(resolveSpawnId(path, registry), "kane", "the name is reusable once its holder is gone");
	});
});
