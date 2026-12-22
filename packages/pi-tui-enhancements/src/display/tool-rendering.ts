import {
  renderDiff,
  ToolExecutionComponent,
} from "@earendil-works/pi-coding-agent";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { Container, sliceByColumn, Text, visibleWidth } from "@earendil-works/pi-tui";
import {
  canJoinToolGroup,
  compactToolFrameWithSource,
  countTextLines,
  firstLinePreview,
  formatCommandInputMetric,
  formatOutputMetric,
  getCollapsedContentLineLimit,
  isBuiltInTool,
  isCommandInputActive,
  shouldCompact,
} from "./tool-policy.ts";

type Theme = {
  bold(text: string): string;
  fg(color: string, text: string): string;
};

type ToolContent = { type?: string; text?: string };
type ToolResult = { content?: ToolContent[]; details?: Record<string, unknown> };
type ToolResultOptions = { expanded: boolean; isPartial: boolean };
type CallComponent = {
  setText(text: string): void;
  setSuffix?(suffix: string): void;
};
type ToolRenderState = {
  leanCallComponent?: CallComponent;
  leanCallText?: string;
  leanCallSuffix?: string;
  leanCommandLines?: number;
  leanCommandInputActive?: boolean;
  leanOutputLines?: number;
  leanErrorText?: string;
};
type ToolRenderContext = {
  args?: unknown;
  argsComplete?: boolean;
  cwd?: string;
  executionStarted?: boolean;
  expanded?: boolean;
  isError?: boolean;
  isPartial?: boolean;
  state?: ToolRenderState;
};
type ToolCallRenderer = (args: unknown, theme: Theme, context?: ToolRenderContext) => unknown;
type ToolResultRenderer = (
  result: ToolResult,
  options: ToolResultOptions,
  theme: Theme,
  context?: ToolRenderContext,
) => unknown;

type ToolDefinitionShape = {
  label?: unknown;
  parameters?: { properties?: Record<string, { type?: unknown }> };
};

type ToolComponent = {
  builtInToolDefinition?: unknown;
  expanded?: unknown;
  toolDefinition?: ToolDefinitionShape & { renderShell?: unknown };
  toolName: string;
  getRenderShell?: () => unknown;
};

type ToolExecutionPrototype = {
  getCallRenderer(this: ToolComponent): ToolCallRenderer | undefined;
  getResultRenderer(this: ToolComponent): ToolResultRenderer | undefined;
  getRenderShell(this: ToolComponent): unknown;
  render(this: ToolComponent, width: number): string[];
  handleMouse(this: ToolComponent, event: unknown): unknown;
};

type Renderable = { render(width: number): string[] };
type ChildLinesEntry =
  | { kind: "lines"; lines: readonly string[] }
  | { kind: "nested"; childLines: ChildLinesLike };
type ChildLinesLike = {
  width: number;
  children: Renderable[];
  entries: ChildLinesEntry[];
  height: number;
  joinLines(): readonly string[];
};
type ContainerMouseChild = { component: Renderable; height: number };
type LegacyChildLines = { width: number; children: Renderable[]; parts: readonly (readonly string[])[]; lines: readonly string[] };
type ContainerLike = {
  children: Renderable[];
  mouseLayout?: { width: number; children: ContainerMouseChild[] };
  childLines?: LegacyChildLines | ChildLinesLike;
};
type ContainerPrototype = {
  render(this: ContainerLike, width: number): string[];
};
type RenderChildLines = (this: ContainerLike, width: number) => ChildLinesLike;
type RenderAwareToolComponent = ToolComponent & {
  [TOOL_PREVIOUS]?: ToolComponent;
};

/** Pi fullscreen 鼠标事件在命中测试链路中携带的坐标。 */
type PaintedMouseEvent = {
  x: number;
  y: number;
  width: number;
  height: number;
  screenX: number;
  screenY: number;
  [key: string]: unknown;
};
type PaintedRowTarget = { component: Renderable; y: number; frameHeight: number };
/** 紧凑帧已改变的绘制行到真实子组件坐标的映射；宽度不匹配时失效。 */
type ToolMouseMap = { width: number; rows: (PaintedRowTarget | undefined)[] };
type MouseAwareToolComponent = ToolComponent & { [TOOL_MOUSE_MAP]?: ToolMouseMap };

