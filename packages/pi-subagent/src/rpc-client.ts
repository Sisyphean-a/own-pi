/** 子进程 JSONL RPC 客户端：启动、请求应答与行分帧。 */

import { type ChildProcess, spawn } from "node:child_process";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { parseLine, type RpcCommand, type RpcEvent, type RpcResponse, serializeCommand } from "./protocol.ts";

export interface RpcClientOptions {

	args: string[];
	cwd: string;

	env?: NodeJS.ProcessEnv;

	command?: string;

	maxLineChars?: number;
	onEvent?: (event: RpcEvent) => void;

	onExit?: () => void;
}

export function spawnTarget(opts: {

	command?: string;
	platform?: NodeJS.Platform;
	execPath?: string;

	scriptPath?: string;
}): { command: string; argvPrefix: string[] } {
	if (opts.command !== undefined) return { command: opts.command, argvPrefix: [] };
	const platform = opts.platform ?? process.platform;
	const scriptPath = opts.scriptPath ?? process.argv[1];

	if (platform === "win32" && /\.[cm]?js$/i.test(scriptPath ?? "")) {
		const script = scriptPath as string;

		const absolute = path.win32.isAbsolute(script) ? script : path.win32.resolve(script);
		return { command: opts.execPath ?? process.execPath, argvPrefix: [absolute] };
	}
	return { command: "pi", argvPrefix: [] };
}

const RESPONSE_TIMEOUT_MS = 10_000;

const MAX_LINE_CHARS = 1024 * 1024;

const MAX_STDERR = 64 * 1024;

interface PendingWaiter {
	resolve: (response: RpcResponse) => void;
	reject: (err: Error) => void;
	timer: NodeJS.Timeout;
}

export class RpcClient {
	private readonly proc: ChildProcess;
	private readonly options: RpcClientOptions;
	private readonly pending = new Map<string, PendingWaiter>();
	private readonly decoder = new StringDecoder("utf8");
	private seq = 0;
	private buffer = "";
	private readonly maxLineChars: number;
	private stderr = "";
	private closed = false;
	private exitPromise: Promise<{ code: number | null; signal: string | null }>;
	private resolveExit!: (value: { code: number | null; signal: string | null }) => void;

	constructor(options: RpcClientOptions) {
		this.options = options;
		this.maxLineChars = options.maxLineChars ?? MAX_LINE_CHARS;
		this.exitPromise = new Promise((resolve) => {
			this.resolveExit = resolve;
		});

		const argv = options.command === undefined ? ["--mode", "rpc", ...options.args] : options.args;
		const target = spawnTarget({ command: options.command });
		const proc = spawn(target.command, [...target.argvPrefix, ...argv], {
			cwd: options.cwd,
			env: { ...process.env, ...options.env },
			stdio: ["pipe", "pipe", "pipe"],

			...(process.platform !== "win32" ? { detached: true } : {}),
		});
		this.proc = proc;

		proc.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
		proc.stderr.on("data", (chunk: Buffer) => {
			const text = chunk.toString();
			if (this.stderr.length < MAX_STDERR) this.stderr += text.slice(0, MAX_STDERR - this.stderr.length);
		});

		proc.stdin.on("error", (err) => this.failAll(err));
		proc.on("error", (err) => this.failAll(err));
		proc.on("close", (code, signal) => {
			this.closed = true;
			this.failAll(new Error(this.stderr.trim() || `pi exited (code ${code})`));
			options.onExit?.();
			this.resolveExit({ code, signal });
		});
	}

	get stderrText(): string {
		return this.stderr;
	}

	get isClosed(): boolean {
		return this.closed;
	}

	get exitCode(): number | null {
		return this.proc.exitCode;
	}

	waitForExit(): Promise<{ code: number | null; signal: string | null }> {
		return this.exitPromise;
	}

	sendCommand(command: RpcCommand, timeoutMs = RESPONSE_TIMEOUT_MS): Promise<RpcResponse> {

		const cmd = { ...command, id: `c${++this.seq}` };
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(cmd.id);
				reject(new Error(`RPC timeout waiting for "${command.type}" response`));
			}, timeoutMs);

			this.pending.set(cmd.id, { resolve, reject, timer });
			const stdin = this.proc.stdin;

			if (!stdin || stdin.writableEnded || stdin.destroyed) {
				clearTimeout(timer);
				this.pending.delete(cmd.id);
				reject(new Error(`RPC stdin closed (cannot send "${command.type}")`));
				return;
			}
			stdin.write(serializeCommand(cmd), (err) => {
				if (!err) return;
				clearTimeout(timer);
				this.pending.delete(cmd.id);
				reject(err);
			});
		});
	}

	endInput(): void {
		const stdin = this.proc.stdin;
		if (!stdin || stdin.destroyed || stdin.writableEnded) return;
		stdin.end();
	}

	kill(signal: NodeJS.Signals = "SIGTERM"): void {
		if (this.closed || this.proc.exitCode !== null) return;
		const pid = this.proc.pid;
		if (pid === undefined) return;
		if (process.platform !== "win32") {
			try {

				process.kill(-pid, signal);
				return;
			} catch {

			}
		}
		try {
			this.proc.kill(signal);
		} catch {

		}
	}

	private onData(chunk: Buffer): void {
		this.buffer += this.decoder.write(chunk);

		for (;;) {
			const idx = this.buffer.indexOf("\n");
			if (idx === -1) break;
			const line = this.buffer.slice(0, idx);
			this.buffer = this.buffer.slice(idx + 1);

			if (line.length > this.maxLineChars) continue;
			this.handleLine(line);
		}
		if (this.buffer.length > this.maxLineChars) {

			this.buffer = "";
		}
	}

	private handleLine(line: string): void {
		const parsed = parseLine(line);
		if (!parsed) return;

		if (parsed.kind === "response") {
			const { id } = parsed.response;
			if (!id) return;
			const waiter = this.pending.get(id);
			if (!waiter) return;
			clearTimeout(waiter.timer);
			this.pending.delete(id);
			waiter.resolve(parsed.response);
			return;
		}

		this.options.onEvent?.(parsed.event);
	}

	private failAll(err: Error): void {
		for (const [id, waiter] of this.pending) {
			clearTimeout(waiter.timer);
			this.pending.delete(id);
			waiter.reject(err);
		}
	}
}
