/** 上下文溢出保护：截断预览与临时文件 stash。 */

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { truncateHead, truncateTail } from "@earendil-works/pi-coding-agent";

interface ContextStash {

	text: string;

	stashPath?: string;
}

export function truncationMarker(stashPath: string): string {
	return `\n\n(output truncated — full output: ${stashPath})`;
}

export function stashOverflow(fullText: string, key: string, opts?: { keep?: "head" | "tail" }): ContextStash {
	const result = opts?.keep === "tail" ? truncateTail(fullText) : truncateHead(fullText);
	if (!result.truncated) return { text: result.content };
	const file = path.join(tmpdir(), `pi-stash-${createHash("sha1").update(key).digest("hex").slice(0, 8)}.txt`);
	try {
		writeFileSync(file, fullText, "utf8");
		return { text: result.content, stashPath: file };
	} catch {
		return { text: result.content };
	}
}
