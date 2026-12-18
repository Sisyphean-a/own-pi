/** 工具输出与通知等共享类型。 */

import type { AgentActivity } from "./event-interpret.ts";

export type RenderEvent =
	| { kind: "thinking" }
	| { kind: "tool"; name: string; args?: string; id?: string }
	| { kind: "text"; text: string };

export type SubagentDetails = {
	task?: string;
	agentId?: string;

	label?: string;

	model?: string;

	thinking?: string;

	error?: string;

	queued?: boolean;

	canceled?: boolean;
	sessionPath?: string;
	startedAt?: number;
	endedAt?: number;

	activity?: AgentActivity;

	events?: RenderEvent[];

	sessionId?: string;
};

export interface NotificationDetails {

	report_id: string;
	status: string;
	agent_id: string;

	label: string;

	model?: string;

	thinking?: string;

	result?: string;

	idle?: boolean;
	usage?: {
		tokens?: number | null;
		toolUses?: number | null;
		durationMs?: number | null;
	};
	sessionPath?: string;
	sessionId?: string;
}
