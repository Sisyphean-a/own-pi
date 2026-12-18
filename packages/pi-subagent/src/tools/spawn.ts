/** agent_spawn 工具注册与执行。 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AgentProcess, canDelegate, childEnv, resumePathError } from "../agent-process.ts";
import { finishFailedWake, notifyWake } from "../completion.ts";
import { canceledWakeResult, queuedSpawnResult, TOOL_COPY } from "../copy.ts";
import { HAS_PARENT, MAX_DEPTH, MY_DEPTH, SUBAGENT_SESSION_DIR } from "../environment.ts";
import { createLiveChannels } from "../live-output.ts";
import { onChildMessage } from "../message-router.ts";
import { resolveModel } from "../model.ts";
import { cancelQueuedSpawn, refreshQueueNotes, settleAndPump, startSpawn } from "../queue.ts";
import { resolveSpawnId } from "../session-identity.ts";
import { loadSubagentSettings } from "../settings.ts";
import { CANCELED_BEFORE_START, runSpawnSession, type SpawnOutcome } from "../spawn-session.ts";
import { ownedByConversation, shared, type SubagentState } from "../state.ts";
import { captureUi, ensurePending, ensureWidget, treeWidget } from "../surfaces.ts";
import { spawnErrorResult, toErrorResult } from "../tool-result.ts";
import { buildSpawnParamsSchema, spawnCopy, SpawnParamsSchema, type SpawnParams } from "../schemas.ts";
import { createSubtreeDisplay } from "../tree-display.ts";
import type { SubagentDetails } from "../types.ts";
import { atId, spawnVerb, spawnView } from "../views.ts";

export function registerSpawnTool(pi: ExtensionAPI, s: SubagentState): void {
	const registry = s.registry;
	const tree = s.tree;

	if (canDelegate(MY_DEPTH, MAX_DEPTH))
		pi.registerTool({
			name: "agent_spawn",
			label: "Agent Spawn",
			description: spawnCopy.description,
			promptSnippet: spawnCopy.snippet,
			promptGuidelines: [...spawnCopy.guidelines],
			parameters: SpawnParamsSchema,

			async execute(_toolCallId, raw, signal, onUpdate, ctx) {
				captureUi(ctx);
				const params = raw as unknown as SpawnParams;

				const label = params.label?.trim();
				if (!label) {
					return {
						content: [{ type: "text", text: "`label` is required." }],
						details: { error: "`label` is required." },
						isError: true,
					};
				}
				const task = params.prompt?.trim();
				if (!task) {
					return {
						content: [{ type: "text", text: "`prompt` is required." }],
						details: { error: "`prompt` is required." },
						isError: true,
					};
				}

				const resume = params.resume?.trim();
				const resumeError =
					resume === undefined
						? undefined
						: resume === ""
							? "`resume` must be a session file path"
							: resumePathError(resume);
				if (resumeError) {
					return {
						content: [{ type: "text", text: resumeError }],
						details: { error: resumeError },
						isError: true,
					};
				}

				const settings = loadSubagentSettings({ cwd: ctx.cwd });
				if (settings.error) {
					return {
						content: [{ type: "text", text: settings.error }],
						details: { error: settings.error },
						isError: true,
					};
				}

				const resolved = resolveModel(ctx.modelRegistry, ctx.model, params.model ?? settings.model);
				if (resolved.error) {

					return {
						content: [{ type: "text", text: resolved.error }],
						details: { error: resolved.error },
						isError: true,
					};
				}

				const subtree = createSubtreeDisplay({
					hasParent: HAS_PARENT,
					live: s.liveTree,
					getWidget: treeWidget,
					forward: (event) => tree.report(event),
				});

				const agentId = resolveSpawnId(resume, registry);

				const resumed = Boolean(resume);
				const live = createLiveChannels({

					surfaces: { getWidget: () => shared().widget ?? undefined, tree },
				});

				const gen = shared().convGen;

				ensureWidget(ctx);
				ensurePending(ctx);

				const claim = s.queue.claim(registry.admitted());
				let agent: AgentProcess;
				let outcome: SpawnOutcome | undefined;
				try {
					agent = new AgentProcess(
						ownedByConversation(gen, {
							agentId,
							cwd: ctx.cwd,
							model: resolved.model,
							thinking: params.thinking ?? settings.thinking ?? pi.getThinkingLevel(),
							tools: params.tools,
							label,
							sessionDir: SUBAGENT_SESSION_DIR,
							resumeSessionPath: resume,
							timeoutMs: params.timeoutMs,

							persistent: params.persistent,

							deferClient: !claim,

							env: childEnv(agentId, MY_DEPTH),

							onMessage: onChildMessage,
							onTreeEvent: (event) => subtree.onTreeEvent(event),

							onIdle: (outcome) => {
								if (outcome === "completed") {
									if (!agent.stoppedByControl) {
										void notifyWake(agent, "completed", gen).catch(() => {});
									}
									registry.markIdle(agentId);
									return;
								}

								void finishFailedWake(agent, gen, {
									removeRow: (id) => tree.remove(id, "failed"),
									stop: (id) => registry.stopAndRemove(id),
								}).catch(() => {});
							},

							onDelta: (delta) => live.onDelta(agent, delta),
							onActivityChange: (activity) => live.onActivity(agent, activity),
						}),
					);

					const launch = (starting?: () => void): Promise<SpawnOutcome> =>
						runSpawnSession(agent, {
							task,
							signal,
							hooks: {
								onStarting: () => starting?.(),
								onStarted: (a) => startSpawn(a, gen),
							},
						});

					if (!claim) {

						if (signal?.aborted) {
							await agent.stop().catch(() => {});
							registry.releaseAgentId(agentId);
							return spawnErrorResult({ error: CANCELED_BEFORE_START }, { label: agent.label });
						}

						const onAbort = () => cancelQueuedSpawn(agent.agentId);
						signal?.addEventListener("abort", onAbort, { once: true });
						const ahead = s.queue.enqueue({
							kind: "spawn",
							agent,
							launch,
							onLeave: signal ? () => signal.removeEventListener("abort", onAbort) : undefined,
						});
						registry.register(agent, "queued", ahead);
						refreshQueueNotes();
						return {
							content: [{ type: "text", text: queuedSpawnResult(agent.agentId, ahead) }],
							details: {
								label: agent.label,
								model: agent.model,
								thinking: agent.thinking,
								agentId: agent.agentId,
								task,
								queued: true,
							} satisfies SubagentDetails,
						};
					}

					outcome = await launch(() =>
						onUpdate?.({
							content: [{ type: "text", text: `${spawnVerb(resumed, "ing")} ${agent.label}\u2026` }],
							details: {
								label: agent.label,
								model: agent.model,
								thinking: agent.thinking,
							} satisfies SubagentDetails,
						}),
					);
				} catch (err) {

					registry.releaseAgentId(agentId);
					return toErrorResult(err);
				} finally {

					if (claim) settleAndPump(s, claim);
				}

				if (!outcome) return toErrorResult(new Error("spawn produced no outcome"));

				switch (outcome.kind) {
					case "spawn-failed":

						registry.releaseAgentId(agentId);
						return spawnErrorResult(outcome, { label: agent.label });

					case "started": {
						const settled: SubagentDetails = {
							label: agent.label,
							model: agent.model,
							thinking: agent.thinking,

							startedAt: agent.startedAt,
						};
						onUpdate?.({
							content: [{ type: "text", text: `${spawnVerb(resumed, "ed")} ${agent.label}` }],
							details: settled,
						});
						return {
							content: [
								{
									type: "text",

									text: resumed
										? `Resumed as ${atId(agent.agentId)}. Its result arrives as a notification.`
										: `Started agent ${atId(agent.agentId)}. Its result arrives as a notification.`,
								},
							],
							details: settled,
						};
					}
				}
			},

			...spawnView,
		});
}
