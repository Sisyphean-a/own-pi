/** 终端宽度安全：截断、折叠与结构行拼接。 */

import { visibleWidth } from "@earendil-works/pi-tui";

export function clipTail(s: string, max = 60): string {
	const clean = s.replace(/\s+/g, " ").trim();
	if (visibleWidth(clean) <= max) return clean;
	const chars = [...clean];
	let w = 0;
	let tail = "";
	for (let i = chars.length - 1; i >= 0; i--) {
		const cw = visibleWidth(chars[i]);
		if (w + cw > max - 1) break;
		tail = chars[i] + tail;
		w += cw;
	}
	return `\u2026${tail}`;
}

export function capPlain(s: string, max: number): string {
	if (visibleWidth(s) <= max) return s;
	let w = 0;
	let head = "";
	for (const ch of s) {
		const cw = visibleWidth(ch);
		if (w + cw > max - 1) break;
		head += ch;
		w += cw;
	}
	return `${head}\u2026`;
}

export function safeTitle(title: string | undefined, max?: number): string {
	const flat = (title ?? "(untitled)")
		.replace(/[\r\n\t]+/g, " ")
		.replace(/"/g, "'")
		.trim();
	if (max === undefined) return flat;
	return capPlain(flat, max);
}

/**
 * One structural row that always fits `width`:
 *
 *   [prefix] content [suffix]
 *
 * - `prefix` fixes the alignment (styled OK; visibleWidth skips ANSI).
 * - `content` is plain text — flattened and capped to exactly what's left,
 *   zero safety margin (same metric as pi's crash check).
 * - `suffix` is right-side text that must stay visible (live meta), styled OK.
 *
 * Which end of over-long content to sacrifice is the caller's call:
 * "head" (default) keeps the beginning (titles); "tail" keeps the latest
 * (activity streams, pi-bash style).
 */
export function structRow(opts: {
	prefix: string;
	content: string;
	suffix?: string;
	width: number;
	keep?: "head" | "tail";
	styleContent?: (capped: string) => string;
}): string {
	const flat = opts.content.replace(/[\r\n\t]+/g, " ").trim();
	const avail = Math.max(0, opts.width - visibleWidth(opts.prefix) - visibleWidth(opts.suffix ?? ""));
	const capped = opts.keep === "tail" ? clipTail(flat, avail) : capPlain(flat, avail);
	return `${opts.prefix}${opts.styleContent ? opts.styleContent(capped) : capped}${opts.suffix ?? ""}`;
}
