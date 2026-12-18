/** 子代理配额队列：排队 spawn / wake 的启动、取消与推进。 */

import type { AgentCompletion, AgentProcess } from "./agent-process.ts";
import type { QueueClaim, QueueEntry } from "./quota.ts";
import type { RegisteredAgent } from "./registry.ts";
import { writeIdentity } from "./session-identity.ts";
import { finishWhenDrained, type SpawnOutcome, type SpawnSessionAgent } from "./spawn-session.ts";
import { readState, shared, type SubagentState } from "./state.ts";
import { completionReport } from "./tree-display.ts";

export function pumpQueue(): void {
	const s = readState();
	if (!s) return;
	for (;;) {
		const head = s.queue.head();
		if (!head) break;

		const claim = s.queue.claim(s.registry.admitted());
		if (!claim) break;
		s.queue.shift();
		startQueueEntry(s, head, claim);
	}
	refreshQueueNotes();
}

export function refreshQueueNotes(): void {
	const s = readState();
	if (!s) return;
	s.queue.entries().forEach((entry, at) => {
		const id = entry.kind === "spawn" ? entry.agent.agentId : entry.agentId;
		s.registry.markAhead(id, at);
	});
}

export function settleAndPump(s: SubagentState, claim: QueueClaim): void {
	s.queue.settle(claim);
	refreshQueueNotes();
	pumpQueue();
}

export function cancelQueuedSpawn(agentId: string): void {
	const s = shared();
	if (!s.queue.remove(agentId)) return;
	refreshQueueNotes();
	const agent = s.registry.lookup(agentId);
	if (!agent) return;
	s.tree.remove(agentId, "stopped");
	void s.registry.stopAndRemove(agentId).catch(() => {});
}

export function startSpawn(a: SpawnSessionAgent, gen: number): void {
	const s = shared();
	if (s.convGen !== gen) {

		s.registry.releaseAgentId(a.agentId);
		void a.stop().catch(() => {});
		return;
	}
	const registry = s.registry;
	const tree = s.tree;
	registry.register(a as AgentProcess);

	registry.markRunning(a.agentId);

	if (a.sessionPath) {
		writeIdentity(a.sessionPath, {
			agentId: a.agentId,
			label: a.label,
			model: a.model,
			startedAt: a.startedAt,
		});
	}
	tree.add(a, "running");
	void a
		.waitForCompletion()
		.then((completion) =>
			finishWhenDrained({
				agentId: a.agentId,
				live: s.liveTree,
				onHeld: () => registry.markIdle(a.agentId),
				finish: () => {

					if (shared().convGen !== gen) return;

					const report = completionReport(a, completion);
					if (report.op === "add") tree.add(a, report.status);
					else tree.remove(a.agentId, report.status);

					void registry.complete(a as AgentProcess, completion).catch(() => {});
				},
			}),
		)

		.catch(() => {
			tree.remove(a.agentId, "stopped");
			registry.stopAndRemove(a.agentId);
		});
}

function startQueueEntry(s: SubagentState, entry: QueueEntry, claim: QueueClaim): void {
	if (entry.kind === "wake") {
		const agent = s.registry.lookup(entry.agentId);

		if (!agent) {
			settleAndPump(s, claim);
			return;
		}
		void s.registry
			.deliver(entry.agentId, entry.message)
			.then((ok) => {
				if (!ok) failQueuedWake(s, agent);
			})
			.catch(() => {})
			.finally(() => settleAndPump(s, claim));
		return;
	}

	const status = entry.agent.status;
	if (status === "stopped" || status === "completed" || status === "failed" || entry.agent.stoppedByControl) {
		settleAndPump(s, claim);
		return;
	}
	let launched: Promise<SpawnOutcome>;
	try {
		launched = entry.launch();
	} catch {

		settleAndPump(s, claim);
		return;
	}
	void launched
		.then((outcome) => {
			if (outcome.kind === "spawn-failed") return reportQueuedSpawnFailure(s, entry.agent, outcome.error);
			return undefined;
		})
		.catch(() => {})
		.finally(() => settleAndPump(s, claim));
}

async function reportQueuedSpawnFailure(s: SubagentState, agent: RegisteredAgent, error: string): Promise<void> {
	const completion: AgentCompletion = {
		status: "failed",
		output: `Agent did not start: ${error}`,
		stats: { tokens: 0, toolUses: 0, durationMs: 0 },
	};
	await s.registry.complete(agent, completion).catch(() => {});
}

function failQueuedWake(s: SubagentState, agent: RegisteredAgent): void {
	s.tree.remove(agent.agentId, "failed");
	void s.registry
		.complete(agent, {
			status: "failed",
			output: "Could not deliver the queued message.",
			stats: { tokens: 0, toolUses: 0, durationMs: 0 },
		})
		.catch(() => {});
}
