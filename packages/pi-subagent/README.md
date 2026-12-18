# pi-subagent

把耗上下文、可并行的工作交给独立的 Pi 子代理进程：`agent_spawn` 立即返回代理 id，结果通过通知回到主会话；`agent_send` / `agent_stop` 负责在代理树中通信和停止。每个子代理都是带持久会话的 `pi --mode rpc` 子进程，模型、思考等级和工具白名单可按次覆盖。

## 安装

在仓库根目录运行：

```bash
# 仅当前运行加载
pi -e ./packages/pi-subagent

# 安装并写入 Pi 设置
pi install ./packages/pi-subagent
```

## 默认模型与思考等级配置

可在全局 `~/.pi/agent/settings.json`（Windows 为 `C:\Users\<用户名>\.pi\agent\settings.json`）和项目 `.pi/settings.json` 的 `pi-subagent` 段配置默认值：

```json
{
  "pi-subagent": {
    "model": "commandcode/deepseek/deepseek-v4.1-flash",
    "thinking": "low"
  }
}
```

- 两项都可选；省略某字段时，该项继续跟随当前会话的模型或思考等级。
- `model` 与 `agent_spawn` 的 `model` 参数格式相同：`provider/modelId` 或可匹配的模型名；指定但不可用时 spawn 报错，不静默回退。
- `thinking` 支持 `off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`。
- 优先级：`agent_spawn` 的显式参数 > `pi-subagent` 配置 > 当前会话值。
- 项目配置按字段覆盖全局配置；每次 `agent_spawn` 都会读取最新配置，修改后无需重启 Pi。
- 配置值非法（例如未知思考等级、非字符串模型）时，`agent_spawn` 返回明确错误；设置文件不存在或无法解析时按未配置处理。

## 工具

### `agent_spawn` — 启动隔离子代理

| 参数 | 类型 | 默认 | 含义 |
|---|---|---|---|
| `prompt` | string | 必填 | 自包含的任务描述。 |
| `label` | string | 必填 | 显示在工具卡、通知卡、widget 行和会话名上的短标签。 |
| `model` | string | 继承当前模型 | 覆盖子代理模型；指定但未注册时直接报错，不静默回退。 |
| `thinking` | `off`…`max` | 继承当前等级 | 覆盖思考等级。 |
| `tools` | string[] | 全部工具 | 工具白名单；控制工具 `agent_send` / `agent_stop` / `agent_spawn` 始终保留。 |
| `resume` | string | 无 | 继续已有会话文件，并尽量保留原代理 id。 |
| `timeoutMs` | number | 无 | 可选超时（毫秒）；到期后优雅停止子进程。 |
| `persistent` | boolean | `false` | 完成后保持空闲驻留（零 token），等待后续 `agent_send` 唤醒。 |

### `agent_stop` — 停止代理

参数 `agent_id` 必填。可停止运行中的代理或空闲的 `persistent` 代理，不产生完成通知。

### `agent_send` — 向树内代理发送消息

参数 `to` 必填：直接子代理的 id 或 `"@parent"`；`message` 必填。对运行中的代理会在当前回合结束后投递；对空闲的 `persistent` 代理会唤醒它继续同一段上下文。

消息只沿父子边点对点投递，跨层或兄弟之间由经过的父代理 LLM 自行转发；配额已满时，唤醒消息也会排入队列。

## 配额与嵌套

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `PI_SUBAGENT_MAX_AGENTS` | 未设置（不限制） | 当前会话进程内同时存活（running）的子代理上限；达到上限后的 spawn 和 wake 进入 FIFO 队列，等待中的 spawn 不启动子进程。 |
| `PI_SUBAGENT_MAX_DEPTH` | `1` | 允许的委托深度；`1` 表示只有根会话可创建子代理。达到上限的会话不会注册 `agent_spawn`。 |
| `PI_SUBAGENT_SESSION_DIR` | `<agentDir>/subagent-sessions/` | 子代理会话目录；默认位于 Pi 标准会话树之外，`pi -r` 不会被污染。 |
| `PI_SUBAGENT_USAGE` | 开 | 设为 `off`（不区分大小写）关闭子代理用量记账。 |

父进程会向子进程注入 `PI_SUBAGENT_AGENT_ID` 与 `PI_SUBAGENT_DEPTH`，用于树内身份识别，通常无需手动设置。

## 生命周期与显示

- 每个子代理拥有独立上下文窗口和持久会话；默认不限制轮数或 token，只有传入 `timeoutMs` 才设截止时间。
- 完成结果作为 `subagent-notification` 回到发起会话；子代理会话永不删除，可通过 `pi --session <path>` 复盘。
- TUI 中提供 Agents 状态 widget、待送达报告行和工具结果卡片；无 TUI（如 rpc 模式）时只跳过绘制，不跳过生命周期清理与通知。
- 支持的会话级刷新（`/reload`）会保留运行中的子代理，由新扩展实例接管；会话结束、切换、fork 或退出时优雅关闭所有子代理。
- 运行中子代理的用量每 5 秒同步到父会话 footer 和统计；`PI_SUBAGENT_USAGE=off` 关闭整个链路。

## 架构

- `extensions/index.ts`：包入口，委托给 `src/index.ts`。
- `src/index.ts`：组合根，注册三个工具与生命周期事件。
- `src/tools/`：三个工具的参数校验与执行。
- `src/queue.ts`、`src/quota.ts`：配额队列与 FIFO。
- `src/agent-process.ts`、`src/rpc-client.ts`、`src/protocol.ts`：子进程与 JSONL RPC 协议。
- `src/registry.ts`、`src/state.ts`、`src/extension-state.ts`、`src/lifecycle.ts`：注册表、跨 reload 共享状态与生命周期。
- `src/ui/`：随包内置的卡片、widget、宽度与上下文截断基础组件，不依赖外部 `@everyx/pi-ui`。
- `test/`：使用 Node 内置测试运行器，覆盖进程生命周期、队列、用量、重载与渲染等契约。

## 验证

```bash
npm run check
```

包含 `tsc --noEmit` 类型检查与 `node --test test/*.test.ts` 回归测试。
