/** 子代理数量配额解析与 FIFO 队列数据结构。 */

import type { RegisteredAgent } from "./registry.ts";
import type { SpawnOutcome } from "./spawn-session.ts";

export const MAX_AGENTS_ENV = "PI_SUBAGENT_MAX_AGENTS";

export function parseDigits(raw: string | undefined): number | undefined {
	const text = raw?.trim();
	if (!text || !/^\d+$/.test(text)) return undefined;
	const n = Number(text);
	return Number.isSafeInteger(n) ? n : undefined;
}

export function readMaxAgents(raw: string | undefined): number | undefined {
	const n = parseDigits(raw);
	return n !== undefined && n >= 1 ? n : undefined;
}

export interface QueuedSpawn {
	kind: "spawn";

	agent: RegisteredAgent;

	launch(): Promise<SpawnOutcome>;

	onLeave?(): void;
}

export interface QueuedWake {
	kind: "wake";
	agentId: string;

	message: string;
}

export type QueueEntry = QueuedSpawn | QueuedWake;

export interface QueueClaim {
	readonly epoch: number;
}

function entryId(entry: QueueEntry): string {
	return entry.kind === "spawn" ? entry.agent.agentId : entry.agentId;
}

export class SpawnQueue {

	readonly max: number | undefined;
	private items: QueueEntry[] = [];
	private starting = 0;

	private epoch = 0;

	constructor(max: number | undefined) {
		this.max = max;
	}

	hasRoom(admitted: number): boolean {
		return this.max === undefined || admitted + this.starting < this.max;
	}

	claim(admitted: number): QueueClaim | undefined {
		if (!this.hasRoom(admitted)) return undefined;
		this.starting++;
		return { epoch: this.epoch };
	}

	settle(claim: QueueClaim): void {
		if (claim.epoch !== this.epoch) return;
		if (this.starting > 0) this.starting--;
	}

	enqueue(entry: QueueEntry): number {
		this.items.push(entry);
		return this.items.length - 1;
	}

	head(): QueueEntry | undefined {
		return this.items[0];
	}

	shift(): QueueEntry | undefined {
		const entry = this.items.shift();

		if (entry?.kind === "spawn") entry.onLeave?.();
		return entry;
	}

	find(agentId: string): QueueEntry | undefined {
		return this.items.find((entry) => entryId(entry) === agentId);
	}

	aheadOf(agentId: string): number | undefined {
		const at = this.items.findIndex((entry) => entryId(entry) === agentId);
		return at === -1 ? undefined : at;
	}

	remove(agentId: string): QueueEntry | undefined {
		const at = this.items.findIndex((entry) => entryId(entry) === agentId);
		if (at === -1) return undefined;
		const [entry] = this.items.splice(at, 1);
		if (entry?.kind === "spawn") entry.onLeave?.();
		return entry;
	}

	entries(): readonly QueueEntry[] {
		return this.items;
	}

	size(): number {
		return this.items.length;
	}

	clear(): void {
		for (const entry of this.items) if (entry.kind === "spawn") entry.onLeave?.();
		this.items = [];
		this.starting = 0;
		this.epoch++;
	}
}
