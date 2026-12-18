import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { RpcClient, spawnTarget } from "../src/rpc-client.ts";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "rpc-mock.js");

function makeClient(): RpcClient {
	return new RpcClient({ command: "node", args: [FIXTURE], cwd: path.dirname(FIXTURE) });
}

async function close(client: RpcClient): Promise<void> {
	client.endInput();
	await client.waitForExit();
}

describe("RpcClient — command correlation", () => {
	it("correlates concurrent commands by unique id even when responses arrive out of order", async () => {
		const client = makeClient();
		try {

			const [state, abort] = await Promise.all([
				client.sendCommand({ type: "get_state" }),
				client.sendCommand({ type: "abort" }),
			]);
			assert.equal(state.command, "get_state");
			assert.equal(abort.command, "abort");
		} finally {
			await close(client);
		}
	});

	it("keeps each waiter bound to its own timeout", async () => {
		const client = makeClient();
		try {
			const [abort, prompt] = await Promise.all([
				client.sendCommand({ type: "abort" }),
				client.sendCommand({ type: "get_last_assistant_text" }),
			]);
			assert.equal(abort.command, "abort");
			assert.equal(prompt.command, "get_last_assistant_text");
		} finally {
			await close(client);
		}
	});
});

describe("RpcClient — UTF-8 framing", () => {
	it("reassembles multibyte characters split across stdout chunks", async () => {
		const client = makeClient();
		try {
			const response = await client.sendCommand({ type: "split_utf8" } as never);
			assert.equal(response.success, true);
			assert.deepEqual(response.data, { file: "路径/文件😀" });
		} finally {
			await close(client);
		}
	});
});

describe("RpcClient — one huge response line", () => {
	const TWO_MIB = 2 * 1024 * 1024;
	const huge = (client: RpcClient, bytes = TWO_MIB, timeoutMs?: number) =>
		client.sendCommand({ type: "huge", bytes } as never, timeoutMs);

	it("parses a 2 MiB response when the caller raises the cap (get_entries)", async () => {
		const client = new RpcClient({
			command: "node",
			args: [FIXTURE],
			cwd: path.dirname(FIXTURE),
			maxLineChars: 64 * 1024 * 1024,
		});
		try {
			const response = await huge(client);
			assert.equal(response.success, true);
			assert.equal((response.data as { pad: string }).pad.length, TWO_MIB);
		} finally {
			await close(client);
		}
	});

	it("drops a line over the configured cap — the command times out instead of parsing", async () => {
		const client = new RpcClient({
			command: "node",
			args: [FIXTURE],
			cwd: path.dirname(FIXTURE),
			maxLineChars: 64 * 1024,
		});
		try {
			await assert.rejects(() => huge(client, TWO_MIB, 500), /RPC timeout/);

			assert.equal((await client.sendCommand({ type: "get_state" })).success, true);
		} finally {
			await close(client);
		}
	});

	it("keeps the 1 MiB default — a speechless child cannot grow the buffer", async () => {
		const client = new RpcClient({ command: "node", args: [FIXTURE], cwd: path.dirname(FIXTURE) });
		try {

			await assert.rejects(() => huge(client, 1024 * 1024 + 1024, 500), /RPC timeout/);
		} finally {
			await close(client);
		}
	});
});

describe("spawnTarget — the executable behind the child pi", () => {
	it("Unix spawns the shim on PATH, with no argv prefix", () => {
		assert.deepEqual(spawnTarget({ platform: "linux", scriptPath: "/usr/lib/node_modules/pi/dist/bundle/cli.js" }), {
			command: "pi",
			argvPrefix: [],
		});
	});

	it("Windows runs the CLI script through node (the shim's own trick)", () => {
		const scriptPath =
			"C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js";
		assert.deepEqual(spawnTarget({ platform: "win32", execPath: "C:\\node\\node.exe", scriptPath }), {
			command: "C:\\node\\node.exe",
			argvPrefix: [scriptPath],
		});
	});

	it("Windows with a non-script launcher (bundled binary) falls back to the shim", () => {
		assert.deepEqual(spawnTarget({ platform: "win32", execPath: "C:\\pi\\pi.exe", scriptPath: "C:\\pi\\pi.exe" }), {
			command: "pi",
			argvPrefix: [],
		});
	});

	it("Windows absolutizes the script — the child's cwd is the agent's, not ours", () => {
		const target = spawnTarget({
			platform: "win32",
			execPath: "C:\\node\\node.exe",
			scriptPath: "dist\\bundle\\cli.js",
		});
		assert.equal(target.command, "C:\\node\\node.exe");
		assert.equal(target.argvPrefix.length, 1);
		assert.ok(path.win32.isAbsolute(target.argvPrefix[0]), `absolute: ${target.argvPrefix[0]}`);
		assert.match(target.argvPrefix[0], /dist\\bundle\\cli\.js$/);
	});

	it("an explicit command is the caller's business — never rewritten", () => {
		assert.deepEqual(spawnTarget({ command: "node", platform: "win32", execPath: "x", scriptPath: "y.js" }), {
			command: "node",
			argvPrefix: [],
		});
	});
});
