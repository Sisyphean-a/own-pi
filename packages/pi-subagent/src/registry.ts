/** 子代理注册表：生命周期、完成策略、路由与并发名额。 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { WidgetResult } from "./ui/widget.ts";
import type { AgentCompletion, AgentStatus } from "./agent-process.ts";
import { randomAgentName } from "./name-gen.ts";
import { type AgentMessage, type RouteDecision, routeMessage } from "./protocol.ts";

export interface RegisteredAgent {
	readonly agentId: string;
	readonly label: string;
	readonly model?: string;
	readonly thinking?: string;

	readonly persistent?: boolean;

	readonly startedAt?: number;

	readonly status?: AgentStatus;

	sendMessage?: (text: string) => Promise<boolean>;
	stoppedByControl: boolean;

	accountUsage?: (sink?: ExtensionAPI, timeoutMs?: number) => Promise<void>;
	stop(): Promise<void>;
}

export interface WidgetSurface {

	add(agent: RegisteredAgent, status?: "running" | "idle" | "queued", ahead?: number): void;

	remove(agentId: string, result?: WidgetResult): void;

	setStatus?(agentId: string, status: "idle" | "running" | "queued"): void;

	setQueueNote?(agentId: string, ahead: number | undefined): void;

	setRunning?(agentId: string, startedAt: number): void;
	dispose(): void;
}

interface AgentRegistryDeps {

	notify: (agent: RegisteredAgent, completion: AgentCompletion) => Promise<void> | void;

	getWidget?: () => WidgetSurface | null;

	hasParent?: boolean;

	onSlotFree?: () => void;
}

export class AgentRegistry {
	private readonly agents = new Map<string, RegisteredAgent>();
	private readonly notify: AgentRegistryDeps["notify"];
	private readonly getWidget: NonNullable<AgentRegistryDeps["getWidget"]>;
	private readonly hasParent: boolean;
	private readonly onSlotFree: () => void;

	private readonly usedNames = new Set<string>();

	private readonly pendingClaims = new Set<string>();

	constructor(deps: AgentRegistryDeps) {
		this.notify = deps.notify;
		this.getWidget = deps.getWidget ?? (() => null);
		this.hasParent = deps.hasParent ?? false;
		this.onSlotFree = deps.onSlotFree ?? (() => {});
	}

	nextAgentId(): string {
		const name = randomAgentName(this.usedNames);
		this.usedNames.add(name);
		this.pendingClaims.add(name);
		return name;
	}

	claimAgentId(agentId: string): boolean {
		if (this.agents.has(agentId) || this.pendingClaims.has(agentId)) return false;
		this.pendingClaims.add(agentId);

		this.usedNames.add(agentId);
		return true;
	}

	releaseAgentId(agentId: string): void {
		this.pendingClaims.delete(agentId);
	}

	register(agent: RegisteredAgent, status: "running" | "idle" | "queued" = "running", ahead?: number): void {
		this.pendingClaims.delete(agent.agentId);
		this.agents.set(agent.agentId, agent);
		this.getWidget()?.add(agent, status, ahead);
	}

	lookup(agentId: string): RegisteredAgent | undefined {
		return this.agents.get(agentId);
	}

	async complete(agent: RegisteredAgent, completion: AgentCompletion): Promise<void> {
		const notify = () => (agent.stoppedByControl ? Promise.resolve() : this.notify(agent, completion));
		if (agent.persistent && completion.status === "completed") {
			try {

				await Promise.resolve(notify()).catch(() => {});
			} finally {

				this.getWidget()?.setStatus?.(agent.agentId, "idle");

				this.onSlotFree();
			}
			return;
		}
		try {
			await notify();
		} finally {
			this.remove(agent.agentId, completion.status === "completed" ? "done" : completion.status);
			await agent.stop().catch(() => {});
		}
	}

	route(msg: AgentMessage): RouteDecision {
		return routeMessage(msg, [...this.agents.keys()], this.hasParent);
	}

	async deliver(target: string, text: string): Promise<boolean> {
		const agent = this.agents.get(target);
		if (!agent?.sendMessage) return false;
		const ok = await agent.sendMessage(text);

		if (ok) {
			this.getWidget()?.setQueueNote?.(target, undefined);
			this.getWidget()?.setStatus?.(target, "running");
		}
		return ok;
	}

	admitted(): number {
		let n = 0;
		for (const agent of this.agents.values()) if (agent.status === "running") n++;
		return n;
	}

	markRunning(agentId: string): void {
		this.getWidget()?.setQueueNote?.(agentId, undefined);
		this.getWidget()?.setRunning?.(agentId, this.agents.get(agentId)?.startedAt ?? Date.now());
	}

	markQueued(agentId: string): void {
		this.getWidget()?.setStatus?.(agentId, "queued");
	}

	markAhead(agentId: string, ahead: number): void {
		this.getWidget()?.setQueueNote?.(agentId, ahead);
	}

	markIdle(agentId: string): void {
		this.getWidget()?.setQueueNote?.(agentId, undefined);
		this.getWidget()?.setStatus?.(agentId, "idle");
		this.onSlotFree();
	}

	async stopAndRemove(agentId: string): Promise<boolean> {
		const agent = this.agents.get(agentId);
		if (!agent) return false;
		await agent.stop();
		this.remove(agentId, "stopped");
		return true;
	}

	survivors(): string[] {
		return [...this.agents.values()].map((a) => `@${a.agentId} — ${a.label}`);
	}

	tracked(): RegisteredAgent[] {
		return [...this.agents.values()];
	}

	async shutdown(): Promise<void> {
		for (const agent of this.agents.values()) {
			void agent.stop();
		}
		this.agents.clear();
		this.getWidget()?.dispose();
	}

	private remove(agentId: string, result?: WidgetResult): void {

		if (!this.agents.delete(agentId)) return;
		this.getWidget()?.remove(agentId, result);

		this.onSlotFree();
	}
}
