import type { Usage } from "@earendil-works/pi-ai";
import { recordDiagnosticError } from "../debug-log.ts";

type UsageEvents = { emit(channel: string, data: unknown): void };
export type UsageRecord = { kind: string; provider: string; model: string; usage: Usage; note?: string };
export type AppendUsage = (record: UsageRecord) => void;
export type UsageOptions = { kind: string; note?: string };

export function publishUsage(
  events: UsageEvents | undefined,
  value: unknown,
  appendUsage?: AppendUsage,
  options: UsageOptions = { kind: "extension" },
): void {
  try {
    if (!value || typeof value !== "object") return;
    const m = value as Record<string, unknown>;
    if (m.role !== "assistant") return;
    const u = m.usage as Record<string, unknown> | undefined;
    // Rule: 优先写入 Pi 会话用量条目，让原生统计也计入后台调用。
    if (appendUsage && typeof m.provider === "string" && typeof m.model === "string" && u) {
      try {
        appendUsage({
          kind: options.kind,
          provider: m.provider,
          model: m.model,
          usage: u as unknown as Usage,
          ...(options.note ? { note: options.note } : {}),
        });
        return;
      } catch (error) {
        // Failure: 旧运行时或失效扩展上下文写入失败时退回事件通知。
        recordDiagnosticError("usage.append_error", error);
      }
    }
    if (!events || typeof events.emit !== "function") return;
    // Rule: 只发送最终响应计数与身份，不传正文、提示词、厂商价格或认证。
    events.emit("pi:model-usage:v1", {
      provider: m.provider, model: m.model, responseModel: m.responseModel, responseId: m.responseId,
      timestamp: m.timestamp, durationMs: m.durationMs, stopReason: m.stopReason,
      usage: u && { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cacheWrite1h: u.cacheWrite1h, totalTokens: u.totalTokens },
    });
  } catch (error) {
    // Failure: 可选统计消费者失败只记诊断，不改变模型结果或业务流程。
    recordDiagnosticError("usage.consumer_error", error);
  }
}
