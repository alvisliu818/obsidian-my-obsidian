/**
 * Better Manager 的纯数据层（2026-12-13 自建）。
 *
 * 这一层不碰 Obsidian API：插件记录、分组、标签的清洗与筛选都放在这里，
 * 面板只负责渲染，单测可以直接跑这些函数。
 */

export interface BetterManagerRecord {
	/** 插件 id（与社区插件目录一致）。 */
	id: string;
	/** 用户自定义显示名；空 = 用 manifest.name。 */
	alias: string;
	/** 分组 id；空 = 未分组。 */
	group: string;
	/** 标签 id 列表。 */
	tags: string[];
	/** 备注（纯文本）。 */
	note: string;
}

export interface BetterManagerGroup {
	id: string;
	name: string;
	color: string;
}

export interface BetterManagerTag {
	id: string;
	name: string;
	color: string;
}

export interface BetterManagerSettings {
	version: 1;
	records: Record<string, BetterManagerRecord>;
	groups: BetterManagerGroup[];
	tags: BetterManagerTag[];
	/** 批量启停前确认。 */
	confirmBatch: boolean;
	/** 列表里显示插件描述。 */
	showDescriptions: boolean;
}

export interface BetterManagerPluginView {
	id: string;
	name: string;
	alias: string;
	description: string;
	author: string;
	version: string;
	isDesktopOnly: boolean;
	enabled: boolean;
	running: boolean;
	group: string;
	tags: string[];
	note: string;
}

export interface BetterManagerFilter {
	query: string;
	status: "all" | "enabled" | "disabled";
	group: string | null;
	tag: string | null;
}

export const DEFAULT_BETTER_MANAGER_SETTINGS: BetterManagerSettings = {
	version: 1,
	records: {},
	groups: [],
	tags: [],
	confirmBatch: true,
	showDescriptions: true,
};

const PALETTE = [
	"#6c8ebf",
	"#82b366",
	"#b85450",
	"#d6b656",
	"#9673a6",
	"#d79b00",
	"#5b8ff9",
	"#5ad8a6",
];

export function colorForIndex(index: number): string {
	return PALETTE[Math.abs(index) % PALETTE.length];
}

function text(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function stringList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of value) {
		const item = text(raw);
		if (!item || seen.has(item)) continue;
		seen.add(item);
		out.push(item);
	}
	return out;
}

function recordOf(raw: unknown, id: string): BetterManagerRecord {
	const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	return {
		id,
		alias: text(obj.alias),
		group: text(obj.group),
		tags: stringList(obj.tags),
		note: typeof obj.note === "string" ? obj.note : "",
	};
}

function groupOf(raw: unknown, index: number): BetterManagerGroup | null {
	const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const id = text(obj.id);
	const name = text(obj.name) || id;
	if (!id) return null;
	return { id, name, color: text(obj.color) || colorForIndex(index) };
}

/** 任意来源（旧数据/手改 JSON）→ 合法设置；缺字段补默认值。 */
export function sanitizeSettings(raw: unknown): BetterManagerSettings {
	const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const groups: BetterManagerGroup[] = [];
	const groupIds = new Set<string>();
	for (const [index, item] of (Array.isArray(obj.groups) ? obj.groups : []).entries()) {
		const group = groupOf(item, index);
		if (!group || groupIds.has(group.id)) continue;
		groupIds.add(group.id);
		groups.push(group);
	}
	const tags: BetterManagerTag[] = [];
	const tagIds = new Set<string>();
	for (const [index, item] of (Array.isArray(obj.tags) ? obj.tags : []).entries()) {
		const tag = groupOf(item, index);
		if (!tag || tagIds.has(tag.id)) continue;
		tagIds.add(tag.id);
		tags.push(tag);
	}
	const records: Record<string, BetterManagerRecord> = {};
	const rawRecords =
		obj.records && typeof obj.records === "object" && !Array.isArray(obj.records)
			? (obj.records as Record<string, unknown>)
			: {};
	for (const [id, value] of Object.entries(rawRecords)) {
		const key = text(id);
		if (!key) continue;
		const record = recordOf(value, key);
		record.group = groupIds.has(record.group) ? record.group : "";
		record.tags = record.tags.filter((tag) => tagIds.has(tag));
		if (!record.alias && !record.group && record.tags.length === 0 && !record.note) continue;
		records[key] = record;
	}
	return {
		version: 1,
		records,
		groups,
		tags,
		confirmBatch: obj.confirmBatch !== false,
		showDescriptions: obj.showDescriptions !== false,
	};
}

export function displayName(plugin: BetterManagerPluginView): string {
	return plugin.alias || plugin.name || plugin.id;
}

export function filterPlugins(
	plugins: BetterManagerPluginView[],
	filter: BetterManagerFilter,
): BetterManagerPluginView[] {
	const query = filter.query.trim().toLowerCase();
	return plugins.filter((plugin) => {
		if (filter.status === "enabled" && !plugin.enabled) return false;
		if (filter.status === "disabled" && plugin.enabled) return false;
		if (filter.group !== null && plugin.group !== filter.group) return false;
		if (filter.tag !== null && !plugin.tags.includes(filter.tag)) return false;
		if (!query) return true;
		const haystack = [
			plugin.id,
			plugin.name,
			plugin.alias,
			plugin.author,
			plugin.description,
			plugin.note,
		]
			.join("\n")
			.toLowerCase();
		return haystack.includes(query);
	});
}

export function countByGroup(plugins: BetterManagerPluginView[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const plugin of plugins) {
		const key = plugin.group || "";
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return counts;
}

export function countByTag(plugins: BetterManagerPluginView[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const plugin of plugins) {
		for (const tag of plugin.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
	}
	return counts;
}

/** 新建分组/标签时把用户输入变成稳定 id（保留中文，只压掉空白与符号）。 */
export function slugify(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/\s+/g, "-")
		.replace(/[^\w\u4e00-\u9fff.-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
}

export function uniqueName(base: string, taken: Set<string>): string {
	const name = base || "未命名";
	if (!taken.has(name)) return name;
	let index = 2;
	while (taken.has(`${name} ${index}`)) index++;
	return `${name} ${index}`;
}
