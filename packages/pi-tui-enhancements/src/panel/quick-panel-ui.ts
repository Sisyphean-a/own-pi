import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  Input,
  Key,
  type KeybindingsManager,
  matchesKey,
  type SelectItem,
  SelectList,
  type SelectListTheme,
  stripTerminalSequences,
  Text,
  truncateToWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { Combo } from "./combos.ts";
import { frameBottom, frameRow, frameTop } from "../overlay-frame.ts";
import type { PickerResult, PickerTab, PickerTheme, Skill } from "./types.ts";

/** 面板边框与上下文查看共用同一套行格式，只把边框颜色换成 accent。 */
const FRAME_WIDTH_UTILS = { visibleWidth, truncateToWidth };
const FRAME_COLOR = "accent";

type PickerItems = Record<PickerTab, SelectItem[]>;
type PickerFilters = Record<PickerTab, string>;

const pickerTabs: PickerTab[] = ["skills", "models", "thinking", "combos"];

const tabLabels: Record<PickerTab, string> = {
  skills: "技能",
  models: "模型",
  thinking: "思考",
  combos: "组合",
};

const thinkingLevelDescriptions: Record<ModelThinkingLevel, string> = {
  off: "关闭思考",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
};

const emptyFilters = (): PickerFilters => ({
  skills: "",
  models: "",
  thinking: "",
  combos: "",
});

function modelKey(model: Model<Api>): string {
  return `${model.provider}/${model.id}`;
}

export class QuickPanel {
  private readonly tabs = new Text("", 1, 0);
  private readonly filterInput = new Input();
  private readonly help = new Text("", 1, 0);
  private readonly items: PickerItems;
  private readonly skillsByName: Map<string, Skill>;
  private readonly modelsByKey: Map<string, Model<Api>>;
  private readonly combosByName: Map<string, Combo>;
  private readonly thinkingLevelsByName: Map<string, ModelThinkingLevel>;
  private readonly listTheme: SelectListTheme;
  private readonly theme: PickerTheme;
  private readonly keybindings: KeybindingsManager;
  private readonly tui: { requestRender(): void };
  private readonly onSelect: (result: PickerResult) => void;
  private readonly onCancel: () => void;
  private readonly onDispose: () => void;
  private readonly currentThinkingLevel: ModelThinkingLevel;
  private readonly filters = emptyFilters();
  private selectList: SelectList;
  private tab: PickerTab = "skills";
  private isFocused = false;
  private providerUsage: string | undefined;
  private mouseLayout?: {
    inset: number;
    tabRows: string[];
    listTop: number;
    listHeight: number;
    list: SelectList;
  };

