/** 子代理默认配置：读取全局与项目 settings.json 的 pi-subagent 段。 */

import { readFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const SUBAGENT_SETTINGS_KEY = "pi-subagent";
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type SubagentThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface SubagentSettings {
	model?: string;
	thinking?: SubagentThinkingLevel;
	error?: string;
}

export interface SubagentSettingsOptions {
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	homeDir?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expandHome(value: string, homeDir: string): string {
	if (value === "~") return homeDir;
	if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(homeDir, value.slice(2));
	return value;
}

function readSettingsFile(filePath: string): Record<string, unknown> | undefined {
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function parseSection(section: Record<string, unknown> | undefined): SubagentSettings {
	if (!section) return {};
	const result: SubagentSettings = {};
	if (section.model !== undefined && section.model !== null) {
		if (typeof section.model !== "string" || !section.model.trim()) {
			return {
				error: `Invalid "${SUBAGENT_SETTINGS_KEY}.model" in settings.json: expected a non-empty model string (provider/modelId or model name).`,
			};
		}
		result.model = section.model.trim();
	}
	if (section.thinking !== undefined && section.thinking !== null) {
		const thinking = typeof section.thinking === "string" ? section.thinking.trim().toLowerCase() : "";
		if (!(THINKING_LEVELS as readonly string[]).includes(thinking)) {
			return {
				error: `Invalid "${SUBAGENT_SETTINGS_KEY}.thinking" in settings.json: expected one of ${THINKING_LEVELS.join(", ")}.`,
			};
		}
		result.thinking = thinking as SubagentThinkingLevel;
	}
	return result;
}

/**
 * 读取子代理默认配置；项目 `.pi/settings.json` 按字段覆盖全局设置。
 * 文件不存在或无法解析时视为未配置；段或字段非法时返回 error，由调用方显式报错。
 */
export function loadSubagentSettings(options: SubagentSettingsOptions = {}): SubagentSettings {
	const env = options.env ?? process.env;
	const homeDir = options.homeDir ?? os.homedir();
	const agentDir = env.PI_CODING_AGENT_DIR
		? expandHome(env.PI_CODING_AGENT_DIR, homeDir)
		: path.join(homeDir, ".pi", "agent");
	const candidates = [path.join(agentDir, "settings.json")];
	if (options.cwd) candidates.push(path.join(options.cwd, ".pi", "settings.json"));

	let merged: Record<string, unknown> | undefined;
	for (const filePath of candidates) {
		const raw = readSettingsFile(filePath);
		if (!raw || !(SUBAGENT_SETTINGS_KEY in raw)) continue;
		const section = raw[SUBAGENT_SETTINGS_KEY];
		if (!isRecord(section)) {
			return {
				error: `Invalid "${SUBAGENT_SETTINGS_KEY}" setting in settings.json: expected an object.`,
			};
		}
		merged = { ...merged, ...section };
	}
	return parseSection(merged);
}
