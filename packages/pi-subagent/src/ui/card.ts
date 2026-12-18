/** 内置 UI 卡片渲染基础（随包内置，避免外部依赖）。 */

import { keyHint, type Theme, truncateToVisualLines } from "@earendil-works/pi-coding-agent";
import { Box, type Component, Container, Text, truncateToWidth } from "@earendil-works/pi-tui";

export type { Component } from "@earendil-works/pi-tui";

import { Spinner, safeTitle } from "./spinner.ts";

export interface CardIcon {
	glyph: string;
	color: "accent" | "success" | "error" | "warning" | "muted";
}

export const successIcon: CardIcon = { glyph: "\u2713", color: "success" };
export const errorIcon: CardIcon = { glyph: "\u2717", color: "error" };
export const stoppedIcon: CardIcon = { glyph: "\u25a0", color: "warning" };

interface CardHeader {
	icon: CardIcon;

	title?: string;

	name?: string;

	tail?: { text: string; color: "error" | "muted" | "warning" };

	meta?: string[];
}

function renderIcon(icon: CardIcon, theme: Theme): string {
	return theme.fg(icon.color, icon.glyph);
}

function renderNameTitle(name: string, title: string | undefined, theme: Theme): string {
	const bold = theme.fg("toolTitle", theme.bold(name));
	return title ? `${bold} ${theme.fg("bashMode", `"${safeTitle(title)}"`)}` : bold;
}

export function renderHeader(header: CardHeader, theme: Theme): string {
	const marker = renderIcon(header.icon, theme);
	let tail = "";
	if (header.tail) {
		tail = ` ${theme.fg(header.tail.color, header.tail.text)}`;
	}
	const meta = header.meta?.length ? theme.fg("muted", ` (${header.meta.join(" \u00b7 ")})`) : "";
	const titlePart = header.name ? renderNameTitle(header.name, header.title, theme) : (header.title ?? "");
	return `${marker} ${titlePart}${tail}${meta}`;
}

const PREVIEW_LINES = 5;

const PREVIEW_HEAD_LINES = 10;

const PREVIEW_CACHE = new Map<string, ReturnType<typeof truncateToVisualLines>>();
const PREVIEW_CACHE_MAX = 128;
function previewKey(body: string, w: number): string {
	return `${w}:${body.length}:${body.slice(0, 32)}\u0000${body.slice(-32)}`;
}

export function textLine(text: string): Component {
	return new Text(text, 0, 0);
}

export type BodyComponent = Text | Container | { invalidate: () => void; render: (w: number) => readonly string[] };

export function contentRow(styled: string, x = 0): Component {
	return new Text(`\n${styled}`, x, 0);
}

function foldedBlock(styledRows: string[], theme: Theme, expanded = false): BodyComponent {
	return foldedBlockWith(styledRows, theme, expanded, "tail", PREVIEW_LINES);
}

function foldedBlockHead(styledRows: string[], theme: Theme, expanded = false): BodyComponent {
	return foldedBlockWith(styledRows, theme, expanded, "head", PREVIEW_HEAD_LINES);
}

