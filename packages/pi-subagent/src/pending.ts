/** 尚未投递报告的排队行与完成确认。 */

import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { capPlain, structRow } from "./ui/width.ts";
import type { AgentCompletion } from "./agent-process.ts";
import { NOTIFICATION_CUSTOM_TYPE, type NotificationAgent } from "./notification.ts";
import { agentTitle } from "./views.ts";

const WIDGET_KEY = "pi-subagent-pending";

const HEAD_MAX = 200;

type CompletionStatus = AgentCompletion["status"];

function outcomeWord(status: CompletionStatus): string | undefined {
	return status === "completed" ? undefined : status;
}

function head(output: string): string {
	for (const line of output.split(/\r?\n/)) {
		const text = line.trim();
		if (text) return text;
	}
	return "";
}

export function pendingLine(
	agent: { agentId: string; label: string },
	completion: { status: CompletionStatus; output: string },
): string {
	const state = [outcomeWord(completion.status), "queued"].filter((part) => part !== undefined).join(" · ");
	const title = `Agent ${agentTitle(agent.agentId, agent.label)} (${state})`;
	const text = capPlain(head(completion.output), HEAD_MAX);
	return text ? `${title}: ${text}` : title;
}

export function reportOf(message: unknown): string | undefined {
	const m = message as { role?: unknown; customType?: unknown; details?: { report_id?: unknown } } | undefined;
	if (m?.role !== "custom" || m.customType !== NOTIFICATION_CUSTOM_TYPE) return undefined;
	return typeof m.details?.report_id === "string" ? m.details.report_id : undefined;
}

export type Transcript = { getEntries(): readonly unknown[] };

export function landedReports(session: Transcript | undefined): Set<string> {
	const landed = new Set<string>();
	if (!session) return landed;
	for (const entry of session.getEntries()) {
		const e = entry as { type?: unknown; customType?: unknown; details?: { report_id?: unknown } };
		if (e?.type !== "custom_message" || e.customType !== NOTIFICATION_CUSTOM_TYPE) continue;
		const id = e.details?.report_id;
		if (typeof id === "string") landed.add(id);
	}
	return landed;
}

interface PendingEntry {

	reportId: string;
	line: string;

	report: PendingReport;

	queuedAt: number;

	retriedAt?: number;
}

const RETRY_COOLDOWN_MS = 5_000;

export interface PendingReport {

	reportId: string;
	agent: NotificationAgent;
	completion: AgentCompletion;
}

export class PendingReports {

	private ui: ExtensionUIContext | undefined;

	private readonly entries = new Map<number, PendingEntry>();
	private nextId = 1;
	private registered = false;
	private tui: { requestRender(): void } | undefined;

	private readonly retryCooldownMs: number;

	constructor(ui: ExtensionUIContext, opts: { retryCooldownMs?: number } = {}) {
		this.ui = ui;
		this.retryCooldownMs = opts.retryCooldownMs ?? RETRY_COOLDOWN_MS;
	}

	hasPending(): boolean {
		return this.entries.size > 0;
	}

	add(agent: NotificationAgent, completion: AgentCompletion, reportId: string): void {
		this.entries.set(this.nextId++, {
			reportId,
			line: pendingLine(agent, completion),
			report: { reportId, agent, completion },
			queuedAt: Date.now(),
		});
		this.refresh();
	}

	reconcile(
		landed: ReadonlySet<string>,
		queuedBefore: number,
		deliver: (report: PendingReport) => void,
	): { retired: number; handed: number } {
		const now = Date.now();
		let retired = 0;
		let handed = 0;
		for (const [id, entry] of this.entries) {
			if (landed.has(entry.reportId)) {
				this.entries.delete(id);
				retired++;
				continue;
			}
			if (entry.queuedAt > queuedBefore) continue;
			if (entry.retriedAt !== undefined && now - entry.retriedAt < this.retryCooldownMs) continue;
			entry.retriedAt = now;
			deliver(entry.report);
			handed++;
		}
		if (retired > 0) this.refresh();
		return { retired, handed };
	}

	settle(message: unknown): void {
		const reportId = reportOf(message);
		if (!reportId) return;
		for (const [id, entry] of this.entries) {
			if (entry.reportId !== reportId) continue;
			this.entries.delete(id);
			this.refresh();
			return;
		}
	}

	dispose(): void {
		this.entries.clear();
		this.releaseWidget();
	}

	rebind(ui: ExtensionUIContext | undefined): void {
		this.releaseWidget();
		this.ui = ui;
		this.refresh();
	}

	private releaseWidget(): void {
		if (this.registered && this.ui) {
			try {
				this.ui.setWidget(WIDGET_KEY, undefined);
			} catch {

			}
		}
		this.registered = false;
		this.tui = undefined;
	}

	private refresh(): void {
		if (!this.ui) return;
		if (this.entries.size === 0) {
			this.releaseWidget();
			return;
		}
		if (!this.registered) {
			this.ui.setWidget(
				WIDGET_KEY,
				(tui: unknown, theme: Theme) => {
					this.tui = tui as { requestRender(): void };
					return {
						render: (width: number) => this.render(theme, width),
						invalidate: () => {
							this.registered = false;
							this.tui = undefined;
						},
					};
				},
				{ placement: "aboveEditor" },
			);
			this.registered = true;
		}
		this.tui?.requestRender();
	}

	private render(theme: Theme, width: number): string[] {
		return [...this.entries.values()].map((entry) =>
			structRow({
				prefix: " ",
				content: entry.line,
				width,
				styleContent: (capped) => theme.fg("dim", capped),
			}),
		);
	}
}
