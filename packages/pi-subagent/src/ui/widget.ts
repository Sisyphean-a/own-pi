/** 状态 widget 通用渲染基础。 */

import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { styleRow as cardStyleRow, type StyledRow } from "./card.ts";
import { formatDuration, SPINNER_TICK_MS, Spinner } from "./spinner.ts";
import { type TickerHandle, ticker } from "./ticker.ts";
import { structRow } from "./width.ts";

const WIDGET_KEY = "pi-ui-status";

export const EXCERPT_INDENT = "   ";

export type WidgetStatus = "queued" | "running" | "idle" | "stopped" | "done" | "failed";

export type WidgetResult = "done" | "failed" | "stopped";

export interface CounterCounts {
	done: number;
	total: number;
	running?: number;
	queued?: number;
	idle?: number;
	failed?: number;
	stopped?: number;
}

export interface CounterPart {
	text: string;
	tone: "normal" | "error";
}

export function counterParts(c: CounterCounts): CounterPart[] {
	const parts: CounterPart[] = [{ text: `done ${c.done}/${c.total}`, tone: "normal" }];
	if (c.running) parts.push({ text: `${c.running} running`, tone: "normal" });

	if (c.queued) parts.push({ text: `${c.queued} queued`, tone: "normal" });
	if (c.idle) parts.push({ text: `${c.idle} idle`, tone: "normal" });
	if (c.failed) parts.push({ text: `${c.failed} failed`, tone: "error" });
	if (c.stopped) parts.push({ text: `${c.stopped} stopped`, tone: "normal" });
	return parts;
}

function statusToResult(status: WidgetStatus): WidgetResult | undefined {
	if (status === "done") return "done";
	if (status === "failed") return "failed";
	if (status === "stopped") return "stopped";
	return undefined;
}

export interface WidgetRow {
	style: "thinking" | "tool" | "text";
	content: string;
}

export interface WidgetItem {
	id: string;
	title: string;
	startedAt: number;
	status: WidgetStatus;

	rows?: WidgetRow[];

	indent?: number;
}

interface WidgetRender {
	render(width: number): string[];
	invalidate(): void;
}

export function renderWidgetItemLine(item: WidgetItem, theme: Theme, spinner: Spinner, width = 80): string[] {
	let status: string;
	let meta: string;
	if (item.status === "running") {
		status = theme.fg("accent", spinner.current());
		meta = `(${formatDuration(Date.now() - item.startedAt)})`;
	} else if (item.status === "failed") {
		status = theme.fg("error", "\u2717");
		meta = "(failed)";
	} else if (item.status === "stopped") {
		status = theme.fg("warning", "\u25a0");
		meta = "(stopped)";
	} else if (item.status === "idle") {

		status = theme.fg("muted", "\u2016");
		meta = "";
	} else if (item.status === "queued") {

		status = theme.fg("muted", "\u29d7");
		meta = "(queued)";
	} else {
		status = theme.fg("success", "\u2713");
		meta = "(done)";
	}

	const line = structRow({
		prefix: `${"  ".repeat(item.indent ?? 0)} ${status} `,
		content: item.title,
		suffix: meta ? theme.fg("muted", ` ${meta}`) : "",
		width,
		styleContent: (capped) => theme.fg("bashMode", capped),
	});

	const rows = (item.rows ?? []).map((r) =>
		structRow({
			prefix: `${"  ".repeat(item.indent ?? 0)}${EXCERPT_INDENT}`,
			content: r.content,
			width,
			keep: "tail",
			styleContent: (clipped) => styleRow({ ...r, content: clipped }, theme),
		}),
	);
	return [line, ...rows];
}

function styleRow(row: WidgetRow, theme: Theme): string {

	const styled: StyledRow = row.style === "text" ? { ...row, style: "muted" } : row;
	return cardStyleRow(styled, theme);
}

export class StatusWidget {

	private ui: ExtensionUIContext | undefined;
	private readonly rows = new Map<string, { item: WidgetItem; spinner: Spinner }>();
	private animation: TickerHandle | undefined;
	private registered = false;
	private tui: { requestRender(): void } | undefined;
	private total = 0;
	private done = 0;
	private failed = 0;
	private stopped = 0;

	private readonly title?: string;

	private readonly maxLines: number;

	constructor(ui: ExtensionUIContext, title?: string, maxLines = 8) {
		this.ui = ui;
		this.title = title;
		this.maxLines = maxLines;
	}

	add(item: WidgetItem): void {
		if (this.rows.has(item.id)) return;
		this.total++;
		this.rows.set(item.id, { item, spinner: new Spinner() });
		this.reconcile();
	}

	upsert(item: WidgetItem): void {
		const row = this.rows.get(item.id);
		if (!row) {
			this.add(item);
			return;
		}
		row.item = { ...row.item, status: item.status, rows: item.rows ?? row.item.rows };
		this.reconcile();
		this.tui?.requestRender();
	}

	updateStatus(id: string, status: WidgetStatus): void {
		const row = this.rows.get(id);
		if (!row) return;
		row.item = { ...row.item, status };
		this.reconcile();
		this.tui?.requestRender();
	}

