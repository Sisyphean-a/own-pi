/** 运行中子代理的输出流与活动聚合。 */

import type { AgentActivity } from "./event-interpret.ts";

export interface LiveAgent {
	agentId: string;
	getLatestActivity(): AgentActivity | undefined;
}

export interface LiveSurfaces {

	getWidget?: () => { updateActivity(agentId: string, activity: AgentActivity | undefined): void } | undefined;

	tree: { activity(agent: LiveAgent): void };
}

export type CardActivity = Exclude<AgentActivity, { kind: "throttled" }>;

const NOT_FOR_CARD = new Set<AgentActivity["kind"]>(["text", "throttled"]);

export interface CardSink {

	delta(text: string): void;

	activity(activity: CardActivity): void;
}

export interface LiveChannels {
	onDelta(agent: LiveAgent, delta: string): void;

	onActivity(agent: LiveAgent, activity: AgentActivity | undefined): void;
}

function reachesCard(activity: AgentActivity): activity is CardActivity {
	return !NOT_FOR_CARD.has(activity.kind);
}

export function createLiveChannels(opts: { surfaces: LiveSurfaces; card?: CardSink }): LiveChannels {

	const publish = (agent: LiveAgent, activity: AgentActivity | undefined): void => {
		opts.surfaces.getWidget?.()?.updateActivity(agent.agentId, activity);
		opts.surfaces.tree.activity(agent);
	};

	return {
		onDelta(agent, delta) {
			publish(agent, agent.getLatestActivity());
			opts.card?.delta(delta);
		},
		onActivity(agent, activity) {
			publish(agent, activity);

			if (activity && reachesCard(activity)) opts.card?.activity(activity);
		},
	};
}