const LEGACY_TOOL_PATCH = Symbol.for("pi.lean-tool-display.tool-renderers.v1");
const TOOL_PATCH = Symbol.for("pi.lean-tool-display.tool-renderers.v2");
const LEGACY_CONTAINER_PATCH = Symbol.for("pi.lean-tool-display.container-groups.v1");
const CONTAINER_PATCH = Symbol.for("pi.lean-tool-display.container-groups.v2");
const TOOL_PREVIOUS = Symbol.for("pi.lean-tool-display.tool-previous.v1");
const TOOL_MOUSE_MAP = Symbol.for("pi.lean-tool-display.tool-mouse-map.v1");
const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const OSC133_PATTERN = /\x1b\]133;[ABC](?:\x07|\x1b\\)/g;

type Patched<T> = T & Record<PropertyKey, unknown>;
type ToolRendererPatch = {
  originalCallRenderer: ToolExecutionPrototype["getCallRenderer"];
  originalResultRenderer: ToolExecutionPrototype["getResultRenderer"];
  originalRenderShell: ToolExecutionPrototype["getRenderShell"];
  originalRender: ToolExecutionPrototype["render"];
  originalHandleMouse: ToolExecutionPrototype["handleMouse"];
};
type ContainerPatch =
  | { kind: "render"; originalRender: ContainerPrototype["render"] }
  | { kind: "childLines"; symbol: symbol; originalRenderChildLines: RenderChildLines };
type LegacyContainerPatch = { originalRender?: ContainerPrototype["render"] };

// Rule: 折叠调用行只能占一行，超出宽度时截断命令本体并保留默认后缀，
// 让命令规模与输出规模在窄终端里也能看见。
// Failure: 裁剪必须用 sliceByColumn 而非 truncateToWidth。truncateToWidth 会在
// 截断处插入 \x1b[0m，而工具行背景由 Pi 的 Box 铺在整行外层，行内一个完整 reset
// 就会让省略号、行数后缀和尾部空白掉回应用底色，形成半行深色块。
export function formatCompactCallLine(text: string, suffix: string, width: number): string[] {
  if (width <= 0) return [];
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const suffixWidth = visibleWidth(suffix);
  if (suffixWidth >= width) {
    return [sliceByColumn(suffix, 0, width, true)];
  }
  const budget = width - suffixWidth;
  if (visibleWidth(firstLine) <= budget) {
    return [firstLine + suffix];
  }
  const clipped = budget > 1 ? sliceByColumn(firstLine, 0, budget - 1, true) : "";
  return [`${clipped}…${suffix}`];
}

class CompactCallText {
  suffix = "";
  text: string;

  constructor(text: string) {
    this.text = text;
  }

  setText(text: string): void {
    this.text = text;
  }

  setSuffix(suffix: string): void {
    this.suffix = suffix;
  }

  render(width: number): string[] {
    return formatCompactCallLine(this.text, this.suffix, width);
  }

