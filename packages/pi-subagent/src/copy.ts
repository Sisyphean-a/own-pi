/** 工具描述、提示与用户可见结果文案（兼容原英文工具契约）。 */

export interface ToolCopy {

	description: string;

	snippet: string;

	guidelines: string[];

	paramDescriptions: Record<string, string>;
}

export const TOOL_COPY = {
	agent_spawn: {
		description:
			"Spawn an isolated sub-agent with its own context. Returns an agent id immediately; " +
			"the result arrives as a completion notification.",
		snippet: "Spawn an isolated sub-agent for heavy, parallel, or context-heavy work",
		guidelines: [
			"Write agent_spawn prompts self-contained — the sub-agent has zero context: include paths, constraints, and the expected output shape.",
			"For independent work, issue several agent_spawn calls together and keep working while they run.",
			"When the agents are the only thing left to wait for, end your turn instead of sleeping or polling — the next result starts a new turn.",
			"You receive only a sub-agent's conclusion, not what it read — delegate when the raw material dwarfs the answer.",
		],
		paramDescriptions: {
			model:
				"Model for the sub-agent — provider/modelId or fuzzy name. " +
				"Omit to use pi-subagent's configured default model if set, otherwise yours.",
			thinking:
				'Reasoning intensity ("off"…"max"). ' +
				"Omit to use pi-subagent's configured default thinking if set, otherwise yours.",
			tools: "Tool allowlist. Omit to grant all; for read-only exploration restrict to read/grep/find/ls.",
			timeoutMs:
				"Optional wall-clock deadline for the whole task, in ms. Omit for no limit. " +
				"On expiry the agent is stopped and the notification reports stopped.",
			resume:
				"Session file to continue — the path a previous completion notification reported. " +
				"The prompt runs on top of that history.",
			persistent:
				"Keep the agent resident (idle, zero token) after it completes so you can send " +
				"follow-ups. Default false (it exits when done).",
		},
	},
	agent_stop: {
		description:
			"Terminate a sub-agent: a running one discards its work, a persistent idle one exits. " +
			"Deliberate stops are not notified.",
		snippet: "Stop a running or idle sub-agent",
		guidelines: ["Stop a persistent agent when you no longer need it — it holds a resident process until stopped."],
		paramDescriptions: {
			agent_id: 'The agent id to stop (e.g. "@max").',
		},
	},
	agent_send: {
		description: "Send a message to another agent — a sub-agent or your parent.",
		snippet: "Send a message to a sub-agent or your parent",
		guidelines: [
			"Send follow-up instructions to a persistent agent with agent_send — its context is intact and it wakes to handle the message.",
			"A sub-agent blocked on missing information should agent_send @parent a concise question; the parent replies the same way.",
		],
		paramDescriptions: {
			to:
				'The agent id from agent_spawn (e.g. "@max" — a spawn result or completion ' +
				'notification carries it), or "@parent" to message the session that spawned you.',
		},
	},
} as const satisfies Record<string, ToolCopy>;

export type ToolName = keyof typeof TOOL_COPY;

export const QUEUE_COPY = {
	spawn: "Queued @{id} ({ahead} ahead). It starts when a sub-agent finishes.",
	wake: "Queued the message to @{id} ({ahead} ahead). It is delivered when a sub-agent finishes.",
	canceled: "Cancelled the queued message to @{id}; the agent stays idle.",
	notStarted: "@{id} is queued and has not started yet.",
} as const;

function fill(template: string, values: Record<string, string | number>): string {
	return template.replace(/\{(id|ahead)\}/g, (_match, key: string) => String(values[key] ?? ""));
}

export function queuedSpawnResult(id: string, ahead: number): string {
	return fill(QUEUE_COPY.spawn, { id, ahead });
}

export function queuedWakeResult(id: string, ahead: number): string {
	return fill(QUEUE_COPY.wake, { id, ahead });
}

export function canceledWakeResult(id: string): string {
	return fill(QUEUE_COPY.canceled, { id });
}

export function notStartedError(id: string): string {
	return fill(QUEUE_COPY.notStarted, { id });
}
