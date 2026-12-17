import assert from "node:assert/strict";
import test from "node:test";

import { restoreWorkingIndicator } from "../src/display/session.ts";
import { createCompactFooter } from "../src/display/compact-footer.ts";

const widthUtils = {
  visibleWidth(text: string): number {
    return Array.from(text).length;
  },
  truncateToWidth(text: string, width: number, ellipsis = "") {
    if (this.visibleWidth(text) <= width) return text;
    const suffix = this.visibleWidth(ellipsis) <= width ? ellipsis : "";
    return Array.from(text).slice(0, Math.max(0, width - this.visibleWidth(suffix))).join("") + suffix;
  },
};

const theme = {
  fg(_color: string, text: string) {
    return text;
  },
};

function fixture(
  statuses = new Map<string, string>(),
  usageOverrides: Record<string, unknown> = {},
  extraEntries: unknown[] = [],
  renderTheme = theme,
) {
  const ctx = {
    cwd: "E:\\github\\own-pi",
    model: {
      id: "gpt-5.6-sol",
      provider: "openai-codex",
      reasoning: true,
      contextWindow: 272_000,
    },
    thinkingLevel: "high",
    sessionManager: {
      getEntries: () => [{
        type: "message",
        message: {
          role: "assistant",
          usage: {
            input: 1_200_000,
            output: 15_000,
            cacheRead: 2_500_000,
            cacheWrite: 0,
            cost: { total: 0 },
            ...usageOverrides,
          },
        },
      }, ...extraEntries],
      getSessionName: () => undefined,
      getSessionId: () => "session-1",
      getLeafId: () => "leaf-1",
    },
    getContextUsage: () => ({ tokens: 189_040, contextWindow: 272_000, percent: 69.5 }),
  };
  const footerData = {
    getGitBranch: () => "master",
    getExtensionStatuses: () => statuses,
    getAvailableProviderCount: () => 2,
    onBranchChange: (_callback: () => void) => () => {},
  };
  const tui = { requestRender() {} };

  return createCompactFooter(ctx as never, tui, renderTheme, footerData, widthUtils);
}

test("combines workspace and usage on one line while preserving the status line", () => {
  const footer = fixture(new Map([
    ["mcp", "MCP: 3 servers enabled"],
    ["tui-provider-usage", "codex [81%]"],
  ]));

  const lines = footer.render(180);

  assert.equal(lines.length, 2);
  assert.match(lines[0], /^own-pi \(master\) \| /);
  assert.match(lines[0], /↑1\.2M ↓15k \[67\.6%\] 69\.5%\/272k/);
  assert.match(lines[0], /\(openai-codex\) gpt-5\.6-sol • high$/);
  assert.doesNotMatch(lines[0], /E:\\github|R2\.5M|CH|\$|\(sub\)|\(auto\)/);
  assert.equal(lines[1], "codex [81%] MCP: 3 servers enabled");
});

test("uses subtle neighboring theme colors to distinguish the statistics", () => {
  const tones = new Map<string, string>();
  const recordingTheme = {
    fg(color: string, text: string) {
      tones.set(text, color);
      return text;
    },
  };
  const footer = fixture(new Map(), {}, [], recordingTheme);

  footer.render(180);

  assert.equal(tones.get("↑1.2M"), "thinkingLow");
  assert.equal(tones.get("↓15k"), "thinkingLow");
  assert.equal(tones.get("[67.6%]"), "accent");
  assert.equal(tones.get("69.5%/272k"), "thinkingMedium");
});

test("uses two summary lines only when the complete summary cannot fit", () => {
  const footer = fixture();

  const wideLines = footer.render(180);
  const compactLines = footer.render(67);
  const narrowLines = footer.render(66);

  assert.equal(wideLines.length, 1);
  assert.equal(compactLines.length, 1);
  assert.doesNotMatch(compactLines[0], /\(openai-codex\)/);
  assert.match(compactLines[0], /gpt-5\.6-sol • high$/);
  assert.equal(narrowLines.length, 2);
  assert.equal(narrowLines[0], "own-pi (master)");
  assert.match(narrowLines[1], /^↑1\.2M ↓15k \[67\.6%\] 69\.5%\/272k/);
  assert.match(narrowLines[1], /gpt-5\.6-sol • high$/);
});

test("keeps cache writes but omits cache reads, cost, and auto-compaction text", () => {
  const footer = fixture(new Map(), { cacheWrite: 8_000 });

  const lines = footer.render(180);

  assert.match(lines[0], /W8\.0k/);
  assert.doesNotMatch(lines[0], /\bR\d|\$|\bsub\b|auto/);
});

test("includes usage reported by tool results", () => {
  const footer = fixture(new Map(), {
    input: 0,
    output: 0,
    cacheRead: 0,
  }, [{
    type: "message",
    message: {
      role: "toolResult",
      usage: { input: 8_000, output: 1_000, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
    },
  }]);

  const lines = footer.render(180);

  assert.match(lines[0], /↑8\.0k ↓1\.0k/);
});

test("includes usage entries written by extensions or cache warming", () => {
  const footer = fixture(new Map(), {
    input: 0,
    output: 0,
    cacheRead: 0,
  }, [{
    type: "usage",
    kind: "observational-memory",
    model: "gpt-6.3-astra",
    usage: { input: 4_000, output: 500, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
  }]);

  const lines = footer.render(180);

  assert.match(lines[0], /↑4\.0k ↓500/);
});

test("reuses usage on redraw but refreshes on append, branch switch and session replacement", () => {
  const first = { type: "message", message: { role: "assistant", usage: { input: 100 } } };
  let entries: unknown[] = [first];
  let reads = 0;
  let sessionId = "session-1";
  let leafId = "leaf-1";
  let percent = 1;
  const ctx = {
    cwd: "E:\\github\\own-pi",
    sessionManager: {
      getEntries() { reads++; return [...entries]; },
      getSessionId: () => sessionId,
      getLeafId: () => leafId,
      getSessionName: () => undefined,
    },
    getContextUsage: () => ({ contextWindow: 100, percent }),
  };
  const footerData = {
    getGitBranch: () => null,
    getExtensionStatuses: () => new Map<string, string>(),
    getAvailableProviderCount: () => 1,
    onBranchChange: () => () => {},
  };
  const footer = createCompactFooter(ctx as never, { requestRender() {} }, theme, footerData, widthUtils);
  assert.match(footer.render(100)[0], /↑100.*1\.0%\/100/);
  percent = 2;
  assert.match(footer.render(100)[0], /↑100.*2\.0%\/100/);
  assert.equal(reads, 1);

  entries.push({ type: "message", message: { role: "toolResult", usage: { output: 30 } } });
  leafId = "leaf-2";
  assert.match(footer.render(100)[0], /↑100 ↓30/);
  assert.equal(reads, 2);

  entries = [first, { type: "message", message: { role: "toolResult", usage: { output: 50 } } }];
  leafId = "fork-2";
  assert.match(footer.render(100)[0], /↑100 ↓50/);
  assert.equal(reads, 3);

  sessionId = "session-2";
  entries = [{ type: "message", message: { role: "assistant", usage: { input: 7 } } }];
  assert.match(footer.render(100)[0], /↑7/);
  assert.doesNotMatch(footer.render(100)[0], /↑100/);
  assert.equal(reads, 4);
});

test("keeps pi's native working indicator visible when compact footer installs", () => {
  let visible: boolean | undefined;
  restoreWorkingIndicator({
    hasUI: true,
    ui: {
      setWorkingVisible(value: boolean) {
        visible = value;
      },
    },
  } as never);

  assert.equal(visible, true);
});