  constructor(
    skills: Skill[],
    models: Model<Api>[],
    currentModel: Model<Api> | undefined,
    currentThinkingLevel: ModelThinkingLevel,
    thinkingLevels: ModelThinkingLevel[],
    combos: Combo[],
    theme: PickerTheme,
    keybindings: KeybindingsManager,
    tui: { requestRender(): void },
    onSelect: (result: PickerResult) => void,
    onCancel: () => void,
    onDispose: () => void = () => {},
  ) {
    this.currentThinkingLevel = currentThinkingLevel;
    this.theme = theme;
    this.keybindings = keybindings;
    this.tui = tui;
    this.onSelect = onSelect;
    this.onCancel = onCancel;
    this.onDispose = onDispose;
    this.skillsByName = new Map(skills.map((skill) => [skill.name, skill]));
    this.modelsByKey = new Map(models.map((model) => [modelKey(model), model]));
    this.combosByName = new Map(combos.map((combo) => [combo.name, combo]));
    this.thinkingLevelsByName = new Map(thinkingLevels.map((level) => [level, level]));
    this.items = {
      skills: skills.map((skill) => ({
        value: skill.name,
        label: skill.name,
        description: skill.description,
      })),
      models: models.map((model) => {
        const isCurrent = model.provider === currentModel?.provider && model.id === currentModel.id;
        const name = model.name && model.name !== model.id ? ` · ${model.name}` : "";
        return {
          value: modelKey(model),
          label: model.id,
          description: `${model.provider}${name}${isCurrent ? " · 当前" : ""}`,
        };
      }),
      thinking: thinkingLevels.map((level) => ({
        value: level,
        label: level,
        description: `${thinkingLevelDescriptions[level]}${level === currentThinkingLevel ? " · 当前" : ""}`,
      })),
      combos: combos.map((combo) => {
        const unavailable = !combo.model
          ? " · 模型不可用"
          : !combo.supportedThinkingLevels.includes(combo.thinkingLevel)
            ? " · 目标模型不支持该等级"
            : "";
        const isCurrent = combo.model !== undefined &&
          combo.model.provider === currentModel?.provider &&
          combo.model.id === currentModel?.id &&
          combo.thinkingLevel === currentThinkingLevel;
        return {
          value: combo.name,
          label: combo.name,
          description: `${combo.scope} · ${combo.provider}/${combo.modelId} · 思考：${combo.thinkingLevel}${unavailable}${isCurrent ? " · 当前" : ""}`,
        };
      }),
    };
    this.listTheme = {
      selectedPrefix: (text) => this.theme.fg("accent", text),
      selectedText: (text) => this.theme.fg("accent", text),
      description: (text) => this.theme.fg("muted", text),
      scrollInfo: (text) => this.theme.fg("dim", text),
      noMatch: (text) => this.theme.fg("warning", text),
    };
    this.selectList = this.createSelectList(this.items.skills);
    this.filterInput.onSubmit = () => this.selectCurrent();
    this.updateTabDisplay();
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(value: boolean) {
    this.isFocused = value;
    this.filterInput.focused = value;
  }

  dispose(): void {
    this.onDispose();
  }

  setUsage(value: string | undefined): void {
    if (this.providerUsage === value) return;
    this.providerUsage = value;
    this.tui.requestRender();
  }

  render(width: number): string[] {
    const inset = width < 4 ? 0 : 1;
    const innerWidth = width - 2 * inset;
    // 页脚文本的左右留白各占一格，用量和快捷键按剩余宽度排在同一行。
    this.help.setText(this.renderHelp(Math.max(1, width - 4)));
    const tabRows = this.tabs.render(innerWidth);
    const filterRows = this.filterInput.render(innerWidth);
    const listRows = this.selectList.render(innerWidth);
    this.mouseLayout = {
      inset,
      tabRows: tabRows.map(stripTerminalSequences),
      listTop: inset + tabRows.length + filterRows.length,
      listHeight: listRows.length,
      list: this.selectList,
    };
    const content = [...tabRows, ...filterRows, ...listRows, ...this.help.render(innerWidth)];
    if (!inset) return content;

    return [
      frameTop(innerWidth, this.theme, FRAME_COLOR),
      ...content.map((line) => frameRow(line, innerWidth, this.theme, FRAME_WIDTH_UTILS, FRAME_COLOR)),
      frameBottom(innerWidth, this.theme, FRAME_COLOR),
    ];
  }

  invalidate(): void {
    this.updateTabDisplay();
    this.tabs.invalidate();
    this.filterInput.invalidate();
    this.selectList.invalidate();
    this.help.invalidate();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const layout = this.mouseLayout;
    if (!layout || event.button !== "left" || (event.type !== "press" && event.type !== "click")) return;

    const x = event.x - layout.inset;
    const width = event.width - 2 * layout.inset;
    if (x < 0 || x >= width || event.y < layout.inset || event.y >= event.height) return;

    const tabRow = layout.tabRows[event.y - layout.inset];
    if (tabRow !== undefined) {
      const tab = pickerTabs.find((candidate) => {
        const label = tabLabels[candidate];
        const index = tabRow.indexOf(label);
        if (index < 0) return false;
        const start = visibleWidth(tabRow.slice(0, index));
        return x >= start && x < start + visibleWidth(label);
      });
      if (!tab) return;
      if (event.type === "click") this.setTab(tab);
      return { handled: true, render: false };
    }

    const y = event.y - layout.listTop;
    if (layout.list !== this.selectList || y < 0 || y >= layout.listHeight) return;
    if (event.type === "press") return { handled: true, render: false };
    // 列表只负责高亮，面板通过键盘单独确认，防止误点触发切换。
    return this.selectList.handleMouse({ ...event, x, y, width, height: layout.listHeight });
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.left)) {
      this.moveTab(-1);
      return;
    }

    if (matchesKey(data, Key.right)) {
      this.moveTab(1);
      return;
    }

    if (this.matches(data, "tui.select.cancel")) {
      this.onCancel();
      return;
    }

    if (this.tab === "combos") {
      if (matchesKey(data, Key.ctrl("n"))) {
        this.onSelect({ type: "manageCombo" });
        return;
      }
      const remove = matchesKey(data, Key.ctrl("d"));
      if (remove || matchesKey(data, Key.ctrl("e"))) {
        const item = this.selectList.getSelectedItem();
        const combo = item && this.combosByName.get(item.value);
        if (combo) this.onSelect({ type: "manageCombo", combo, remove });
        return;
      }
    }
    const save = this.saveBinding();
    if (save && this.keybindings.matches(data, save)) {
      const item = this.selectList.getSelectedItem();
      if (item) this.selectItem(item, true);
      return;
    }

    if (this.matches(data, "tui.select.up") || this.matches(data, "tui.select.down")) {
      this.selectList.handleInput(data);
      this.tui.requestRender();
      return;
    }

    if (this.matches(data, "tui.select.confirm")) {
      this.selectCurrent();
      return;
    }