  invalidate(): void {}
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function getRawText(result: ToolResult): string {
  return (result.content ?? [])
    .filter((block): block is ToolContent & { type: "text"; text: string } =>
      block.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

function formatToolName(toolName: string): string {
  return toolName
    .replace(/^context_mode_ctx_/, "ctx ")
    .replace(/^context_mode_/, "ctx ")
    .replace(/^context-mode_ctx_/, "ctx ")
    .replace(/^context-mode_/, "ctx ")
    .replace(/^codegraph_codegraph_/, "graph ")
    .replace(/^codegraph_/, "graph ")
    .replace(/_/g, " ");
}

// 主参数候选顺序:优先常见主输入字段,其余按 schema 声明顺序。
const PRIMARY_KEYS = [
  "query",
  "task",
  "path",
  "file_path",
  "command",
  "url",
  "tool",
  "server",
  "search",
  "description",
  "action",
];

function getSchemaStringKeys(toolDefinition: ToolDefinitionShape | undefined): string[] {
  const properties = toolDefinition?.parameters?.properties;
  if (!properties) return [];
  return Object.keys(properties).filter((key) => properties[key]?.type === "string");
}

// Rule: 优先用注册元数据(JSON Schema)确定主参数;无 schema 时回退到参数名白名单。
function pickPrimaryKey(
  toolDefinition: ToolDefinitionShape | undefined,
  args: Record<string, unknown>,
): string | undefined {
  const schemaKeys = getSchemaStringKeys(toolDefinition);
  if (schemaKeys.length > 0) {
    const ordered = [
      ...PRIMARY_KEYS.filter((key) => schemaKeys.includes(key)),
      ...schemaKeys.filter((key) => !PRIMARY_KEYS.includes(key)),
    ];
    return ordered.find((key) => getTextArgument(args[key]) !== undefined);
  }
  return PRIMARY_KEYS.find((key) => getTextArgument(args[key]) !== undefined);
}

// Rule: 显示名优先取注册 label(MCP 工具为 "MCP: 真实工具名"),
// 剥掉服务器前缀;无 label 时才回退到工具名字符串处理。
function formatToolTitle(toolName: string, toolDefinition: ToolDefinitionShape | undefined): string {
  const label = typeof toolDefinition?.label === "string" ? toolDefinition.label.trim() : "";
  if (!label || label === "MCP") return formatToolName(toolName);
  return label.replace(/^MCP:\s*/i, "").replace(/_/g, " ");
}

function getPathDisplay(rawPath: string, cwd?: string): { fileName: string; relativePath: string } {
  const path = rawPath.replace(/^@/, "");
  const absolutePath = cwd && !isAbsolute(path) ? resolve(cwd, path) : path;
  const relativePath = (cwd ? relative(cwd, absolutePath) || "." : path).split(sep).join("/");
  return { fileName: basename(absolutePath), relativePath };
}

function formatReadRange(args: Record<string, unknown>): string {
  const hasOffset = typeof args.offset === "number" && args.offset > 0;
  const offset = hasOffset ? Math.floor(args.offset as number) : 1;
  const limit = typeof args.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : undefined;
  if (!hasOffset && limit === undefined) {
    return "";
  }
  return ` · lines ${offset}–${limit === undefined ? "…" : offset + limit - 1}`;
}

function formatPathCall(
  toolName: string,
  rawPath: string,
  theme: Theme,
  cwd?: string,
  suffix = "",
): Text {
  const { fileName, relativePath } = getPathDisplay(rawPath, cwd);
  const pathLabel = relativePath === fileName ? "" : ` · ${relativePath}`;
  return new Text(
    theme.fg("toolTitle", theme.bold(`${toolName} `)) +
      theme.fg("accent", fileName) +
      theme.fg("muted", pathLabel + suffix),
    0,
    0,
  );
}

function formatReadCall(args: Record<string, unknown>, theme: Theme, cwd?: string): Text {
  const rawPath = typeof args.path === "string"
    ? args.path
    : typeof args.file_path === "string"
      ? args.file_path
      : "";
  if (!rawPath) {
    return new Text(theme.fg("toolTitle", theme.bold("read")), 0, 0);
  }
  return formatPathCall("read", rawPath, theme, cwd, formatReadRange(args));
}

function getTextArgument(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function formatShellCall(
  toolName: "bash" | "powershell",
  args: Record<string, unknown>,
  theme: Theme,
  expanded = false,
): Text | CompactCallText {
  const command = typeof args.command === "string" ? args.command : "";
  const preview = expanded ? command : firstLinePreview(command).text;
  const prompt = toolName === "powershell" ? "PS>" : "$";
  const timeout = typeof args.timeout === "number" && args.timeout > 0
    ? theme.fg("muted", ` (timeout ${args.timeout}s)`)
    : "";
  const text = theme.fg("toolTitle", theme.bold(`${prompt} `)) +
    theme.fg("accent", preview || "…") +
    timeout;
  return expanded ? new Text(text, 0, 0) : new CompactCallText(text);
}

function formatCustomCall(
  toolName: string,
  toolDefinition: ToolDefinitionShape | undefined,
  args: Record<string, unknown>,
  theme: Theme,
  cwd?: string,
): Text | CompactCallText {
  const title = formatToolTitle(toolName, toolDefinition);
  const primaryKey = pickPrimaryKey(toolDefinition, args);
  const primaryValue = primaryKey ? getTextArgument(args[primaryKey]) : undefined;
  if (primaryValue) {
    if (primaryKey === "path" || primaryKey === "file_path") {
      return formatPathCall(title, primaryValue, theme, cwd);
    }
    const suffix = primaryKey === "language" && typeof args.code === "string" ? " code" : "";
    const preview = firstLinePreview(primaryValue).text;
    return new CompactCallText(
      theme.fg("toolTitle", theme.bold(`${title} `)) + theme.fg("accent", preview + suffix),
    );
  }

  const query = getTextArgument(args.query)
    ?? (Array.isArray(args.queries)
      ? args.queries.map(getTextArgument).filter((value): value is string => Boolean(value)).join(" · ")
      : undefined);
  const summary = query
    ?? getTextArgument(args.task)
    ?? getTextArgument(args.command)
    ?? getTextArgument(args.url)
    ?? getTextArgument(args.tool)
    ?? getTextArgument(args.server)
    ?? getTextArgument(args.search)
    ?? getTextArgument(args.description)
    ?? getTextArgument(args.action)
    ?? (getTextArgument(args.language) && typeof args.code === "string"
      ? `${args.language} code`
      : undefined);
  if (summary) {
    return new CompactCallText(
      theme.fg("toolTitle", theme.bold(`${title} `)) + theme.fg("accent", firstLinePreview(summary).text),
    );
  }

  const fields = Object.keys(args).filter((name) => name !== "code" && name !== "content" && name !== "args");
  const suffix = fields.length === 0 ? "" : ` (${fields.length} args)`;
  return new Text(
    theme.fg("toolTitle", theme.bold(title)) + theme.fg("muted", suffix),
    0,
    0,
  );
}

function formatCall(
  toolName: string,
  toolDefinition: ToolDefinitionShape | undefined,
  args: unknown,
  theme: Theme,
  context?: ToolRenderContext,
): Text | CompactCallText {
  const record = asRecord(args);
  if (toolName === "read") {
    return formatReadCall(record, theme, context?.cwd);
  }
  if (toolName === "bash" || toolName === "powershell") {
    return formatShellCall(toolName, record, theme, context?.expanded === true);
  }
  return formatCustomCall(toolName, toolDefinition, record, theme, context?.cwd);
}

function setCallText(component: CallComponent, text: string, suffix: string): void {
  if (component.setSuffix) {
    component.setText(text);
    component.setSuffix(suffix);
    return;
  }
  component.setText(text + suffix);
}

function refreshCallComponent(state: ToolRenderState, theme: Theme): void {
  if (!state.leanCallComponent || state.leanCallText === undefined) return;

  if (state.leanCommandLines !== undefined) {
    const metric = state.leanCommandInputActive
      ? formatCommandInputMetric(state.leanCommandLines)
      : formatOutputMetric(state.leanOutputLines);
    const metrics = metric ? theme.fg("muted", ` ${metric}`) : "";
    const error = state.leanErrorText
      ? theme.fg("error", ` (error: ${state.leanErrorText})`)
      : "";
    setCallText(state.leanCallComponent, state.leanCallText, metrics + error);
    return;
  }

  setCallText(state.leanCallComponent, state.leanCallText, state.leanCallSuffix ?? "");
}

function rememberCallComponent(
  component: unknown,
  args: unknown,
  theme: Theme,
  context?: ToolRenderContext,
): unknown {
  const state = context?.state;
  const componentRecord = asRecord(component);
  const text = componentRecord.text;
  const setText = componentRecord.setText;
  if (!state || typeof text !== "string" || typeof setText !== "function") {
    return component;
  }

  const command = asRecord(args).command;
  state.leanCommandLines = typeof command === "string" && command.length > 0
    ? countTextLines(command)
    : undefined;
  state.leanCommandInputActive = state.leanCommandLines !== undefined &&
    isCommandInputActive(context ?? {});
  state.leanCallComponent = component as CallComponent;
  state.leanCallText = text;
  refreshCallComponent(state, theme);
  return component;
}

function updateCallSuffix(context: ToolRenderContext | undefined, suffix: string, theme: Theme): void {
  const state = context?.state;
  if (!state) return;
  state.leanCallSuffix = suffix;
  refreshCallComponent(state, theme);
}

function updateCommandResult(
  context: ToolRenderContext | undefined,
  theme: Theme,
  outputLines: number | undefined,
  errorText?: string,
): void {
  const state = context?.state;
  if (!state || state.leanCommandLines === undefined) return;
  state.leanOutputLines = outputLines;
  state.leanErrorText = errorText;
  refreshCallComponent(state, theme);
}

function formatLineCountSuffix(lines: number, theme: Theme): string {
  return theme.fg("muted", ` (${lines} ${lines === 1 ? "line" : "lines"})`);
}

function resultOutputLineCount(result: ToolResult): number {
  const truncation = asRecord(result.details?.truncation);
  if (typeof truncation.totalLines === "number" && truncation.totalLines >= 0) {
    return Math.floor(truncation.totalLines);
  }
  if (typeof truncation.outputLines === "number" && truncation.outputLines >= 0) {
    return Math.floor(truncation.outputLines);
  }
  return countTextLines(getRawText(result));
}

function emptyResult(): Text {
  return new Text("", 0, 0);
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((item) => item.trim())?.trim() ?? "tool failed";
  return line.length > 240 ? `${line.slice(0, 239)}...` : line;
}

function compactResult(
  result: ToolResult,
  options: ToolResultOptions,
  theme: Theme,
  context?: ToolRenderContext,
): Text {
  const rawOutput = getRawText(result);
  const output = rawOutput.trim();
  const commandCall = context?.state?.leanCommandLines !== undefined;
  if (commandCall) {
    const outputLines = options.isPartial && rawOutput.length === 0
      ? undefined
      : resultOutputLineCount(result);
    updateCommandResult(
      context,
      theme,
      outputLines,
      context?.isError ? firstLine(output) : undefined,
    );
    if (context?.isError) return emptyResult();
  } else {
    if (options.isPartial) {
      updateCallSuffix(context, "", theme);
      return emptyResult();
    }
    if (context?.isError) {
      updateCallSuffix(context, theme.fg("error", ` (error: ${firstLine(output)})`), theme);
      return emptyResult();
    }
    updateCallSuffix(context, formatLineCountSuffix(resultOutputLineCount(result), theme), theme);
  }

  if (options.isPartial) return emptyResult();

  if (options.expanded) {
    return new Text(
      output ? theme.fg("toolOutput", output) : theme.fg("muted", "completed"),
      0,
      0,
    );
  }
  return emptyResult();
}

function compactEditResult(
  result: ToolResult,
  options: ToolResultOptions,
  theme: Theme,
  context?: ToolRenderContext,
): Text {
  if (options.isPartial || context?.isError) {
    return compactResult(result, options, theme, context);
  }

  const diff = typeof result.details?.diff === "string" ? result.details.diff : undefined;
  const lines = diff ? countTextLines(diff) : 0;
  updateCallSuffix(context, formatLineCountSuffix(lines, theme), theme);
  if (options.expanded && diff) {
    return new Text(renderDiff(diff), 0, 0);
  }
  return emptyResult();
}

function compactWriteResult(
  result: ToolResult,
  options: ToolResultOptions,
  theme: Theme,
  context?: ToolRenderContext,
): Text {
  if (options.isPartial || context?.isError) {
    return compactResult(result, options, theme, context);
  }

  const content = typeof asRecord(context?.args).content === "string"
    ? asRecord(context?.args).content as string
    : "";
  const lines = countTextLines(content);
  updateCallSuffix(context, formatLineCountSuffix(lines, theme), theme);
  if (options.expanded && content) {
    const numberedAdditions = content
      .split(/\r?\n/)
      .map((line, index) => `+${index + 1} ${line}`)
      .join("\n");
    return new Text(renderDiff(numberedAdditions), 0, 0);
  }
  return emptyResult();
}


function isMcpTool(component: ToolComponent): boolean {
  const label = typeof component.toolDefinition?.label === "string" ? component.toolDefinition.label : "";
  return label === "MCP" || label.startsWith("MCP:");
}

function isAdjacentToToolGroup(component: ToolComponent): boolean {
  const previous = (component as RenderAwareToolComponent)[TOOL_PREVIOUS];
  return Boolean(previous && canJoinToolGroup(previous) && canJoinToolGroup(component));
}

function removeTrailingBlankLines(lines: string[]): number {
  let removed = 0;
  while (lines.length > 0 && stripControlSequences(lines[lines.length - 1]).trim().length === 0) {
    lines.pop();
    removed++;
  }
  return removed;
}

/**
 * 与 Pi 的 `dispatchMouseEvent` 保持同一结果形状：容器转发子组件事件时，
 * capture/focus 必须指向真正的子组件，否则全屏拖动与聚焦会落在外层容器上。
 */
function dispatchPaintedMouseEvent(component: Renderable, event: PaintedMouseEvent): unknown {
  const handler = (component as { handleMouse?: (event: PaintedMouseEvent) => unknown }).handleMouse;
  if (typeof handler !== "function") return undefined;

  const result = handler.call(component, event) as Record<string, unknown> | undefined;
  if (!result) return undefined;
  if ("target" in result) {
    return result.focus && (component as { handleInput?: unknown }).handleInput
      ? { ...result, focusTarget: component }
      : result;
  }
  if (!result.handled && !result.capture && !result.focus) return undefined;
  return {
    ...result,
    handled: true,
    ...(result.focus ? { focusTarget: component } : {}),
    target: {
      component,
      originX: event.screenX - event.x,
      originY: event.screenY - event.y,
      width: event.width,
      height: event.height,
    },
  };
}

function childLinesEntryHeight(entry: ChildLinesEntry | undefined): number {
  if (!entry) return 0;
  return entry.kind === "lines" ? entry.lines.length : entry.childLines.height;
}

function isChildLines(value: ContainerLike["childLines"]): value is ChildLinesLike {
  return Boolean(value && "entries" in value && Array.isArray((value as ChildLinesLike).entries));
}

function toolChildLayout(component: ToolComponent, width: number): ContainerMouseChild[] | undefined {
  const container = component as unknown as ContainerLike;
  if (container.mouseLayout?.width === width) return container.mouseLayout.children;
  const childLines = container.childLines;
  if (!isChildLines(childLines) || childLines.width !== width) return undefined;
  return childLines.children.map((child, index) => ({
    component: child,
    height: childLinesEntryHeight(childLines.entries[index]),
  }));
}

/**
 * 把紧凑后保留的原始行下标还原为紧凑前帧里各子组件的行坐标。
 *
 * Failure: 帧结构与紧凑前渲染不一致时放弃映射，退回 Pi 原有命中测试。
 */
function buildToolMouseMap(
  component: ToolComponent,
  width: number,
  frameLineCount: number,
  sourceIndexes: number[],
): ToolMouseMap | undefined {
  const layout = toolChildLayout(component, width);
  if (!layout) return undefined;

  const targets: (PaintedRowTarget | undefined)[] = [];
  for (const child of layout) {
    for (let line = 0; line < child.height; line++) {
      targets.push({ component: child.component, y: line, frameHeight: child.height });
    }
  }
  if (targets.length !== frameLineCount) return undefined;
  return { width, rows: sourceIndexes.map((index) => targets[index]) };
}

function trimTrailingBlankEntries(
  entries: ChildLinesEntry[],
  mouseChildren: ContainerMouseChild[],
): boolean {
  let changed = false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.kind === "nested") {
      if (entry.childLines.height > 0) break;
      continue;
    }
    let end = entry.lines.length;
    while (end > 0 && stripControlSequences(entry.lines[end - 1] ?? "").trim().length === 0) end--;
    if (end < entry.lines.length) {
      const delta = entry.lines.length - end;
      entries[index] = { kind: "lines", lines: entry.lines.slice(0, end) };
      const mouseChild = mouseChildren[index];
      if (mouseChild) mouseChild.height -= delta;
      changed = true;
    }
    if (end > 0) break;
  }
  return changed;
}

function createChildLines(raw: ChildLinesLike, width: number, entries: ChildLinesEntry[]): ChildLinesLike {
  const Ctor = (raw as unknown as {
    constructor: new (width: number, children: Renderable[], entries: ChildLinesEntry[]) => ChildLinesLike;
  }).constructor;
  return new Ctor(width, raw.children, entries);
}

function restoreLegacyContainerPatch(prototype: Patched<ContainerPrototype>): void {
  for (const key of [CONTAINER_PATCH, LEGACY_CONTAINER_PATCH]) {
    const patch = prototype[key] as LegacyContainerPatch | undefined;
    if (patch && typeof patch.originalRender === "function") {
      prototype.render = patch.originalRender;
    }
    delete prototype[key];
  }
}

/**
 * Effect: groups consecutive visible tool rows; edit and write remain standalone.
 * Guarantee: invisible rows do not split a group, while visible non-tool rows do.
 */
export function installContainerParentTracking(): void {
  const prototype = Container.prototype as unknown as Patched<ContainerPrototype>;
  const currentPatch = prototype[CONTAINER_PATCH] as ContainerPatch | undefined;
  if (currentPatch && "kind" in currentPatch) return;
  if (currentPatch || prototype[LEGACY_CONTAINER_PATCH]) restoreLegacyContainerPatch(prototype);

  const renderChildLinesSymbol = Object.getOwnPropertySymbols(Container.prototype).find(
    (symbol) => symbol.description === "renderChildLines" &&
      typeof prototype[symbol] === "function",
  );
  if (renderChildLinesSymbol) {
    const originalRenderChildLines = prototype[renderChildLinesSymbol] as RenderChildLines;
    prototype[renderChildLinesSymbol] = function renderChildLinesWithToolGroups(
      this: ContainerLike,
      width: number,
    ): ChildLinesLike {
      const raw = originalRenderChildLines.call(this, width);
      if (!this.children.some((child) => child instanceof ToolExecutionComponent)) return raw;

      const entries: ChildLinesEntry[] = [];
      const mouseChildren: ContainerMouseChild[] = [];
      let previousVisibleTool: ToolComponent | undefined;
      let changed = false;
      for (let index = 0; index < raw.entries.length; index++) {
        const entry = raw.entries[index]!;
        const child = raw.children[index]!;
        const tool = child instanceof ToolExecutionComponent ? child as unknown as ToolComponent : undefined;
        const joinsPrevious = Boolean(
          tool && previousVisibleTool && canJoinToolGroup(tool) && canJoinToolGroup(previousVisibleTool),
        );
        if (tool) {
          (tool as RenderAwareToolComponent)[TOOL_PREVIOUS] = joinsPrevious ? previousVisibleTool : undefined;
        }
        const height = childLinesEntryHeight(entry);
        if (joinsPrevious && height > 0 && trimTrailingBlankEntries(entries, mouseChildren)) {
          changed = true;
        }
        entries.push(entry);
        mouseChildren.push({ component: child, height });
        if (height > 0) previousVisibleTool = tool;
      }
      if (!changed) return raw;
      const grouped = createChildLines(raw, width, entries);
      this.childLines = grouped;
      return grouped;
    };
    prototype[CONTAINER_PATCH] = {
      kind: "childLines",
      symbol: renderChildLinesSymbol,
      originalRenderChildLines,
    } satisfies ContainerPatch;
    return;
  }

  const originalRender = prototype.render;
  prototype.render = function renderWithToolGroups(this: ContainerLike, width: number): string[] {
    const lines: string[] = [];
    const mouseChildren: ContainerMouseChild[] = [];
    let previousVisibleTool: ToolComponent | undefined;

    for (const child of this.children) {
      const isTool = child instanceof ToolExecutionComponent;
      const tool = isTool ? child as unknown as ToolComponent : undefined;
      const joinsPrevious = Boolean(
        tool && previousVisibleTool && canJoinToolGroup(tool) && canJoinToolGroup(previousVisibleTool),
      );
      if (tool) {
        (tool as RenderAwareToolComponent)[TOOL_PREVIOUS] = joinsPrevious
          ? previousVisibleTool
          : undefined;
      }

      const childLines = child.render(width);
      if (joinsPrevious && childLines.length > 0) {
        // Rule: 合并的是上一个可见子项末尾的空白行，命中测试高度必须同步回退；
        // 否则 Pi 的 Container.handleMouse 仍按未合并高度累计，点击会落到更早的子项。
        let removed = removeTrailingBlankLines(lines);
        for (let index = mouseChildren.length - 1; index >= 0 && removed > 0; index--) {
          const entry = mouseChildren[index]!;
          const take = Math.min(removed, entry.height);
          entry.height -= take;
          removed -= take;
        }
      }
      mouseChildren.push({ component: child, height: childLines.length });
      for (const line of childLines) lines.push(line);
      if (childLines.length > 0) {
        previousVisibleTool = tool;
      }
    }

    this.mouseLayout = { width, children: mouseChildren };
    // Pi 1.10 及更早版本的 childLines 命中布局。
    this.childLines = {
      width,
      children: mouseChildren.map((child) => child.component),
      parts: mouseChildren.map((child) => Array<string>(child.height).fill("")),
      lines,
    };
    return lines;
  };
  prototype[CONTAINER_PATCH] = { kind: "render", originalRender } satisfies ContainerPatch;
}

export function installToolRenderers(): void {
  const prototype = ToolExecutionComponent.prototype as unknown as Patched<ToolExecutionPrototype>;
  const previousPatch = prototype[TOOL_PATCH] as ToolRendererPatch | undefined;
  if (!previousPatch && prototype[LEGACY_TOOL_PATCH]) {
    return;
  }
  const originalCallRenderer = previousPatch?.originalCallRenderer ?? prototype.getCallRenderer;
  const originalResultRenderer = previousPatch?.originalResultRenderer ?? prototype.getResultRenderer;
  const originalRenderShell = previousPatch?.originalRenderShell ?? prototype.getRenderShell;
  const originalRender = previousPatch?.originalRender ?? prototype.render;
  const originalHandleMouse = previousPatch?.originalHandleMouse ?? prototype.handleMouse;

  prototype.getCallRenderer = function getLeanCallRenderer(this: ToolComponent) {
    if (!shouldCompact(this)) {
      return originalCallRenderer.call(this);
    }
    if (isBuiltInTool(this) && this.toolName !== "read" && this.toolName !== "bash" && this.toolName !== "powershell") {
      const renderer = originalCallRenderer.call(this);
      return renderer
        ? (args, theme, context) => rememberCallComponent(renderer(args, theme, context), args, theme, context)
        : undefined;
    }
    return (args, theme, context) => rememberCallComponent(
      formatCall(this.toolName, this.toolDefinition, args, theme, context),
      args,
      theme,
      context,
    );
  };

  prototype.getResultRenderer = function getLeanResultRenderer(this: ToolComponent) {
    if (!shouldCompact(this)) {
      return originalResultRenderer.call(this);
    }
    if (this.toolName === "edit") {
      return compactEditResult;
    }
    if (this.toolName === "write") {
      return compactWriteResult;
    }
    return compactResult;
  };

  // Effect: MCP adapter defaults to a self-rendered compact surface. Lean replaces its
  // renderers with one-line summaries, so use pi's default shell to retain tool state framing.
  prototype.getRenderShell = function getLeanRenderShell(this: ToolComponent) {
    return shouldCompact(this) && isMcpTool(this) ? "default" : originalRenderShell.call(this);
  };

  // Effect: 折叠态把可分组工具行裁到一行正文；展开态保留 Pi 的完整输出。
  // Rule: 裁剪会移除帧首空白行，绘制行下标与帧内坐标不再一致，
  // 必须同时记录绘制行到真实子组件的映射，否则点击会落到错误的行。
  prototype.render = function renderLeanToolExecution(this: ToolComponent, width: number): string[] {
    const originalLines = originalRender.call(this, width);
    // Rule: self 渲染 shell 自行管理布局，紧凑帧不理解的几何不裁剪。
    if (this.getRenderShell?.() === "self") {
      (this as MouseAwareToolComponent)[TOOL_MOUSE_MAP] = undefined;
      return originalLines;
    }

    const joinsGroup = canJoinToolGroup(this);
    const compacted = compactToolFrameWithSource(
      originalLines,
      joinsGroup && isAdjacentToToolGroup(this),
      getCollapsedContentLineLimit(this),
    );
    const unchanged = compacted.sourceIndexes.length === originalLines.length &&
      compacted.sourceIndexes.every((source, index) => source === index);
    (this as MouseAwareToolComponent)[TOOL_MOUSE_MAP] = unchanged
      ? undefined
      : buildToolMouseMap(this, width, originalLines.length, compacted.sourceIndexes);
    return compacted.lines;
  };

  // Rule: 紧凑帧改变了几何时按记录的映射转发鼠标事件，否则保持 Pi 原生命中测试。
  prototype.handleMouse = function handleLeanToolMouse(this: ToolComponent, event: unknown): unknown {
    const map = (this as MouseAwareToolComponent)[TOOL_MOUSE_MAP];
    const mouse = event as PaintedMouseEvent;
    if (map && map.width === mouse.width) {
      if (mouse.y < 0 || mouse.y >= mouse.height || mouse.y >= map.rows.length) return undefined;
      const target = map.rows[mouse.y];
      if (!target) return undefined;
      const result = dispatchPaintedMouseEvent(target.component, {
        ...mouse,
        y: target.y,
        height: target.frameHeight,
      }) as { focus?: unknown } | undefined;
      if (result?.focus && (this as { handleInput?: unknown }).handleInput) {
        return { ...result, focusTarget: this };
      }
      return result;
    }
    return originalHandleMouse.call(this, event);
  };

  prototype[TOOL_PATCH] = {
    originalCallRenderer,
    originalResultRenderer,
    originalRenderShell,
    originalRender,
    originalHandleMouse,
  } satisfies ToolRendererPatch;
}

function stripControlSequences(line: string): string {
  return line.replace(OSC133_PATTERN, "").replace(ANSI_PATTERN, "");
}

