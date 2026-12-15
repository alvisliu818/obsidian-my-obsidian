import type { App, WorkspaceLeaf } from "obsidian";

/**
 * 单例工作区视图：这类面板全库只应存在一片叶（侧栏导航、HOME、上下文面板）。
 *
 * 背景（用户 2026-12-15 反馈）：左侧栏出现两个一模一样的 Momentum 靶心图标，
 * 同时主区出现两个 HOME 标签。根因是模块用 `workspace.getLeavesOfType()` 查重，
 * 而 Obsidian 的 **deferred 叶**（启动时尚未实例化的后台标签）不会被它算进去，
 * 于是模块以为「没有」，又新建一片；下一次启动再重复一次，workspace.json 里
 * 就攒下多片同类型叶。
 *
 * 这里由宿主统一兜底：只对白名单里的单例类型生效，保留 active / 已实例化的
 * 那一片，其余 detach。不会碰 markdown 等多开标签。
 */
const SINGLETON_VIEW_TYPES: Record<string, string> = {
	"personal-assistant-nav": "Momentum 侧栏",
	"momentum-side": "Momentum 上下文面板",
	"life-home": "生活 HOME",
	"life-nav": "生活侧栏",
	"hub-chat-view": "LLM Hub",
};

export function dedupeSingletonWorkspaceLeaves(app: App): number {
	const groups = new Map<string, WorkspaceLeaf[]>();
	app.workspace.iterateAllLeaves((leaf) => {
		let type: string | undefined;
		try {
			type = leaf.getViewState?.().type;
		} catch {
			return;
		}
		if (!type || !(type in SINGLETON_VIEW_TYPES)) return;
		const list = groups.get(type) ?? [];
		list.push(leaf);
		groups.set(type, list);
	});

	let removed = 0;
	for (const [type, leaves] of groups) {
		if (leaves.length < 2) continue;
		const keep =
			leaves.find((leaf) => isActive(leaf)) ??
			leaves.find((leaf) => !isDeferred(leaf)) ??
			leaves[0];
		for (const leaf of leaves) {
			if (leaf === keep) continue;
			const header = (
				leaf as unknown as { tabHeaderEl?: HTMLElement }
			).tabHeaderEl;
			try {
				void Promise.resolve(leaf.detach()).catch((e: unknown) => {
					console.warn(
						`[my-obsidian] failed to close duplicate ${type} leaf`,
						e,
					);
				});
			} catch (e) {
				console.warn(`[my-obsidian] failed to close duplicate ${type} leaf`, e);
			}
			if (header?.isConnected) {
				window.setTimeout(() => {
					if (header.isConnected) header.remove();
				}, 0);
			}
			removed += 1;
		}
	}
	if (removed > 0) {
		console.info(
			`[my-obsidian] workspace: removed ${removed} duplicate singleton leaf(s)`,
		);
	}
	return removed;
}

function isDeferred(leaf: WorkspaceLeaf): boolean {
	return (leaf as unknown as { isDeferred?: boolean }).isDeferred === true;
}

function isActive(leaf: WorkspaceLeaf): boolean {
	return (leaf as unknown as { active?: boolean }).active === true;
}