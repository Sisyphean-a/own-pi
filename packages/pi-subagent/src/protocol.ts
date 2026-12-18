/** JSONL 协议编解码与树内消息路由的纯函数层。 */

export interface RpcCommandPrompt {
	type: "prompt";
	message: string;

	streamingBehavior?: "steer" | "followUp";
}

interface RpcCommandAbort {
	type: "abort";
}

interface RpcCommandGetLastAssistantText {
	type: "get_last_assistant_text";
}

interface RpcCommandGetState {
	type: "get_state";
}

interface RpcCommandGetSessionStats {
	type: "get_session_stats";
}

interface RpcCommandGetEntries {
	type: "get_entries";

	since?: string;
}

export type RpcCommand =
	| RpcCommandPrompt
	| RpcCommandAbort
	| RpcCommandGetLastAssistantText
	| RpcCommandGetState
	| RpcCommandGetSessionStats
	| RpcCommandGetEntries;

interface RpcResponseSuccess<T = unknown> {
	id?: string;
	type: "response";
	command: string;
	success: true;
	data?: T;
}

interface RpcResponseError {
	id?: string;
	type: "response";
	command: string;
	success: false;
	error: string;
}

export type RpcResponse = RpcResponseSuccess | RpcResponseError;

export type RpcEvent = { type: string } & Record<string, unknown>;

type ParsedLine = { kind: "response"; response: RpcResponse } | { kind: "event"; event: RpcEvent };

export interface AgentMessage {

	to: string;

	from: string;

	message: string;
}

export type RouteDecision =
	| { kind: "parent"; message: AgentMessage }
	| { kind: "child"; childId: string; message: AgentMessage }
	| { kind: "error"; reason: string };

export function routeMessage(message: AgentMessage, childIds: readonly string[], hasParent: boolean): RouteDecision {
	if (message.to === "@parent") {
		return hasParent ? { kind: "parent", message } : { kind: "error", reason: "root session has no parent" };
	}

	const target = message.to.startsWith("@") ? message.to.slice(1) : message.to;
	if (childIds.includes(target)) {
		return { kind: "child", childId: target, message };
	}

	return { kind: "error", reason: `${message.to} is not running any more — spawn a new agent instead.` };
}

export function stripIdRef(raw: string): string {
	return raw.trim().replace(/^@/, "");
}

export function formatFrom(from: string): string {
	return from ? `[from ${from}] ` : "";
}

export function serializeCommand(command: RpcCommand): string {
	return `${JSON.stringify(command)}\n`;
}

export function parseLine(line: string): ParsedLine | null {
	const trimmed = line.trim();
	if (!trimmed) return null;

	let value: unknown;
	try {
		value = JSON.parse(trimmed);
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null) return null;

	const obj = value as Record<string, unknown>;

	if (obj.type === "response") {
		if (typeof obj.command !== "string" || typeof obj.success !== "boolean") return null;
		return { kind: "response", response: value as RpcResponse };
	}

	if (typeof obj.type === "string") {
		return { kind: "event", event: value as RpcEvent };
	}

	return null;
}
