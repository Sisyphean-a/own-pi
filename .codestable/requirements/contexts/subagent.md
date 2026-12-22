---
scope: context:subagent
code-paths:
  - packages/pi-subagent
---

# 子代理上下文

## 作用域

- 上下文：`subagent`
- 实现包：`pi-subagent`
- 入口与证据：`packages/pi-subagent/extensions/index.ts`、`src/index.ts`、`src/tools/`、`src/queue.ts`、`src/extension-state.ts`、`src/usage-scan.ts` 与 `README.md`

## 术语

- **子代理**：由父会话通过 `agent_spawn` 启动的独立 `pi --mode rpc` 子进程，拥有自己的上下文窗口和持久会话。
- **代理树**：父会话与各级子代理组成的进程树；消息沿父子边点对点投递。
- **持久代理**：`persistent: true` 创建、完成一轮后仍驻留但空闲（零 token）的子代理，可由后续 `agent_send` 唤醒。
- **配额队列**：`PI_SUBAGENT_MAX_AGENTS` 设置的会话级容量上限；超出的 spawn 与唤醒按 FIFO 等待。
- **排队报告**：完成通知已产生但尚未被 Pi 投递到会话时的临时展示状态，通知落地后消失。
- **Reload 接管**：`/reload` 重新导入扩展模块后，新实例从共享状态继续管理仍存活的子代理。
- **孤儿兜底**：reload 后超过宽限期没有新实例接管时，停止遗留子代理并清空队列。

## 稳定规则

- `agent_spawn` 立即返回代理 id，不阻塞调用方回合；结果通过 `subagent-notification` 通知回到发起会话。`prompt` 与 `label` 必填；模型显式指定但未注册时报错，不静默回退。
- 子代理默认模型与思考等级可配置在全局 `~/.pi/agent/settings.json` 或项目 `.pi/settings.json` 的 `pi-subagent` 段（`model`、`thinking`）；项目按字段覆盖全局，每次 spawn 读取最新值。优先级为显式工具参数 > `pi-subagent` 配置 > 当前会话值；未配置字段继续继承当前会话。配置字段非法时 spawn 返回明确错误，设置文件缺失或无法解析时视为未配置。
- 可委派时向主代理展示当前默认模型和思考等级。低成本模型优先承接可明确核验的工作，能力不确定时缩小任务或由主代理完成，不自动换模。并行实现要求业务独立、契约明确、写入互不冲突且可分别验证；这是委派指导，不是运行时限制。
- 子代理始终是独立的 `pi --mode rpc` 进程；`timeoutMs` 可选，到期后停止子进程并优雅收尾。默认不限制轮数或 token。
- `@parent` 相对发送者解析：直接子代理发来的上行消息由本会话接收，根会话不能主动上行。上行提交不代表父会话已收到。
- `agent_send` 只向直接子代理或 `"@parent"` 投递；指向排队中的 spawn 会明确报错而不是假装送达；忙碌时在当前回合结束后投递；空闲持久代理被唤醒时同样占用一个运行名额，无空位则消息进入同一 FIFO。
- `agent_stop` 对运行中代理优雅关闭 stdin 且不发送完成通知；对排队 spawn 直接移出队列与注册表；对排队 wake 只取消待投递消息并让代理保持空闲。
- 工具白名单始终补回 `agent_send` / `agent_stop` / `agent_spawn`；是否真正拥有 `agent_spawn` 由委托深度决定。
- 默认委托深度为 `1`：根会话可创建子代理，子代理不再注册 `agent_spawn`；提高 `PI_SUBAGENT_MAX_DEPTH` 才会有多级树。
- `PI_SUBAGENT_MAX_AGENTS` 为空、`0` 或非法值时表示不限制；上限按会话进程计数，排队中的 spawn 不创建子进程；释放名额时推进队列并重排所有等待位置。
- 子代理会话默认保存在 `<agentDir>/subagent-sessions/`，位于 Pi 标准会话树之外，永不删除；`resume` 继续既有会话并在 id 空闲时保留原 id，身份 sidecar 随会话保存。
- `persistent: true` 的代理完成一轮后保持空闲驻留；`agent_send` 唤醒后继续同一上下文，`agent_stop` 才会结束它；完成通知与 widget 行带 idle 标记。
- `/reload` 不停止子代理：旧实例 detach，新实例接管注册表、队列与 UI 表面；其他会话切换、fork、退出和 `session_shutdown` 会优雅停止全部子代理并记录未完成代理已结束。无人接管时孤儿兜底宽限期结束后清理。
- 完成通知只投递一次；`message_end` 先确认落地，`agent_settled` 后延迟核对 transcript，仅对确认丢失的报告重试，不凭沉默猜测。
- 运行中子代理的用量按 5 秒周期同步到父会话；`PI_SUBAGENT_USAGE=off` 关闭读取、写入和定时器；会话退出时运行中代理有一次有界计费机会，整体退出等待不超过约 2 秒。
- 无 TUI 时只跳过 widget/卡片/排队行绘制，生命周期清理、路由与通知不得跳过；扩展对外部 UI 或运行时能力缺失只停用对应显示逻辑。

## 非目标

不提供预设角色、任务框架、结果轮询工具或机器级并发配额；消息跨层转发由路径上的 LLM 决定，不由扩展自动寻址。
