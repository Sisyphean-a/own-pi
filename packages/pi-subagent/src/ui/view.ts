/** 工具卡片视图组合与展开提示。 */

import {
	type AgentToolResult,
	keyText,
	type Theme,
	type ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { type Component, dataCard, iconForStatus, renderHeader, type StyledRow, textLine } from "./card.ts";
import { SPINNER_TICK_MS, Spinner } from "./spinner.ts";
import { ticker } from "./ticker.ts";

interface RenderContext {
	args: unknown;
	state?: { spinner?: unknown; startedAt?: number; lastData?: unknown; animation?: unknown };
	toolCallId: string;
	invalidate: () => void;
	lastComponent: unknown;
	cwd: string;
	executionStarted: boolean;
	argsComplete: boolean;
	isPartial: boolean;
	expanded: boolean;
	showImages: boolean;
	isError: boolean;
}

type CardStatus = "processing" | "success" | "error" | "stop";

interface ViewContext<Args, Data> {
	args: Args;
	result?: { data: Data; error?: string };
	status: CardStatus;
	expanded?: boolean;
}

interface ViewResultData {
	data?: unknown;
	error?: string;
	status?: "success" | "error" | "stop";
}

type ViewBody<Args, Data> =
	| { text: (ctx: ViewContext<Args, Data>) => string }
	| { list: { of: (ctx: ViewContext<Args, Data>) => unknown[]; fields: string[] } }
	| {
			rows: {
				of: (ctx: ViewContext<Args, Data>) => unknown[];
				rows: Array<{
					style?: "thinking" | "tool" | "text" | "muted";
					content: (
						ctx: ViewContext<Args, Data>,
						item: unknown,
					) => string | { style: "thinking" | "tool" | "text" | "muted"; content: string };
				}>;
			};
	  };

interface ToolView<Args, Data> {

	name: string;

	title?: (ctx: ViewContext<Args, Data>) => string;

	tail?: (ctx: ViewContext<Args, Data>) => string | undefined;

	meta?: (ctx: ViewContext<Args, Data>) => string[] | undefined;

	body?: ViewBody<Args, Data>;

	footer?: (ctx: ViewContext<Args, Data>) => string | undefined;

	preview?: "head" | "tail";
}

function statusForCall(context: RenderContext): CardStatus {
	return context.isPartial ? "processing" : "success";
}

function statusForResult(result: AgentToolResult<Record<string, unknown>>, context: RenderContext): CardStatus {
	if (context.isPartial) return "processing";
	const details = (result.details ?? {}) as Partial<ViewResultData>;
	if (details.status === "stop") return "stop";
	if (context.isError || details.error) return "error";
	return "success";
}

function spinnerFor(state: RenderContext["state"] | undefined): Spinner | undefined {
	const sp = (state?.spinner as Spinner | undefined) ?? new Spinner();
	if (state) state.spinner = sp;
	return sp;
}

interface AnimationHandle {
	alive: boolean;
	unsubscribe(): void;
}

function startAnimation(rc: RenderContext, st: Record<string, unknown>): void {
	if (st.animation) return;
	const handle: AnimationHandle = { alive: true, unsubscribe: () => {} };
	handle.unsubscribe = ticker.subscribe(() => {

		if (!handle.alive || st.animation !== handle) {
			if (st.animation === handle) st.animation = undefined;
			handle.alive = false;
			handle.unsubscribe();
			return;
		}
		rc.invalidate();
	}, SPINNER_TICK_MS).unsubscribe;
	st.animation = handle;
}

function stopAnimation(st: Record<string, unknown> | undefined): void {
	if (!st) return;
	const handle = st.animation as AnimationHandle | undefined;
	if (!handle) return;
	st.animation = undefined;
	handle.alive = false;
	handle.unsubscribe();
}

function bodyRows<Args, Data>(
	view: ToolView<Args, Data>,
	ctx: ViewContext<Args, Data>,
): string | StyledRow[] | undefined {
	const b = view.body;
	if (!b) return undefined;
	if ("text" in b) return b.text(ctx);
	if ("list" in b) {
		return b.list
			.of(ctx)
			.map((item) => b.list.fields.map((f) => String((item as Record<string, unknown>)[f] ?? "")).join("\n"))
			.join("\n\n");
	}
	if ("rows" in b) {
		return b.rows.of(ctx).flatMap((item) =>
			b.rows.rows.flatMap((row) => {
				const out = row.content(ctx, item);
				const styled = typeof out === "string" ? { style: row.style ?? "text", content: out } : out;

				return styled.content.split("\n").map((content) => ({ style: styled.style, content }));
			}),
		);
	}
	return undefined;
}

export function createToolView<Args, Data>(
	view: ToolView<Args, Data>,
): {
	renderCall: (args: Args, theme: Theme, context: unknown) => Component;
	renderResult: (
		result: AgentToolResult<Record<string, unknown>>,
		options: ToolRenderResultOptions,
		theme: Theme,
		context: unknown,
	) => Component;
} {
	const makeCtx = (
		args: Args,
		status: CardStatus,
		result?: { data: Data; error?: string },
		expanded?: boolean,
	): ViewContext<Args, Data> => ({
		args,
		status,
		result,
		expanded,
	});

	const renderCardFrom = (
		status: CardStatus,
		args: Args,
		result: { data: Data; error?: string } | undefined,
		expanded: boolean,
		spinner: Spinner | undefined,
		theme: Theme,
	): Component => {
		const ctx = makeCtx(args, status, result, expanded);
		const tailText = view.tail?.(ctx);
		const body = bodyRows(view, ctx);
		return dataCard(
			{
				status,
				name: view.name,
				title: view.title?.(ctx),
				tail: tailText ?? undefined,
				meta: view.meta?.(ctx),
				body,
				preview: view.preview,
				footer: view.footer?.(ctx),
				error: result?.error,
				expanded,
			},
			theme,
			spinner,
		);
	};

	return {
		renderCall(args, theme, context) {
			const rc = context as RenderContext;
			const status = statusForCall(rc);
			if (status === "processing") {

				const st = rc.state as Record<string, unknown> | undefined;
				const startedAt = (st?.startedAt as number | undefined) ?? Date.now();
				if (st) st.startedAt = startedAt;

				if (st) startAnimation(rc, st);

				const ctx = makeCtx(args, status, {
					data: { ...((st?.lastData as Partial<Data> | undefined) ?? {}), startedAt } as Data,
				});
				const tail = view.tail?.(ctx);
				return textLine(
					renderHeader(
						{
							icon: iconForStatus(status, spinnerFor(rc.state)),
							name: view.name,
							title: view.title?.(ctx),
							tail: tail ? { text: tail, color: "muted" } : undefined,
							meta: view.meta?.(ctx),
						},
						theme,
					),
				);
			}

			stopAnimation(rc.state as Record<string, unknown> | undefined);
			return textLine("");
		},
		renderResult(result: AgentToolResult<Record<string, unknown>>, options, theme, context) {
			const rc = context as RenderContext;
			const status = statusForResult(result, rc);
			const details = (result.details ?? {}) as Partial<ViewResultData>;

			const data = (details.data as Data | undefined) ?? (details as Data);

			const st = rc.state as Record<string, unknown> | undefined;
			if (st) st.lastData = data;
			if (status === "processing") {
				const ctx = makeCtx(rc.args as Args, status, { data, error: details.error }, options.expanded);
				return dataCard(
					{
						status,
						name: view.name,
						body: bodyRows(view, ctx),
						preview: view.preview,
						footer: view.footer?.(ctx),
						expanded: options.expanded,
						bare: true,
					},
					theme,
					spinnerFor(rc.state),
				);
			}

			stopAnimation(st);
			return renderCardFrom(
				status,
				rc.args as Args,
				{ data, error: details.error },
				options.expanded,
				spinnerFor(rc.state),
				theme,
			);
		},
	};
}

export interface TruncatedCardData {
	content?: string;

	outputPath?: string;

	fullContent?: string;
}

export function expandHintText(data: TruncatedCardData | undefined): string {
	if (!data || (!data.content && !data.fullContent)) return "";
	const keys = keyText("app.tools.expand");
	return keys ? `${keys} to expand` : "";
}
