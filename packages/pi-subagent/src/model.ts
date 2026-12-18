/** 模型解析：显式模型、默认模型与错误结果。 */

import type { ModelRegistry } from "@earendil-works/pi-coding-agent";

export interface ResolvedModel {

	model?: string;

	error?: string;
}

function normalize(s: string): string {
	return s.toLowerCase().replace(/[._:]+/g, "-");
}

interface ModelLite {
	provider: string;
	id: string;
}

export function resolveModel(
	registry: ModelRegistry,
	fallback: ModelLite | undefined | null,
	originalModel?: string,
): ResolvedModel {
	const fallbackStr = fallback ? `${fallback.provider}/${fallback.id}` : undefined;

	if (!originalModel) return { model: fallbackStr };

	const available = registry.getAvailable();
	if (available.length === 0) {
		return { error: `No models available in registry.` };
	}

	const sep = originalModel.indexOf("/");
	const providerHint = sep >= 0 ? originalModel.slice(0, sep) : undefined;
	const modelName = sep >= 0 ? originalModel.slice(sep + 1) : originalModel;
	if (!modelName.trim()) {

		return { error: `Model "${originalModel}" not available.` };
	}
	const normModel = normalize(modelName);

	const matches = (m: ModelLite) =>
		normalize(`${m.provider}/${m.id}`).includes(normModel) || normalize(m.id).includes(normModel);

	if (providerHint) {
		const normProvider = normalize(providerHint);
		for (const m of available) {
			if (normalize(m.provider).includes(normProvider) && matches(m)) {
				return { model: `${m.provider}/${m.id}` };
			}
		}
	}
	for (const m of available) {
		if (matches(m)) return { model: `${m.provider}/${m.id}` };
	}

	return {
		error: `Model "${originalModel}" not available.`,
	};
}
