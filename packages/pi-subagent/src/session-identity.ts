/** 会话身份 sidecar 的读写与 spawn id 解析。 */

import * as fs from "node:fs";

export interface SessionIdentity {
	agentId: string;
	label: string;
	model?: string;
	startedAt: number;
}

const ID_SHAPE = /^[a-z0-9][a-z0-9-]{0,15}$/;

export function isUsableAgentId(value: unknown): value is string {
	return typeof value === "string" && value !== "parent" && ID_SHAPE.test(value);
}

export function identityPath(sessionPath: string): string {
	return `${sessionPath}.agent.json`;
}

export function writeIdentity(sessionPath: string, identity: SessionIdentity): void {
	try {
		fs.writeFileSync(identityPath(sessionPath), `${JSON.stringify(identity, null, 2)}\n`, "utf8");
	} catch {

	}
}

export function recordedAgentId(sessionPath: string): string | undefined {
	try {
		const raw = fs.readFileSync(identityPath(sessionPath), "utf8");
		const parsed = JSON.parse(raw) as { agentId?: unknown };
		return isUsableAgentId(parsed?.agentId) ? parsed.agentId : undefined;
	} catch {
		return undefined;
	}
}

export interface IdSeams {

	claimAgentId(agentId: string): boolean;
	nextAgentId(): string;
}

export function resolveSpawnId(resumePath: string | undefined, seams: IdSeams): string {
	const recorded = resumePath ? recordedAgentId(resumePath) : undefined;
	if (recorded && seams.claimAgentId(recorded)) return recorded;

	return seams.nextAgentId();
}
