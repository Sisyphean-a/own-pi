/** 树事件归一化与父节点锚定。 */

export type TreeAnchor = "forward" | "widget";

export function resolveTreeAnchor(opts: { hasParent: boolean }): TreeAnchor {
	return opts.hasParent ? "forward" : "widget";
}
