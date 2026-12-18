import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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
}