function foldedBlockWith(
	styledRows: string[],
	theme: Theme,
	expanded: boolean,
	dir: "head" | "tail",
	lines: number,
): BodyComponent {
	if (expanded) {

		return { invalidate: () => {}, render: () => ["", ...styledRows] };
	}
	const body = styledRows.join("\n");
	return {
		invalidate: () => {},
		render: (w: number) => {
			const cacheKey = `${dir}:${previewKey(body, w)}`;
			let preview = PREVIEW_CACHE.get(cacheKey);
			if (!preview) {
				if (dir === "tail") {
					preview = truncateToVisualLines(body, lines, w, 0);
				} else {

					const all = body.split("\n");
					const visual = truncateToVisualLines(body, 100000, w, 0);
					const totalVisual = visual.visualLines.length;
					if (totalVisual <= lines) {
						preview = { visualLines: visual.visualLines, skippedCount: 0 } as ReturnType<typeof truncateToVisualLines>;
					} else {
						const headBody = all.slice(0, lines).join("\n");
						const headPreview = truncateToVisualLines(headBody, lines, w, 0);
						preview = {
							visualLines: headPreview.visualLines,
							skippedCount: totalVisual - headPreview.visualLines.length,
						} as ReturnType<typeof truncateToVisualLines>;
					}
				}
				if (PREVIEW_CACHE.size >= PREVIEW_CACHE_MAX) {
					const first = PREVIEW_CACHE.keys().next().value as string | undefined;
					if (first !== undefined) PREVIEW_CACHE.delete(first);
				}
				PREVIEW_CACHE.set(cacheKey, preview);
			}
			if (preview.skippedCount === 0) return ["", ...preview.visualLines];
			const hint =
				dir === "head"
					? `${theme.fg("muted", `... (${preview.skippedCount} more lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`
					: `${theme.fg("muted", `... (${preview.skippedCount} earlier lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
			return ["", truncateToWidth(hint, w, "..."), ...preview.visualLines];
		},
	};
}

function foldedContent(styled: string, color: (line: string) => string, theme: Theme): BodyComponent {
	return foldedBlock(styled.split("\n").map(color), theme);
}

function contentBlock(styled: string, color: (line: string) => string, expanded: boolean, theme: Theme): BodyComponent {
	if (expanded) {
		const lines = styled.split("\n");
		const cmp = new Container();
		cmp.addChild(contentRow(color(lines[0])));
		for (const line of lines.slice(1)) cmp.addChild(new Text(color(line), 0, 0));
		return cmp;
	}
	return foldedContent(styled, color, theme);
}

export interface CardBody {

	error?: string;

	message?: string;

	extra?: BodyComponent[];
}

export interface CardConfig {
	header?: CardHeader;
	body?: CardBody;

	footer?: string;
	expanded: boolean;
}

function cardContent(theme: Theme, sections: { header?: string; body?: BodyComponent[]; footer?: string }): Component {
	const cmp = new Container();
	if (sections.header) cmp.addChild(new Text(sections.header, 0, 0));
	for (const part of sections.body ?? []) cmp.addChild(part);
	if (sections.footer) cmp.addChild(contentRow(theme.fg("muted", sections.footer)));
	return cmp;
}

export function renderCard(config: CardConfig, theme: Theme): Component {
	const sections: { header?: string; body?: BodyComponent[]; footer?: string } = {};
	if (config.header) sections.header = renderHeader(config.header, theme);

	const bodyParts: BodyComponent[] = [];
	const b = config.body;
	if (b) {

		if (b.extra?.length) bodyParts.push(...b.extra);
		if (b.error) bodyParts.push(contentBlock(b.error, (l) => theme.fg("dim", l), config.expanded, theme));
		if (b.message) bodyParts.push(contentBlock(b.message, (l) => theme.fg("toolOutput", l), config.expanded, theme));
	}
	if (bodyParts.length) sections.body = bodyParts;
	if (config.footer) sections.footer = config.footer;

	return cardContent(theme, sections);
}

export function cardShell(theme: Theme, bg: Parameters<Theme["bg"]>[0], ...children: BodyComponent[]): Box {
	const cmp = new Box(1, 1, (t: string) => theme.bg(bg, t));
	for (const child of children) cmp.addChild(child);
	return cmp;
}

type RowStyle = "thinking" | "tool" | "text" | "muted";

export interface StyledRow {
	style: RowStyle;
	content: string;
}

export function styleRow(row: StyledRow, theme: Theme): string {
	switch (row.style) {
		case "thinking":
			return theme.italic(theme.fg("thinkingText", row.content));
		case "tool":
			return theme.fg("toolTitle", row.content);
		case "muted":
			return theme.fg("muted", row.content);
		default:
			return row.content;
	}
}

type CardStatus = "processing" | "success" | "error" | "stop";

interface DataCardConfig {

	status: CardStatus;

	name: string;

	title?: string;

	tail?: string;

	meta?: string[];

	body?: string | StyledRow[];

	preview?: "head" | "tail";

	footer?: string;

	error?: string;
	expanded: boolean;

	bare?: boolean;
}

export function iconForStatus(status: CardStatus, spinner?: Spinner): CardIcon {
	switch (status) {
		case "processing":
			return { glyph: (spinner ?? new Spinner()).current(), color: "accent" };
		case "error":
			return { glyph: "\u2717", color: "error" };
		case "stop":
			return { glyph: "\u25a0", color: "warning" };
		default:
			return { glyph: "\u2713", color: "success" };
	}
}

export function dataCard(config: DataCardConfig, theme: Theme, spinner?: Spinner): Component {
	return renderCard(
		{
			header: config.bare
				? undefined
				: {
						icon: iconForStatus(config.status, spinner),
						name: config.name,
						title: config.title,
						tail: config.tail ? { text: config.tail, color: config.status === "error" ? "error" : "muted" } : undefined,
						meta: config.meta,
					},
			body:
				config.body || config.error
					? typeof config.body === "string"
						? config.preview === "head"
							? {
									extra: [
										foldedBlockHead(
											config.body.split("\n").map((l) => theme.fg("toolOutput", l)),
											theme,
											config.expanded,
										),
									],
									error: config.error,
								}
							: { message: config.body, error: config.error }
						: {
								extra: (config.body as StyledRow[]).length
									? [
											(config.preview === "head" ? foldedBlockHead : foldedBlock)(
												(config.body as StyledRow[]).map((r) => styleRow(r, theme)),
												theme,
												config.expanded,
											),
										]
									: undefined,
								error: config.error,
							}
					: undefined,
			expanded: config.expanded,
			footer: config.footer,
		},
		theme,
	);
}
