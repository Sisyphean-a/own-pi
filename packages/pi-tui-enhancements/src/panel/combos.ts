import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const thinkingLevels: ModelThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

type Scope = "全局" | "项目";

export type Combo = {
  scope: Scope;
  name: string;
  provider: string;
  modelId: string;
  thinkingLevel: ModelThinkingLevel;
  model: Model<Api> | undefined;
  supportedThinkingLevels: ModelThinkingLevel[];
};

type ComboConfig = {
  provider: string;
  modelId: string;
  thinkingLevel: ModelThinkingLevel;
};

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isThinkingLevel(value: unknown): value is ModelThinkingLevel {
  return typeof value === "string" && thinkingLevels.includes(value as ModelThinkingLevel);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readConfigFile(path: string) {
  const source = existsSync(path) ? readFileSync(path, "utf8") : "{}";

  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(`无法解析组合配置 ${path}：${formatError(error)}`);
  }

  if (!isJsonObject(parsed)) {
    throw new Error(`组合配置 ${path} 必须是 JSON 对象`);
  }

  const config: Record<string, ComboConfig> = Object.create(null);
  for (const [name, value] of Object.entries(parsed)) {
    if (!name.trim()) throw new Error(`组合配置 ${path} 包含空名称`);
    if (!isJsonObject(value)) {
      throw new Error(`组合“${name}”在 ${path} 中必须是对象`);
    }

    const provider = value.provider;
    const modelId = value.model ?? value.modelId;
    const level = value.thinkingLevel;
    if (typeof provider !== "string" || !provider.trim()) {
      throw new Error(`组合“${name}”缺少有效的 provider：${path}`);
    }
    if (typeof modelId !== "string" || !modelId.trim()) {
      throw new Error(`组合“${name}”缺少有效的 model：${path}`);
    }
    if (!isThinkingLevel(level)) {
      throw new Error(`组合“${name}”的 thinkingLevel 无效：${path}`);
    }

    config[name] = {
      provider: provider.trim(),
      modelId: modelId.trim(),
      thinkingLevel: level,
    };
  }

  return { config, raw: parsed };
}

export function getComboConfigPaths(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">): string[] {
  const paths = [join(getAgentDir(), "quick-panel.json")];
  if (ctx.isProjectTrusted()) {
    paths.push(join(ctx.cwd, CONFIG_DIR_NAME, "quick-panel.json"));
  }
  return paths;
}

export function loadCombos(ctx: ExtensionContext): Combo[] {
  const merged: Record<string, ComboConfig & { scope: Scope }> = Object.create(null);
  for (const [index, path] of getComboConfigPaths(ctx).entries()) {
    for (const [name, config] of Object.entries(readConfigFile(path).config)) {
      merged[name] = { ...config, scope: index === 0 ? "全局" : "项目" };
    }
  }

  const modelsByKey = new Map(
    ctx.modelRegistry.getAvailable().map((model) => [`${model.provider}/${model.id}`, model]),
  );

  return Object.entries(merged)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, config]) => {
      const model = modelsByKey.get(`${config.provider}/${config.modelId}`);
      return {
        name,
        scope: config.scope,
        provider: config.provider,
        modelId: config.modelId,
        thinkingLevel: config.thinkingLevel,
        model,
        supportedThinkingLevels: model ? getSupportedThinkingLevels(model) : [],
      };
    });
}

export async function manageCombo(ctx: ExtensionContext, models: Model<Api>[], combo?: Combo, remove = false) {
  const { ui } = ctx;
  const scope = combo?.scope ?? (ctx.isProjectTrusted() ? await ui.select("保存位置", ["全局", "项目"]) : "全局");
  if (!scope) return;
  let replacement: { name: string; model: Model<Api>; level: ModelThinkingLevel } | undefined;
  if (remove && combo) {
    if (!await ui.confirm("删除组合", `确定删除${scope}组合“${combo.name}”？`)) return;
  } else {
    if (!models.length) throw new Error("没有可用模型");
    const input = await ui.input(combo ? `编辑“${combo.name}” · 留空保留原名` : "新建组合 · 名称");
    if (input === undefined) return;
    const name = input.trim() || combo?.name;
    if (!name || /[\x00-\x1f\x7f]/.test(name)) throw new Error("请输入有效组合名称");
    const choices = [...models];
    const current = choices.findIndex(m => m.provider === combo?.provider && m.id === combo.modelId);
    if (current > 0) choices.unshift(...choices.splice(current, 1));
    const labels = choices.map(m => `${m.provider}/${m.id}`);
    const selected = await ui.select(`${name} · 选择模型`, labels);
    if (!selected) return;
    const model = choices[labels.indexOf(selected)]!;
    const levels = [...getSupportedThinkingLevels(model)];
    const preferred = combo?.thinkingLevel ?? ctx.thinkingLevel;
    if (preferred && levels.includes(preferred)) levels.unshift(...levels.splice(levels.indexOf(preferred), 1));
    const answer = await ui.select(`${name} · ${selected} · 选择思考等级并保存`, levels);
    const level = levels.find(value => value === answer);
    if (!level) return;
    replacement = { name, model, level };
  }

  // 对话期间配置和项目信任状态可能变化，提交时重新读取。
  const paths = getComboConfigPaths(ctx);
  const path = paths[scope === "项目" ? 1 : 0];
  if (!path) throw new Error("项目未受信任，无法修改项目组合");
  const { config, raw } = readConfigFile(path);
  const previous = combo && config[combo.name];
  if (combo && (!previous || previous.provider !== combo.provider || previous.modelId !== combo.modelId || previous.thinkingLevel !== combo.thinkingLevel)) {
    throw new Error("组合已变更，请重新选择");
  }
  const original = combo && raw[combo.name];
  if (combo) delete raw[combo.name];
  if (replacement) {
    const { name, model, level } = replacement;
    if (Object.hasOwn(raw, name)) throw new Error(`${scope}组合“${name}”已存在`);
    if (scope === "全局" && paths[1] && readConfigFile(paths[1]).config[name]) {
      throw new Error(`项目中已有同名组合“${name}”，请换个名称`);
    }
    const entry = isJsonObject(original) ? original : {};
    delete entry.modelId;
    Object.defineProperty(raw, name, { enumerable: true, value: { ...entry, provider: model.provider, model: model.id, thinkingLevel: level } });
  }
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(raw, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
  ui.notify(replacement ? `已保存${scope}组合：${replacement.name}` : `已删除${scope}组合：${combo?.name}`, "info");
}