	start(id: string, startedAt: number): void {
		const row = this.rows.get(id);
		if (!row) return;
		row.item = { ...row.item, status: "running", startedAt };
		this.reconcile();
		this.tui?.requestRender();
	}

	updateRows(id: string, rows: WidgetRow[]): void {
		const row = this.rows.get(id);
		if (!row) return;
		row.item = { ...row.item, rows };
		this.reconcile();
		this.tui?.requestRender();
	}

	remove(id: string, result?: WidgetResult): void {
		if (!this.rows.delete(id)) return;
		this.countResult(result);
		if (this.rows.size === 0) {
			this.dispose();
			return;
		}
		this.reconcile();
		this.tui?.requestRender();
	}

	rebind(ui: ExtensionUIContext | undefined): void {
		this.releaseWidget();
		this.ui = ui;
		if (!ui) {
			this.stopAnimation();
			return;
		}
		this.reconcile();
	}

	dispose(): void {
		this.stopAnimation();
		this.rows.clear();

		this.total = 0;
		this.done = 0;
		this.failed = 0;
		this.stopped = 0;
		this.releaseWidget();
	}

	private reconcile(): void {
		this.cleanupTerminal();
		if (this.rows.size === 0) {
			this.dispose();
			return;
		}

		this.registerWidget();
		if (this.hasRunning()) {
			if (!this.animation) {

				this.animation = ticker.subscribe(() => this.tick(), SPINNER_TICK_MS);
			}
		} else {
			this.stopAnimation();
		}
	}

	private hasRunning(): boolean {
		for (const { item } of this.rows.values()) {
			if (item.status === "running") return true;
		}
		return false;
	}

	private stopAnimation(): void {
		if (this.animation) {
			this.animation.unsubscribe();
			this.animation = undefined;
		}
	}

	private cleanupTerminal(): void {
		for (const [id, row] of this.rows) {
			if (statusToResult(row.item.status) !== undefined) {
				this.rows.delete(id);
				this.countResult(statusToResult(row.item.status));
			}
		}
	}

	private tick(): void {

		this.reconcile();
		this.tui?.requestRender();
	}

	private countResult(result: WidgetResult | undefined): void {
		if (result === "done") this.done++;
		else if (result === "failed") this.failed++;
		else if (result === "stopped") this.stopped++;
	}

	private metaLine(theme: Theme): string {
		if (this.total === 0) return "";
		const running = [...this.rows.values()].filter((r) => r.item.status === "running").length;
		const queued = [...this.rows.values()].filter((r) => r.item.status === "queued").length;
		const idle = [...this.rows.values()].filter((r) => r.item.status === "idle").length;
		const parts = counterParts({
			done: this.done,
			total: this.total,
			running,
			queued,
			idle,
			failed: this.failed,
			stopped: this.stopped,
		});
		return ` ${theme.fg("muted", `(${parts.map((p) => (p.tone === "error" ? theme.fg("error", p.text) : p.text)).join(" · ")})`)}`;
	}

	private registerWidget(): void {
		if (this.registered || !this.ui) return;
		this.ui.setWidget(
			WIDGET_KEY,
			(tui, theme) => {
				this.tui = tui as { requestRender(): void };
				return {
					render: (width: number) => this.render(theme, width),
					invalidate: () => {
						this.registered = false;
						this.tui = undefined;
					},
				} satisfies WidgetRender;
			},
			{ placement: "aboveEditor" },
		);
		this.registered = true;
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

	private render(theme: Theme, width?: number): string[] {
		const lines: string[] = [];
		if (this.title) {

			lines.push(
				` ${theme.fg("accent", "\u25cf")} ${theme.fg("toolTitle", theme.bold(this.title))}${this.metaLine(theme)}`,
			);
		}
		const rows = [...this.rows.values()];
		if (rows.length > this.maxLines) {

			const priority = (s: WidgetStatus) =>
				s === "running" ? 0 : s === "failed" ? 1 : s === "stopped" ? 2 : s === "queued" ? 3 : s === "idle" ? 4 : 5;
			const sorted = [...rows].sort((a, b) => priority(a.item.status) - priority(b.item.status));
			for (const row of sorted.slice(0, this.maxLines)) {
				lines.push(...renderWidgetItemLine(row.item, theme, row.spinner, width));
			}
			const rest = sorted.slice(this.maxLines);
			const restRunning = rest.filter((r) => r.item.status === "running").length;
			const restFailed = rest.filter((r) => r.item.status === "failed").length;
			const restIdle = rest.filter((r) => r.item.status === "idle").length;
			const restQueued = rest.filter((r) => r.item.status === "queued").length;
			const restParts: string[] = [`+${rest.length} more`];
			if (restRunning) restParts.push(`${restRunning} running`);
			if (restFailed) restParts.push(theme.fg("error", `${restFailed} failed`));
			if (restQueued) restParts.push(`${restQueued} queued`);
			if (restIdle) restParts.push(`${restIdle} idle`);
			lines.push(` ${theme.fg("muted", `\u2026 ${restParts.join(" · ")}`)}`);
		} else {
			for (const row of rows) {
				lines.push(...renderWidgetItemLine(row.item, theme, row.spinner, width));
			}
		}
		return lines;
	}
}
