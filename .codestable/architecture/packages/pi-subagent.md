# pi-subagent

## 职责

`pi-subagent` 提供隔离、可并行、可通信的 Pi 子代理：每个子代理是独立的 `pi --mode rpc` 子进程，拥有自己的上下文窗口和持久会话；通过 `agent_spawn` / `agent_send` / `agent_stop` 三个工具构建点对点消息树，结果以通知回到发起会话。

## 公开边界

- 包入口：`package.json` 中 `pi.extensions` 声明的 `extensions/index.ts`，委托给 `src/index.ts` 组合根。
- 代理工具：`agent_spawn`、`agent_stop`、`agent_send`。
- 环境变量：`PI_SUBAGENT_MAX_AGENTS`、`PI_SUBAGENT_MAX_DEPTH`、`PI_SUBAGENT_SESSION_DIR`、`PI_SUBAGENT_USAGE`；子进程身份变量 `PI_SUBAGENT_AGENT_ID`、`PI_SUBAGENT_DEPTH` 由父进程注入。
- 设置段：全局 `~/.pi/agent/settings.json` 与项目 `.pi/settings.json` 的 `pi-subagent` 段，字段 `model`（模型字符串）与 `thinking`（`off`…`max`）。
- 可选依赖：Pi 核心包与 `typebox` 走 peer 依赖；`@everyx/pi-ui` 的所需基础组件已内置到 `src/ui/`，不引入外部 UI 包。无 TUI 时只跳过绘制，生命周期清理与通知照常运行。

## 架构规则

- 领域规则唯一依据见[子代理上下文](../../requirements/contexts/subagent.md)；本页只记录实现边界。
- `src/index.ts` 是组合根：注册 `tool_result` 错误态守卫、三个工具、通知卡片渲染器与会话生命周期事件，并保留原包的测试导出（`buildSpawnParamsSchema`、`onChildMessage`、`scheduleOrphanFallback`、`treeWidget`、`pumpQueue`、`startSpawn`、`scanRunningUsage`、`sweepUsage`、`startUsageScan`、`stopUsageScan`）。
- 工具注册与执行分别位于 `src/tools/spawn.ts`、`src/tools/stop.ts`、`src/tools/send.ts`；`src/tool-result.ts` 只构造错误结果，`src/schemas.ts` 持有三个工具的 TypeBox 参数定义。
- `src/settings.ts` 拥有默认模型/思考等级配置的读取、项目按字段覆盖全局与字段校验；`agent_spawn` 每次执行时读取最新配置，按「显式参数 > 配置 > 当前会话」解析；配置字段非法时显式返回错误，缺失或无法解析的设置文件视为未配置。
- 跨 reload 共享状态由 `src/state.ts` 通过 `globalThis` 持有；`src/extension-state.ts` 负责接管或创建状态、以及 reload 后无人接管时的孤儿兜底；`src/lifecycle.ts` 负责把会话事件映射到这些状态迁移。
- 配额队列由 `src/quota.ts`（纯 FIFO/上限解析）与 `src/queue.ts`（启动、唤醒、取消、推进）承担；`src/message-router.ts` 只负责树内消息路由，不直接操作 UI 或进程。
- `src/event-interpret.ts` 是唯一把 Pi RPC 原始事件翻译为领域事件的位置，按事件类型拆分为独立解释函数，保持纯函数与零副作用。
- 所有面向终端的宽度安全、卡片、widget、spinner 与上下文 stash 基础组件位于 `src/ui/`；`src/ui/context.ts` 使用 `os.tmpdir()` 生成临时文件路径以兼容 Windows。
- 用量记账由 `src/usage-accounting.ts` 维护游标和账本，`src/usage-scan.ts` 只负责周期扫描与定时器；`PI_SUBAGENT_USAGE=off` 同时关闭扫描与写入。
- 原包的 `preview.ts` 故事书脚手架不进入本仓库运行时源码与发布文件；行为保护以 `test/` 下的 Node 测试套件为准。

## 代码锚点

- 入口：`packages/pi-subagent/extensions/index.ts`
- 组合根：`packages/pi-subagent/src/index.ts`
- 工具注册：`packages/pi-subagent/src/tools/spawn.ts`、`src/tools/stop.ts`、`src/tools/send.ts`
- 默认配置：`packages/pi-subagent/src/settings.ts`
- 队列与消息：`packages/pi-subagent/src/queue.ts`、`src/quota.ts`、`src/message-router.ts`
- 进程与协议：`packages/pi-subagent/src/agent-process.ts`、`src/rpc-client.ts`、`src/protocol.ts`、`src/event-interpret.ts`
- 生命周期与共享状态：`packages/pi-subagent/src/lifecycle.ts`、`src/state.ts`、`src/extension-state.ts`、`src/surfaces.ts`
- 用量记账：`packages/pi-subagent/src/usage-accounting.ts`、`src/usage-scan.ts`
- 内置 UI 基础：`packages/pi-subagent/src/ui/`
- 回归测试：`packages/pi-subagent/test/`（Node 内置测试运行器）
