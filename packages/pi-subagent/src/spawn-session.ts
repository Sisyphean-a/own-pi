/** 一次 spawn 的生命周期编排与结果分类。 */

import type { AgentCompletion } from "./agent-process.ts";
import type { RenderEvent } from "./types.ts";

export interface SpawnSessionAgent {
	agentId: string;
	label: string;
	model?: string;
	thinking?: string;
	startedAt: number;

	sessionPath?: string;
	persistent?: boolean;
	status: "queued" | "running" | "completed" | "failed" | "stopped";
	stoppedByControl: boolean;
	spawnAndSend(prompt: string): Promise<{ ok: true } | { ok: false; error: string }>;
	waitForCompletion(): Promise<AgentCompletion>;
	stop(): Promise<void>;
	getEvents(): RenderEvent[];
}

export type SpawnOutcome =
	| { kind: "spawn-failed"; error: string }
	| { kind: "started"; agent: SpawnSessionAgent; startedAt: number };

export const CANCELED_BEFORE_START = "cancelled before start";

interface SpawnSessionHooks {

	onStarting?(): void;

	onStarted?(agent: SpawnSessionAgent): void;
}

export async function runSpawnSession(
	agent: SpawnSessionAgent,
	opts: { task: string; signal?: AbortSignal; hooks?: SpawnSessionHooks },
): Promise<SpawnOutcome> {
	const { task, signal, hooks = {} } = opts;

	const onAbort = () => {
		if (agent.status === "queued" || agent.status === "running") void agent.stop();
	};
	const detach = () => signal?.removeEventListener("abort", onAbort);

	if (signal?.aborted) {

		if (agent.status === "queued" || agent.status === "running") await agent.stop().catch(() => {});
		return { kind: "spawn-failed", error: CANCELED_BEFORE_START };
	}
	signal?.addEventListener("abort", onAbort, { once: true });

	try {
		hooks.onStarting?.();

		const started = await agent.spawnAndSend(task);
		if (!started.ok) {
			detach();
			await agent.stop().catch(() => {});
			return { kind: "spawn-failed", error: started.error };
		}

		detach();
		hooks.onStarted?.(agent);
		return { kind: "started", agent, startedAt: agent.startedAt };
	} catch (err) {
		detach();
		await agent.stop().catch(() => {});
		throw err;
	}
}

export async function holdUntilDrained(opts: {
	hasLiveDescendants(): boolean;
	waitForDrain(): Promise<void>;

	onHeld(): void;
}): Promise<boolean> {
	if (!opts.hasLiveDescendants()) return false;
	opts.onHeld();
	await opts.waitForDrain();
	return true;
}

export interface DrainSource {
	hasLiveDescendants(agentId: string): boolean;
	whenDrained(agentId: string): Promise<void>;
}

export async function finishWhenDrained(opts: {
	agentId: string;
	live: DrainSource;

	onHeld(): void;

	finish(): void | Promise<void>;
}): Promise<void> {
	await holdUntilDrained({
		hasLiveDescendants: () => opts.live.hasLiveDescendants(opts.agentId),
		waitForDrain: () => opts.live.whenDrained(opts.agentId),
		onHeld: opts.onHeld,
	});
	await opts.finish();
}
