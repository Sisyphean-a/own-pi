/** 加载动画与耗时格式化。 */

export const SPINNER_TICK_MS = 80;

const SPINNER = ["\u280b", "\u2819", "\u2839", "\u2838", "\u283c", "\u2834", "\u2826", "\u2827", "\u2807", "\u280f"];

export class Spinner {
	private readonly startedAt = Date.now();
	current(): string {
		return SPINNER[Math.floor((Date.now() - this.startedAt) / SPINNER_TICK_MS) % SPINNER.length];
	}
}

export function formatDuration(ms: number): string {
	return `${(ms / 1000).toFixed(1)}s`;
}

export function durationMeta(
	status: "processing" | "success" | "error" | "stop",
	startedAt?: number,
	endedAt?: number,
): string | undefined {
	if (startedAt == null) return undefined;
	if (status === "processing") return `Elapsed ${formatDuration(Date.now() - startedAt)}`;
	return `Took ${formatDuration((endedAt ?? Date.now()) - startedAt)}`;
}

export { clipTail, safeTitle } from "./width.ts";
