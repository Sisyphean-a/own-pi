/** 跨 reload 共享状态：通过 globalThis 传递同一运行实例状态。 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { LiveTree } from "./live-tree.ts";
import type { PendingReports, Transcript } from "./pending.ts";
import type { SpawnQueue } from "./quota.ts";
import type { AgentRegistry } from "./registry.ts";
import type { TreeTelemetry } from "./tree-display.ts";
import { resetUsageSwitch } from "./usage-accounting.ts";
import type { AgentWidget } from "./widget.ts";

export type StatusSink = { setStatus(key: string, text: string | undefined): void };

export interface SubagentState {

	pi: ExtensionAPI | null;

	registry: AgentRegistry;

	queue: SpawnQueue;

	liveTree: LiveTree;

	tree: TreeTelemetry;

	widget: AgentWidget | null;
	pending: PendingReports | null;

	ui: StatusSink | undefined;

	transcript?: Transcript;

	deferred: Array<() => Promise<void> | void>;

	adopted: boolean;

	detachGen: number;

	ended: boolean;

	convGen: number;

	usageScan?: NodeJS.Timeout;
}

const KEY = Symbol.for("@everyx/pi-subagent/state");

export function readState(): SubagentState | null {
	const box = globalThis as unknown as Record<symbol, SubagentState | undefined>;
	return box[KEY] ?? null;
}

export function clearState(): void {
	const box = globalThis as unknown as Record<symbol, SubagentState | undefined>;
	const parked = box[KEY];
	if (parked?.usageScan) clearInterval(parked.usageScan);
	delete box[KEY];

	resetUsageSwitch();
}

export function writeState(state: SubagentState): void {
	const box = globalThis as unknown as Record<symbol, SubagentState | undefined>;
	box[KEY] = state;
}

export function shared(): SubagentState {
	const current = readState();
	if (!current) throw new Error("pi-subagent: state read before the extension entry created it");
	return current;
}

export function ownedByConversation<T extends object>(gen: number, handlers: T): T {
	const guarded: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(handlers)) {
		if (typeof value !== "function") {
			guarded[key] = value;
			continue;
		}
		guarded[key] = function (this: unknown, ...args: unknown[]): unknown {
			if (shared().convGen !== gen) return undefined;
			return (value as (...rest: unknown[]) => unknown).apply(this, args);
		};
	}
	return guarded as T;
}
