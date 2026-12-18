/** 活跃子代理树：追踪向下传播的存活关系。 */

import type { AgentTreeEvent } from "./event-interpret.ts";

export interface LiveTree {

	add(agentId: string, parent: string): void;

	remove(agentId: string): string[];

	observe(event: AgentTreeEvent): { removed: string[] };

	hasLiveDescendants(agentId: string): boolean;

	whenDrained(agentId: string): Promise<void>;

	clear(): void;

	liveIds(): string[];
}

export function createLiveTree(): LiveTree {
	const parentOf = new Map<string, string>();
	const live = new Set<string>();
	const waiters = new Map<string, () => void>();

	const childrenOf = (agentId: string): string[] => {
		const out: string[] = [];
		for (const [id, parent] of parentOf) {
			if (parent === agentId && live.has(id)) out.push(id);
		}
		return out;
	};

	const hasLiveDescendants = (agentId: string): boolean => {
		for (const id of childrenOf(agentId)) {
			if (live.has(id)) return true;
			if (hasLiveDescendants(id)) return true;
		}
		return false;
	};

	const releaseDrained = (): void => {
		for (const [id, resolve] of [...waiters]) {

			if (live.has(id) && hasLiveDescendants(id)) continue;
			waiters.delete(id);
			resolve();
		}
	};

	const remove = (agentId: string): string[] => {
		if (!live.has(agentId)) return [];

		const removed: string[] = [];
		const collect = (id: string): void => {
			for (const child of childrenOf(id)) collect(child);
			removed.push(id);
		};
		collect(agentId);
		for (const id of removed) {
			live.delete(id);
			parentOf.delete(id);
		}
		releaseDrained();
		return removed;
	};

	return {
		add(agentId, parent) {
			if (!agentId) return;
			live.add(agentId);
			if (parent && parent !== agentId) parentOf.set(agentId, parent);
			else parentOf.delete(agentId);
		},
		remove,
		observe(event) {
			if (event.op === "add") {
				this.add(event.id, event.parent ?? "");
				return { removed: [] };
			}
			if (event.op === "remove") return { removed: remove(event.id) };
			return { removed: [] };
		},
		hasLiveDescendants,
		whenDrained(agentId) {
			if (!live.has(agentId) || !hasLiveDescendants(agentId)) return Promise.resolve();
			return new Promise((resolve) => waiters.set(agentId, resolve));
		},
		clear() {

			for (const resolve of waiters.values()) resolve();
			waiters.clear();
			live.clear();
			parentOf.clear();
		},
		liveIds() {
			return [...live];
		},
	};
}
