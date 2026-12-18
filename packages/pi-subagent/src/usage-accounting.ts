/** 子代理用量账本、会话条目采集与父会话计费。 */

import type { Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { shared } from "./state.ts";

export const SUBAGENT_USAGE_KIND = "subagent";

const USAGE_SWITCH_ENV = "PI_SUBAGENT_USAGE";

let switchCache: boolean | null = null;

export function usageEnabled(): boolean {
	switchCache ??= parseUsageSwitch(process.env[USAGE_SWITCH_ENV]);
	return switchCache;
}

export function parseUsageSwitch(raw: string | undefined): boolean {
	return (raw ?? "").trim().toLowerCase() !== "off";
}

export function resetUsageSwitch(): void {
	switchCache = null;
}

export interface UsageBucket {
	provider: string;
	model: string;
	usage: Usage;
}

function accumulateUsage(into: Usage, from: Usage): void {
	into.input += from.input;
	into.output += from.output;
	into.cacheRead += from.cacheRead;
	into.cacheWrite += from.cacheWrite;
	into.totalTokens += from.totalTokens;
	into.cost.input += from.cost.input;
	into.cost.output += from.cost.output;
	into.cost.cacheRead += from.cost.cacheRead;
	into.cost.cacheWrite += from.cost.cacheWrite;
	into.cost.total += from.cost.total;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function readUsage(raw: unknown): Usage | null {
	if (!isRecord(raw)) return null;
	const cost = isRecord(raw.cost) ? raw.cost : {};
	return {
		input: count(raw.input),
		output: count(raw.output),
		cacheRead: count(raw.cacheRead),
		cacheWrite: count(raw.cacheWrite),
		totalTokens: count(raw.totalTokens),
		cost: {
			input: count(cost.input),
			output: count(cost.output),
			cacheRead: count(cost.cacheRead),
			cacheWrite: count(cost.cacheWrite),
			total: count(cost.total),
		},
	};
}

function isZero(usage: Usage): boolean {
	return usage.totalTokens === 0 && usage.cost.total === 0 && usage.input === 0 && usage.output === 0;
}

function bucketOf(entry: Record<string, unknown>): UsageBucket | null {
	if (entry.type === "message") {
		const message = entry.message;
		if (!isRecord(message) || message.role !== "assistant") return null;
		const provider = text(message.provider);
		const model = text(message.responseModel) ?? text(message.model);
		const usage = readUsage(message.usage);
		if (!provider || !model || !usage || isZero(usage)) return null;
		return { provider, model, usage };
	}
	if (entry.type === "usage") {
		const provider = text(entry.provider);
		const model = text(entry.model);
		const usage = readUsage(entry.usage);
		if (!provider || !model || !usage || isZero(usage)) return null;
		return { provider, model, usage };
	}
	return null;
}

function lastEntryId(entries: readonly unknown[]): string | undefined {
	const last = entries[entries.length - 1];
	return isRecord(last) ? text(last.id) : undefined;
}

export function collectUsage(entries: readonly unknown[]): UsageBucket[] {
	const buckets = new Map<string, UsageBucket>();
	for (const entry of entries) {
		if (!isRecord(entry)) continue;
		const bucket = bucketOf(entry);
		if (!bucket) continue;
		const key = `${bucket.provider}/${bucket.model}`;
		const seen = buckets.get(key);
		if (seen) accumulateUsage(seen.usage, bucket.usage);
		else buckets.set(key, bucket);
	}
	return [...buckets.values()];
}

function writeBuckets(buckets: readonly UsageBucket[], label: string, sink?: ExtensionAPI): void {
	let pi = sink;
	if (!pi) {
		const s = shared();
		if (s.ended) return;
		if (!s.pi) {
			s.deferred.push(() => writeBuckets(buckets, label));
			return;
		}
		pi = s.pi;
	}

	if (typeof pi.appendUsage !== "function") return;
	for (const bucket of buckets) {
		try {
			pi.appendUsage({
				kind: SUBAGENT_USAGE_KIND,
				provider: bucket.provider,
				model: bucket.model,
				usage: bucket.usage,
				...(label ? { note: label } : {}),
			});
		} catch {

		}
	}
}

export class UsageLedger {

	private lastId?: string;

	private givenUp = false;
	private readonly label: string;

	constructor(label: string) {
		this.label = label;
	}

	get since(): string | undefined {
		return this.lastId;
	}

	baseline(entries: readonly unknown[]): void {
		if (this.givenUp || entries.length === 0) return;
		const id = lastEntryId(entries);
		if (id) this.lastId = id;
		else this.disable();
	}

	disable(): void {
		this.givenUp = true;
	}

	get disabled(): boolean {
		return this.givenUp;
	}

	account(entries: readonly unknown[], sink?: ExtensionAPI): void {
		if (this.givenUp) return;
		try {

			if (!Array.isArray(entries)) return;
			const id = lastEntryId(entries);

			if (!id) return;

			const at = this.lastId === undefined ? -1 : entries.findIndex((e) => isRecord(e) && e.id === this.lastId);
			const fresh = at >= 0 ? entries.slice(at + 1) : entries;

			this.lastId = id;
			const buckets = collectUsage(fresh);
			if (buckets.length === 0) return;
			writeBuckets(buckets, this.label, sink);
		} catch {

		}
	}
}
