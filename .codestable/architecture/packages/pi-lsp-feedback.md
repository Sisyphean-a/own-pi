# pi-lsp-feedback

## 职责

`pi-lsp-feedback` 是私有 Pi 扩展包。在 `write` 或 `edit` 工具结果成功后，它只在诊断可能帮助代理改进时报告 LSP 的错误和警告；它按语言服务器和工作区根目录启动并复用客户端，再把需要报告的诊断发送到代理的下一轮。同一文件即使被修改，只要仍然是同一问题也不重复发送；未确认、不可用和无诊断结果只保留为本地状态，不会发送给代理。

## 公开边界

- 包入口：`package.json` 中 `pi.extensions` 清单声明的 `extensions/index.js`。
- 用户命令：`/lsp-feedback-status` 显示已配置的服务器 ID 与存活客户端。
- 受信任项目配置边界：`.pi/lsp-feedback.json`；`src/config.js` 在受信任项目下读取、校验并合并覆盖，返回服务器清单与可显示问题；非受信任项目忽略该文件。
- 运行时依赖：`vscode-jsonrpc`、Vue、Vue TypeScript 插件、TypeScript、TypeScript language server、HTML 与 Pyright 语言服务器作为包内依赖随扩展分发；Go 服务器由扩展在受信任项目按需通过 `go install` 托管安装。

## 架构规则

- `extensions/index.js` 只负责 Pi 生命周期接线与状态命令展示；`src/feedback-session.js` 拥有一次会话的语言服务器客户端、去重器、编辑顺序和后台收尾：每次编辑后的诊断只同步等待固定预算，预算内完成沿用原有的本轮反馈语义，超出预算时由后台任务收尾、在下一轮 `turn_end` 经同一去重与稳定门禁反馈；会话替换先关旧客户端再建新会话，会话关闭时先清空待反馈状态、等后台收尾落定再关服务。反馈选择与格式化仍由 `src/feedback.js` 集中负责。
- `config.js` 负责受信任项目覆盖的一次读取、校验和合并；未知服务器、未知字段和字段类型错误进入 `issues`，由扩展以警告展示。
- `DiagnosticService` 接收已解析的服务器清单，负责文件分类、根目录解析、客户端复用和标准化结果；客户端缓存键为 `<server id>:<root>`，同一键的在途启动只保留一个，并发检查复用同一客户端。服务关闭后不再新建客户端，关闭期间已启动中的客户端一旦就绪立即终止；`close()` 等待在途启动落定，避免留下无人持有的语言服务器进程。Vue 客户端可选地启动包内 TypeScript language server sidecar，供 Volar 转发 `tsserver/request`，并将同一快照的 `semanticDiagnosticsSync` 与 SFC 诊断合并；sidecar 启动、预热或请求失败时保留 Vue parser-only 路径。
- `LspClient` 负责一个 JSON-RPC 服务器进程，并通过请求队列串行化文档检查；它不缓存文档正文，按最近使用顺序最多跟踪 128 个文件 URI，Windows 下仅内部缓存键折叠大小写，文档状态保留首次打开的原始 URI，打开、修改、诊断请求、TypeScript 请求及关闭均沿用该路径；淘汰无等待者的 URI 时发送 `textDocument/didClose` 并清除对应协议状态；被关闭的客户端不登记仍在启动的 TypeScript sidecar，并在 sidecar 就绪时立即终止它；`DiagnosticService` 在检查前后核对文件内容，丢弃检查期间已变化的快照。
- `FeedbackTracker` 对未确认诊断和解析级联实施稳定性门禁：只在同一内容快照的诊断重复出现后反馈，并继续按轮次、文件和语义去重。
- `servers.js` 是内置语言映射、根目录标记、包内与本地命令查找、以及受信任覆盖项解析的规则来源。内置服务器在缺少项目标记时不再回退到工作区根（`fallbackToWorkspace: false`）。普通 TypeScript 服务与 Vue sidecar 通过 `typeScriptServerOptions` 共用项目 SDK 和包内 `@vue/typescript-plugin`，使 TS 文件导入 Vue SFC 时按项目配置解析。
- `managed-server-installer.js` 负责受信任项目中 `gopls` 的一次性托管安装；项目未受信任时不会调用安装器。

## 代码锚点

- 激活与 Pi 生命周期接线：`packages/pi-lsp-feedback/extensions/index.js`（`lspFeedbackExtension`）。
- 反馈会话（客户端、预算、后台收尾与关闭顺序）：`packages/pi-lsp-feedback/src/feedback-session.js`（`FeedbackSession`、`createFeedbackSession`、`isTrackedToolResult`）。
- 按轮反馈选择、语义去重和格式化：`packages/pi-lsp-feedback/src/feedback.js`（`FeedbackTracker`）。
- 诊断编排：`packages/pi-lsp-feedback/src/diagnostic-service.js`（`DiagnosticService.checkFile`、`getClient`）。
- 协议生命周期与确认：`packages/pi-lsp-feedback/src/lsp-client.js`（`LspClient.initialize`、`updateTypeScriptBridge`、`requestVueTypeScriptDiagnostics`、`checkDocumentNow`、`waitForPublication`）。
- 配置读取与合并：`packages/pi-lsp-feedback/src/config.js`（`loadProjectConfiguration`）、`packages/pi-lsp-feedback/src/servers.js`（`resolveServerOverrides`）。
- 服务器选择与根目录：`packages/pi-lsp-feedback/src/servers.js`（`BUILTIN_SERVERS`、`findWorkspaceRoot`、`initializationOptions`、`typeScriptServerOptions`、`typescriptBridgeOptions`、`commandCandidates`）。
- 托管 Go 安装：`packages/pi-lsp-feedback/src/managed-server-installer.js`（`installManagedServer`）。

反馈结果的语义规则由 [lsp-feedback 领域上下文](../../requirements/contexts/lsp-feedback.md) 维护。
