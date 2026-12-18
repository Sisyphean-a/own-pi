import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getKeybindings, KeybindingsManager, setKeybindings, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { expandHintText } from "../src/ui/view.ts";

function withExpandBinding() {
	const original = getKeybindings();
	setKeybindings(
		new KeybindingsManager(
			{ ...TUI_KEYBINDINGS, "app.tools.expand": { defaultKeys: "ctrl+o", description: "Expand tool result" } },
			{ "app.tools.expand": "ctrl+o" },
		),
	);
	return () => setKeybindings(original);
}

afterEach(() => {

	if (getKeybindings().getKeys("app.tools.expand").length) {
		throw new Error("expand-hint tests must restore the global keybinding table");
	}
});

describe("expandHintText", () => {
	it("no hint when the card has no content to expand", () => {
		assert.equal(expandHintText(undefined), "");
		assert.equal(expandHintText({}), "");
		assert.equal(expandHintText({ content: "" }), "");
	});

	it("no hint when the binding is unbound — nothing promised", () => {
		assert.equal(expandHintText({ content: "full text" }), "");
		assert.equal(expandHintText({ content: "x", fullContent: "x" }), "");
		assert.equal(expandHintText({ content: "cut", fullContent: "x", outputPath: "/tmp/x.txt" }), "");
	});

	it("renders the meta-parenthesis hint whenever content exists — truncated or not", () => {
		const restore = withExpandBinding();
		try {

			assert.equal(expandHintText({ content: "full text" }), "ctrl+o to expand");

			assert.equal(
				expandHintText({ content: "cut", fullContent: "x".repeat(99), outputPath: "/tmp/x.txt" }),
				"ctrl+o to expand",
			);

			assert.equal(expandHintText({ fullContent: "x" }), "ctrl+o to expand");
		} finally {
			restore();
		}
	});
});
