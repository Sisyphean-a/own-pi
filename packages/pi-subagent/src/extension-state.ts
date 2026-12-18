/** 跨 reload 共享状态的接管与未被接管子代理的孤儿兜底。 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { deliverNotification } from "./completion.ts";
import { HAS_PARENT, MY_AGENT_ID, ORPHAN_GRACE_MS } from "./environment.ts";
import { createLiveTree } from "./live-tree.ts";
import { pumpQueue } from "./queue.ts";
import { MAX_AGENTS_ENV, readMaxAgents, SpawnQueue } from "./quota.ts";
import { AgentRegistry } from "./registry.ts";
import { readState, type SubagentState, writeState } from "./state.ts";
import { widgetSurface } from "./surfaces.ts";
import { createTreeTelemetry } from "./tree-display.ts";

export function scheduleOrphanFallback(s: SubagentState, generation: number, graceMs = ORPHAN_GRACE_MS): void {
	setTimeout(() => {
		if (s.adopted || s.detachGen !== generation) return;

		s.queue.clear();
		void s.registry.shutdown();
		s.pending?.dispose();
	}, graceMs).unref();
}

export function adoptOrCreate(pi: ExtensionAPI): SubagentState {
	const parked = readState();
	if (parked) {
		parked.pi = pi;

		parked.ended = false;
		return parked;
	}

	const registry = new AgentRegistry({
		notify: (agent, completion) => deliverNotification(agent, completion),
		getWidget: () => widgetSurface(),
		hasParent: HAS_PARENT,

		onSlotFree: () => pumpQueue(),
	});
	const s: SubagentState = {
		pi,
		registry,

		queue: new SpawnQueue(readMaxAgents(process.env[MAX_AGENTS_ENV])),
		liveTree: createLiveTree(),
		tree: createTreeTelemetry(HAS_PARENT, MY_AGENT_ID),
		widget: null,
		pending: null,
		ui: undefined,
		deferred: [],
		adopted: true,
		detachGen: 0,
		ended: false,
		convGen: 0,
	};
	writeState(s);
	return s;
}
