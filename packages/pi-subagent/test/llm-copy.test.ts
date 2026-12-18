import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QUEUE_COPY, TOOL_COPY } from "../src/copy.ts";

const CHAR_BUDGET = 2_460;

const GUIDELINE_BUDGET = 7;

const entries = Object.entries(TOOL_COPY);

const copyChars = (tool: (typeof entries)[number][1]): number =>
	tool.description.length +
	tool.snippet.length +
	tool.guidelines.join("").length +
	Object.values(tool.paramDescriptions).join("").length;

const queueChars = Object.values(QUEUE_COPY).reduce((sum, line) => sum + line.length, 0);

const totalChars = (): number => entries.reduce((sum, [, tool]) => sum + copyChars(tool), 0) + queueChars;

describe("LLM copy — shape", () => {
	it("every tool has a snippet: without one it is missing from the tool list", () => {
		for (const [name, tool] of entries) {
			assert.ok(tool.snippet.trim().length > 0, `${name} has no promptSnippet`);
		}
	});

	it("every guideline is a rule, not a paragraph", () => {
		for (const [name, tool] of entries) {
			for (const rule of tool.guidelines) {
				assert.ok(rule.trim().length > 0, `${name} has an empty guideline`);
				assert.ok(rule.length <= 200, `${name} guideline is ${rule.length} chars — split it or cut it: ${rule}`);
			}
		}
	});

	it("no guideline is duplicated across tools (pi de-duplicates, so the copy is wasted)", () => {
		const seen = new Map<string, string>();
		for (const [name, tool] of entries) {
			for (const rule of tool.guidelines) {
				const prior = seen.get(rule);
				assert.equal(prior, undefined, `"${rule}" appears in both ${prior} and ${name}`);
				seen.set(rule, name);
			}
		}
	});
});

describe("LLM copy — budget", () => {
	it(`total stays under ${CHAR_BUDGET} characters`, () => {
		const total = totalChars();
		assert.ok(
			total <= CHAR_BUDGET,
			`LLM copy is ${total} chars, budget ${CHAR_BUDGET}. Cutting is the default; if the growth is right, raise the budget in this commit.`,
		);
	});

	it("a queued line says what ends the wait (nobody should re-spawn or poll it)", () => {
		assert.match(QUEUE_COPY.spawn, /starts when/);
		assert.match(QUEUE_COPY.wake, /delivered when/);
	});

	it(`guidelines stay under ${GUIDELINE_BUDGET} (one out, one in)`, () => {
		const total = entries.reduce((sum, [, tool]) => sum + tool.guidelines.length, 0);
		assert.ok(total <= GUIDELINE_BUDGET, `${total} guidelines, budget ${GUIDELINE_BUDGET}`);
	});

	it("a parameter description is only there when the name does not say it", () => {

		for (const name of ["prompt", "label", "message"]) {
			for (const [tool, copy] of entries) {
				const params: Record<string, string> = copy.paramDescriptions;
				assert.equal(params[name], undefined, `${tool}.${name} has a description — the name already says it`);
			}
		}
	});
});
