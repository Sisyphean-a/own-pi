/** 工具描述、提示与用户可见结果文案。 */

export interface ToolCopy {

	description: string;

	snippet: string;

	guidelines: string[];

	paramDescriptions: Record<string, string>;
}

export const MODEL_GUIDANCE =
	"按模型能力和成本分工。使用 Flash 等低成本模型时，优先委派检索、提取、按明确规则核对或局部修改。复杂设计、隐含契约和高风险判断由主代理负责。能力不确定时缩小任务或自己做，不擅自换用更贵的模型。";

export const CHILD_GUIDANCE =
	"你是子代理。只做委派范围内的工作，沿用已定规则和接口，不改他人负责的部分。缺少关键决定或发现跨模块冲突时，用 agent_send 向 @parent 简短提问，不自行猜测；无法继续时报告阻塞。优先做针对性验证，除非要求，不重复跑全项目检查。简报结论、证据或改动、验证结果及待集成事项。";

export const TOOL_COPY = {
	agent_spawn: {
		description: "启动上下文独立的子代理，立即返回 ID，完成后异步通知结论。",
		snippet: "委派边界清晰、收益大于协调成本的任务",
		guidelines: [
			"优先用 agent_spawn 做大量材料的只读调查、日志分析或独立复核。小改动直接做；主代理负责关键决策、集成和最终验证。",
			"仅当业务独立、接口已定、写入不冲突且可分别验证时，才并行委派实现。文件不同不等于独立；同一页面、业务链路、共享状态或依赖多轮讨论的实现默认由一个代理统筹。",
			"新子代理看不到父会话历史。agent_spawn 须交代目标、相关路径、已定规则和用户偏好、读写边界、验收与返回要求；只读调查按需限制 tools。",
			"确定委派后，独立任务一起启动，自己继续不冲突的工作。只剩等待时结束回合，通知会唤起你，不休眠或轮询。",
		],
		paramDescriptions: {
			model: "provider/modelId 或模糊名称；省略使用子代理配置，未配置则继承当前模型。",
			thinking: "思考等级（off 至 max）；省略使用子代理配置，未配置则继承当前等级。",
			tools: "工具白名单，省略则不限制。只读调查可指定 read、grep、find、ls；保留代理通信工具。",
			timeoutMs: "任务总时限（毫秒），默认不限；超时停止并通知。",
			resume: "继续完成通知中指定的子会话文件，保留其历史。",
			persistent: "完成后空闲驻留，可追加任务；默认结束进程。",
		},
	},
	agent_stop: {
		description: "停止运行中或空闲的子代理，或取消排队操作。主动停止不发完成通知。",
		snippet: "停止子代理或取消排队",
		guidelines: ["常驻代理空闲仍占用进程，不再需要时用 agent_stop 释放。"],
		paramDescriptions: { agent_id: "代理 ID，如 @max。" },
	},
	agent_send: {
		description: "向直接子代理或父会话发送消息。",
		snippet: "联系父会话或直接子代理",
		guidelines: ["用 agent_send 回复子代理或追加任务；空闲常驻代理会沿用原上下文继续工作。"],
		paramDescriptions: {
			to: "agent_spawn 或完成通知中的代理 ID（如 @max），子代理可用 @parent 联系父会话。",
		},
	},
} as const satisfies Record<string, ToolCopy>;

export type ToolName = keyof typeof TOOL_COPY;

export const QUEUE_COPY = {
	spawn: "Queued @{id} ({ahead} ahead). It starts when a sub-agent finishes.",
	wake: "Queued the message to @{id} ({ahead} ahead). It is delivered when a sub-agent finishes.",
	canceled: "Cancelled the queued message to @{id}; the agent stays idle.",
	notStarted: "@{id} is queued and has not started yet.",
} as const;

function fill(template: string, values: Record<string, string | number>): string {
	return template.replace(/\{(id|ahead)\}/g, (_match, key: string) => String(values[key] ?? ""));
}

export function queuedSpawnResult(id: string, ahead: number): string {
	return fill(QUEUE_COPY.spawn, { id, ahead });
}

export function queuedWakeResult(id: string, ahead: number): string {
	return fill(QUEUE_COPY.wake, { id, ahead });
}

export function canceledWakeResult(id: string): string {
	return fill(QUEUE_COPY.canceled, { id });
}

export function notStartedError(id: string): string {
	return fill(QUEUE_COPY.notStarted, { id });
}
