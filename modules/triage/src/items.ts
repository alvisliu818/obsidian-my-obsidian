/**
 * 待处理中心的纯逻辑（2026-12-04）。
 *
 * 只做两件事，好在 vitest 里直接测：
 *   - 过滤掉「忽略到某个时刻」之前的条目；
 *   - 按来源分组、固定顺序输出。
 */

export type TriageKind = "module" | "slow" | "conflict" | "lint" | "maintenance";

export interface TriageItem {
	/** 稳定 key：忽略状态按它存 */
	key: string;
	kind: TriageKind;
	title: string;
	detail: string;
	/** 来源模块 id */
	module: string;
	/** 可打开的文件（冲突副本、巡检样本） */
	path?: string;
}

export interface IgnoreMap {
	[key: string]: number;
}

export const TRIAGE_KIND_LABELS: Record<TriageKind, string> = {
	module: "启动失败",
	slow: "加载慢",
	conflict: "同步冲突",
	lint: "库问题",
	maintenance: "保养失败",
};

export const TRIAGE_KIND_ORDER: TriageKind[] = ["module", "slow", "conflict", "lint", "maintenance"];

/** 去掉已过期与仍有效的忽略项。 */
export function pruneIgnored(ignored: IgnoreMap, now = Date.now()): IgnoreMap {
	const out: IgnoreMap = {};
	for (const [key, until] of Object.entries(ignored)) {
		if (typeof until === "number" && until > now) out[key] = until;
	}
	return out;
}

/** 过滤掉在忽略期内的条目，并按「失败 → 慢 → 冲突 → 库问题」稳定排序。 */
export function activeItems(items: TriageItem[], ignored: IgnoreMap, now = Date.now()): TriageItem[] {
	const alive = pruneIgnored(ignored, now);
	return items
		.filter((i) => !(alive[i.key] > now))
		.sort((a, b) => TRIAGE_KIND_ORDER.indexOf(a.kind) - TRIAGE_KIND_ORDER.indexOf(b.kind));
}

export function groupByKind(items: TriageItem[]): Array<{ kind: TriageKind; items: TriageItem[] }> {
	return TRIAGE_KIND_ORDER.map((kind) => ({ kind, items: items.filter((i) => i.kind === kind) })).filter(
		(g) => g.items.length > 0,
	);
}
