/** 运行环境常量：会话目录、树内身份、深度上限与超时常量。 */

import * as os from "node:os";
import * as path from "node:path";
import { readDepth } from "./agent-process.ts";

function expandTilde(p: string): string {
	return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

function resolveSubagentSessionDir(): string {
	const override = process.env.PI_SUBAGENT_SESSION_DIR;
	if (override) return expandTilde(override);
	const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
	return path.join(expandTilde(agentDir), "subagent-sessions");
}

export const SUBAGENT_SESSION_DIR = resolveSubagentSessionDir();

export const MY_AGENT_ID = process.env.PI_SUBAGENT_AGENT_ID ?? "";

export const HAS_PARENT = MY_AGENT_ID !== "";

export const MY_DEPTH = readDepth(process.env.PI_SUBAGENT_DEPTH);

export const MAX_DEPTH = readDepth(process.env.PI_SUBAGENT_MAX_DEPTH, 1);

export const REDELIVERY_DELAY_MS = 500;

export const USAGE_SCAN_INTERVAL_MS = 5000;

export const USAGE_SCAN_TIMEOUT_MS = 2000;

export const ORPHAN_GRACE_MS = 120_000;

export const SHUTDOWN_BILL_TIMEOUT_MS = 1500;

export const SHUTDOWN_BILL_WAIT_MS = 2000;