    if (matchesKey(data, Key.tab)) {
      this.completeFilter();
      return;
    }

    this.filterInput.handleInput(data);
    this.filters[this.tab] = this.filterInput.getValue();
    this.filterItems();
    this.tui.requestRender();
  }

  private matches(
    data: string,
    keybinding: "tui.select.cancel" | "tui.select.up" | "tui.select.down" | "tui.select.confirm",
  ): boolean {
    return this.keybindings.matches(data, keybinding);
  }

  private moveTab(direction: -1 | 1): void {
    const currentIndex = pickerTabs.indexOf(this.tab);
    const nextIndex = (currentIndex + direction + pickerTabs.length) % pickerTabs.length;
    this.setTab(pickerTabs[nextIndex]!);
  }

  setTab(tab: PickerTab): void {
    if (this.tab === tab) return;

    this.tab = tab;
    this.filterInput.setValue(this.filters[tab]);
    this.updateTabDisplay();
    this.filterItems();
    this.tui.requestRender();
  }

  private updateTabDisplay(): void {
    const tabs = pickerTabs.map((tab) => {
      const label = tabLabels[tab];
      return this.tab === tab
        ? this.theme.fg("accent", this.theme.bold(label))
        : this.theme.fg("muted", label);
    });
    this.tabs.setText(tabs.join(this.theme.fg("muted", "  │  ")));
  }

  private saveBinding() {
    if (this.tab === "models") return "app.models.save" as const;
    if (this.tab === "thinking") return "app.thinking.save" as const;
  }

  private helpText(): string {
    if (this.tab === "combos") return "Ctrl+N 新建 · Ctrl+E 编辑 · Ctrl+D 删除 · Enter 应用 · Esc 取消";
    const binding = this.saveBinding();
    const keys = binding && this.keybindings.getKeys(binding).join("/");
    if (keys) return keys + " 设为默认 · Enter 本次切换 · ←→ 切换页 · Esc 取消";
    return "←→ 切换页 · 输入筛选 · Tab 补全 · ↑↓ 选择 · Enter 确认 · Esc 取消";
  }

  private renderHelp(width: number): string {
    const left = this.theme.fg("dim", this.helpText());
    if (!this.providerUsage) return truncateToWidth(left, width, "");

    const right = this.theme.fg("dim", this.providerUsage);
    const rightWidth = visibleWidth(right);
    if (rightWidth >= width) return truncateToWidth(right, width, "");

    const leftLimit = Math.max(0, width - rightWidth - 2);
    const renderedLeft = truncateToWidth(left, leftLimit, "");
    const padding = " ".repeat(Math.max(2, width - visibleWidth(renderedLeft) - rightWidth));
    return truncateToWidth(renderedLeft + padding + right, width, "");
  }

  private filterItems(): void {
    this.selectList = this.createSelectList(this.filteredItems());
  }

  private completeFilter(): void {
    const completion = this.filteredItems()[0];
    if (!completion) return;

    this.filterInput.setValue("");
    this.filterInput.handleInput(completion.label || completion.value);
    this.filters[this.tab] = this.filterInput.getValue();
    this.filterItems();
    this.tui.requestRender();
  }

  private filteredItems(): SelectItem[] {
    const query = this.filters[this.tab].trim().toLocaleLowerCase();
    const source = this.items[this.tab];
    return query
      ? source.filter((item) =>
          item.value.toLocaleLowerCase().includes(query) ||
          item.label.toLocaleLowerCase().includes(query) ||
          item.description?.toLocaleLowerCase().includes(query),
        )
      : source;
  }

  private createSelectList(items: SelectItem[]): SelectList {
    const list = new SelectList(items, Math.max(1, Math.min(items.length, 12)), this.listTheme);
    if (this.tab === "thinking") {
      const currentIndex = items.findIndex((item) => item.value === this.currentThinkingLevel);
      if (currentIndex !== -1) list.setSelectedIndex(currentIndex);
    }

    return list;
  }

  private selectItem(item: SelectItem, saveDefault = false): void {
    if (this.tab === "skills") {
      const skill = this.skillsByName.get(item.value);
      if (skill) this.onSelect({ type: "skill", skill });
      return;
    }

    if (this.tab === "models") {
      const model = this.modelsByKey.get(item.value);
      if (model) this.onSelect({ type: "model", model, saveDefault });
      return;
    }

    if (this.tab === "combos") {
      const combo = this.combosByName.get(item.value);
      if (combo) this.onSelect({ type: "combo", combo });
      return;
    }

    const level = this.thinkingLevelsByName.get(item.value);
    if (level) this.onSelect({ type: "thinking", level, saveDefault });
  }

  private selectCurrent(): void {
    const selected = this.selectList.getSelectedItem();
    if (selected) this.selectItem(selected);
  }
}
