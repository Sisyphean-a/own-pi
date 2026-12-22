import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CHILD_GUIDANCE, MODEL_GUIDANCE } from "./copy.ts";
import { HAS_PARENT } from "./environment.ts";
import { resolveModel } from "./model.ts";
import { loadSubagentSettings } from "./settings.ts";
import { adoptOrCreate } from "./extension-state.ts";
import {
	registerNotificationRenderer,
	registerSessionEvents,
	registerToolResultGuard,
} from "./lifecycle.ts";
import { registerSendTool } from "./tools/send.ts";
import { registerSpawnTool } from "./tools/spawn.ts";
import { registerStopTool } from "./tools/stop.ts";

export { buildSpawnParamsSchema } from "./schemas.ts";
export { onChildMessage } from "./message-router.ts";
export { scheduleOrphanFallback } from "./extension-state.ts";
export { pumpQueue, startSpawn } from "./queue.ts";
export { treeWidget } from "./surfaces.ts";
export { scanRunningUsage, startUsageScan, stopUsageScan, sweepUsage } from "./usage-scan.ts";

export default function piSubagent(pi: ExtensionAPI): void {
	registerToolResultGuard(pi);
	const state = adoptOrCreate(pi);
	registerSpawnTool(pi, state);
	registerStopTool(pi, state);
	registerSendTool(pi, state);
	registerNotificationRenderer(pi);
	registerSessionEvents(pi, state);

	pi.on("before_agent_start", (event, ctx) => {
		const { sections, selectedTools } = event.systemPromptOptions;
		if (HAS_PARENT) sections.subagent_task = CHILD_GUIDANCE;
		if (!selectedTools?.includes("agent_spawn")) return;

		const settings = loadSubagentSettings({ cwd: ctx.cwd });
		const resolved = settings.error ? settings : resolveModel(ctx.modelRegistry, ctx.model, settings.model);
		if (resolved.error) {
			sections.subagent_defaults = "agent_spawn 默认配置不可用：" + resolved.error;
			return;
		}
		sections.subagent_defaults =
			`agent_spawn 默认模型：${resolved.model ?? "未指定"}；思考等级：${settings.thinking ?? pi.getThinkingLevel()}。` +
			MODEL_GUIDANCE;
	});
}
