import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, stripTerminalSequences, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { showQuickPanel } from "../src/panel/quick-panel.ts";
import { QuickPanel } from "../src/panel/quick-panel-ui.ts";
import type { PickerResult } from "../src/panel/types.ts";
import { loadCombos } from "../src/panel/combos.ts";

const right = "\x1b[C", left = "\x1b[D", save = "\x13";
const bindings = new KeybindingsManager({
  ...TUI_KEYBINDINGS,
  "app.models.save": { defaultKeys: "ctrl+s", description: "" },
  "app.thinking.save": { defaultKeys: "ctrl+s", description: "" },
});

function fixture(t: test.TestContext) {
  const base = resolve("../../.tmp");
  mkdirSync(base, { recursive: true });
  const cwd = mkdtempSync(join(base, "quick-panel-"));
  const original = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = cwd;
  t.after(() => {
    if (original === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = original;
    rmSync(cwd, { recursive: true, force: true });
  });
  assert.equal(getAgentDir(), cwd);
  const model = { provider: "test", id: "demo", name: "Demo", reasoning: false };
  const errors: string[] = [];
  let keys: string[] = [];
  let answers: (string | boolean)[] = [];
  const pi = {
    getCommands: () => [], setModel: async () => true,
    setThinkingLevel() {}, getThinkingLevel: () => "off",
  };
  const ctx = {
    cwd, mode: "tui", model, thinkingLevel: "off", isProjectTrusted: () => true,
    modelRegistry: { getAvailable: () => [model] },
    ui: {
      notify(message: string, kind: string) { if (kind === "error") errors.push(message); },
      input: () => answers.shift(), confirm: () => answers.shift(), select: () => answers.shift(),
      custom(build: Function) {
        let done = false;
        let value;
        const panel = build({ requestRender() {} }, { bold: String, fg: (_: string, s: string) => s }, bindings,
          (result: unknown) => { done = true; value = result; });
        panel.render(90);
        for (const key of keys.length ? keys.splice(0) : ["\x1b"]) panel.handleInput(key);
        assert.ok(done);
        return value;
      },
    },
  } as unknown as ExtensionContext;
  async function run(input: string[], ...choices: (string | boolean)[]) {
    keys = input;
    answers = choices;
    await showQuickPanel(pi as unknown as ExtensionAPI, ctx);
    assert.deepEqual(answers, []);
  }
  return { ctx, run, pi, errors };
}

test("点击换行后的页签和列表行，只有 Enter 确认思考等级", () => {
  const selected: PickerResult[] = [];
  const panel = new QuickPanel([], [], undefined, "off", ["off", "high"], [], {
    bold: (text) => `\x1b[1m${text}\x1b[22m`,
    fg: (_color, text) => `\x1b[36m${text}\x1b[39m`,
  }, bindings, { requestRender() {} }, (result) => selected.push(result), () => assert.fail("面板意外关闭"));
  const width = 22;
  const click = (label: string, offset: number) => {
    const lines = panel.render(width).map(stripTerminalSequences);
    const y = lines.findIndex((line) => line.includes(label));
    const line = lines[y];
    assert.ok(line, `应显示 ${label}`);
    const x = visibleWidth(line.slice(0, line.indexOf(label))) + offset;
    const coordinates = { x, y, screenX: x, screenY: y, width, height: lines.length };
    for (const type of ["press", "click"] as const) {
      assert.ok(panel.handleMouse({ type, button: "left", shift: false, alt: false, ctrl: false, ...coordinates })?.handled);
    }
  };

  click("思考", 1);
  click("high", 0);
  assert.deepEqual(selected, []);
  panel.handleInput("\r");
  assert.deepEqual(selected, [{ type: "thinking", level: "high", saveDefault: false }]);
});

test("Enter 和切换失败不写默认值，保存模型和思考等级互不覆盖", async t => {
  const { ctx, run, pi, errors } = fixture(t);
  const file = join(ctx.cwd, "settings.json");
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  const initial = { defaultThinkingLevel: "high", theme: "dark" };
  writeFileSync(file, JSON.stringify(initial));
  await run([right, "\r"]);
  assert.deepEqual(read(), initial);
  pi.setModel = async () => false;
  await run([right, save]);
  assert.equal(errors.length, 1);
  assert.deepEqual(read(), initial);
  pi.setModel = async () => true;
  await run([right, save]);
  const expected = { ...initial, defaultProvider: "test", defaultModel: "demo" };
  assert.deepEqual(read(), expected);
  await run([right, right, save]);
  assert.deepEqual(read(), { ...expected, defaultThinkingLevel: "off" });
  writeFileSync(file, "{");
  await run([right, save]);
  assert.equal(errors.length, 2);
  assert.equal(readFileSync(file, "utf8"), "{");
});

test("组合编辑遵守项目覆盖、取消删除和未信任项目隔离", async t => {
  const { ctx, run, errors } = fixture(t);
  const combos = () => loadCombos(ctx).map(c => [c.scope, c.name]);
  await run([left, "\x0e"], "全局", "A", "test/demo", "off");
  await run([left, "\x0e"], "项目", "B", "test/demo", "off");
  await run([left, "B", "\x05"], "A", "test/demo", "off");
  assert.deepEqual(combos(), [["项目", "A"]]);
  ctx.isProjectTrusted = () => false;
  assert.deepEqual(combos(), [["全局", "A"]]);
  ctx.isProjectTrusted = () => true;
  await run([left, "\x04"], false);
  assert.deepEqual(combos(), [["项目", "A"]]);
  await run([left, "\x04"], true);
  assert.deepEqual(combos(), [["全局", "A"]]);
  assert.deepEqual(errors, []);
});
