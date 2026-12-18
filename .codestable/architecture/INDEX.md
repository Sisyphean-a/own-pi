# 架构索引

## 作用域地图

| 作用域 | 所有者 | 当前页面 | 代码锚点 |
| --- | --- | --- | --- |
| `package:pi-lsp-feedback` | `packages/pi-lsp-feedback` | [pi-lsp-feedback](packages/pi-lsp-feedback.md) | `extensions/index.js`、`src/feedback-session.js`、`src/diagnostic-service.js`、`src/lsp-client.js`、`src/servers.js` |
| `package:pi-tui-enhancements` | `packages/pi-tui-enhancements` | [pi-tui-enhancements](packages/pi-tui-enhancements.md) | `extensions/index.ts`、`src/display/`、`src/panel/`、`src/context/`、`src/overlay-frame.ts`、`src/provider-usage.ts`、`src/providers/` |
| `package:pi-optimization` | `packages/pi-optimization` | [pi-optimization](packages/pi-optimization.md) | `extensions/index.ts`、`src/nul-redirect.ts`、`src/fullscreen-scroll.ts`、`src/fullscreen-right-click-copy.ts`、`src/wait.ts` |
| `package:pi-advisor` | `old-packages/pi-advisor`（已归档，不再开发） | [pi-advisor](packages/pi-advisor.md) | `extensions/index.ts`、`src/advisor.ts` |
| `package:pi-observational-memory` | `packages/pi-observational-memory` | [pi-observational-memory](packages/pi-observational-memory.md) | `src/index.ts`、`src/runtime.ts`、`src/hooks/`、`src/agents/`、`src/session-ledger/`、`src/tools/recall-observation.ts` |

- `package:pi-token-stats`：所有者 `packages/pi-token-stats`；[包架构](packages/pi-token-stats.md)；入口 `extensions/index.ts`，代码 `src/index.ts`、`src/record.ts`、`src/pricing.ts`、`src/writer.ts`、`src/query.ts`、`src/report.ts`。

- `package:pi-deepseek-search`：所有者 `packages/pi-deepseek-search`；[包架构](packages/pi-deepseek-search.md)；入口 `extensions/index.js`。

- `package:pi-subagent`：所有者 `packages/pi-subagent`；[包架构](packages/pi-subagent.md)；入口 `extensions/index.ts`，代码 `src/index.ts`、`src/tools/`、`src/settings.ts`、`src/queue.ts`、`src/agent-process.ts`、`src/lifecycle.ts`、`src/ui/`。

## 共享机制

- [可选扩展依赖](shared/optional-extension-dependencies.md)：所有扩展对外部插件、可选 peer 和运行时能力的降级契约。
- [Pi 运行时契约](shared/pi-runtime-contract.md)：扩展的编译与验证基线、低层 agent loop 上下文和 Pi 类型边界。
