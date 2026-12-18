/** 三个工具的参数 TypeBox schema。 */

import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { TOOL_COPY } from "./copy.ts";

export interface SpawnParams {
	prompt: string;
	label: string;
	model?: string;
	thinking?: string;
	tools?: string[];
	timeoutMs?: number;
	persistent?: boolean;

	resume?: string;
}

export interface StopParams {
	agent_id: string;
}

export interface SendParams {
	to: string;
	message: string;
}

export const spawnCopy = TOOL_COPY.agent_spawn;
const SpawnPromptField = Type.String();
const SpawnLabelField = Type.String();
const SpawnModelField = Type.Optional(Type.String({ description: spawnCopy.paramDescriptions.model }));
const SpawnThinkingField = Type.Optional(
	StringEnum(["off", "minimal", "low", "medium", "high", "xhigh", "max"], {
		description: spawnCopy.paramDescriptions.thinking,
	}),
);
const SpawnToolsField = Type.Optional(Type.Array(Type.String(), { description: spawnCopy.paramDescriptions.tools }));
const SpawnTimeoutField = Type.Optional(
	Type.Integer({ minimum: 1, description: spawnCopy.paramDescriptions.timeoutMs }),
);

export function buildSpawnParamsSchema(): ReturnType<typeof Type.Object> {
	return Type.Object({
		prompt: SpawnPromptField,
		label: SpawnLabelField,
		model: SpawnModelField,
		thinking: SpawnThinkingField,
		tools: SpawnToolsField,
		timeoutMs: SpawnTimeoutField,
		resume: Type.Optional(Type.String({ description: spawnCopy.paramDescriptions.resume })),
		persistent: Type.Optional(Type.Boolean({ description: spawnCopy.paramDescriptions.persistent })),
	});
}

export const SpawnParamsSchema = buildSpawnParamsSchema();

export const StopParamsSchema = Type.Object({
	agent_id: Type.String({ description: TOOL_COPY.agent_stop.paramDescriptions.agent_id }),
});

export const SendParamsSchema = Type.Object({
	to: Type.String({ description: TOOL_COPY.agent_send.paramDescriptions.to }),
	message: Type.String(),
});
