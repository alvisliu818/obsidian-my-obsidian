/**
 * 模块组的静态定义。
 *
 * 宿主仍然按 `ModuleDescriptor[]` 逐个启动模块（启动顺序、数据片、兼容别名
 * 都不变）；这里只负责把功能相近的模块收进同一个设置行。设置页因此从 90
 * 行变成 10 组，每组一把总开关 + 一个「组内模块」二级页；组内模块仍可单独
 * 启停，旧设置项和搜索索引照常可用。
 *
 * 新增模块时：优先放进已有组；确实不属于任何组就让它落到自动生成的「其他」
 * 组，设置页不会丢行。`resolveModuleGroups` 会把未归类、未知 id、重复 id
 * 一并报出来，启动时可在控制台看到。
 */
export interface ModuleGroupDefinition {
	id: string;
	name: string;
	summary: string;
	members: string[];
}

export interface ResolvedModuleGroup<T extends { id: string }> {
	id: string;
	name: string;
	summary: string;
	members: string[];
	descriptors: T[];
}

export interface ResolvedModuleGroups<T extends { id: string }> {
	groups: ResolvedModuleGroup<T>[];
	/** 没有出现在任何组定义里的 descriptor（仍会进「其他」组）。 */
	unassigned: T[];
	/** 组定义里写了、但当前 descriptor 表不存在的 id（拼写错误/模块删除）。 */
	unknown: string[];
	/** 同一个 id 被多个组或同一组重复写入。 */
	duplicates: string[];
}

export const MODULE_GROUPS: ModuleGroupDefinition[] = [
	{
		id: "ui",
		name: "界面与交互",
		summary: "标签页、侧栏、Ribbon、菜单、图标、主题与悬浮编辑等界面增强。",
		members: [
			"breadcrumb",
			"material-icon-theme",
			"current-view",
			"open-tab-settings",
			"ribbon-organizer",
			"commander",
			"style-settings",
			"css-editor",
			"blue-topaz",
			"editing-toolbar",
			"scrolling",
			"hover-editor",
		],
	},
	{
		id: "files",
		name: "文件与附件",
		summary: "虚拟文档树、文件浏览器、挂载文件夹、附件归档、重命名/删除与回收站。",
		members: [
			"virtual-tree",
			"vault-explorer",
			"abstract-folder",
			"attachment-manager",
			"custom-attachment-location",
			"advanced-rename-and-delete-handler",
			"external-rename-handler",
			"file-props",
			"trash",
		],
	},
	{
		id: "metadata",
		name: "链接、标签与元数据",
		summary: "Markdown 链接、URI、标签页、属性、Dataview、Meta Bind 与 SQL 查询。",
		members: [
			"better-markdown-links",
			"frontmatter-markdown-links",
			"code-link",
			"advanced-uri",
			"find-unlinked-files",
			"dataview",
			"tag-pages",
			"meta-bind",
			"super-useful-sql",
		],
	},
	{
		id: "writing",
		name: "编辑与写作",
		summary: "Markdown/代码/Jupyter 编辑器、模板、Lint、数学公式与 MyST 渲染。",
		members: [
			"md-editor",
			"code-editor",
			"jupyter",
			"doc-assist",
			"linter",
			"myst-reader",
			"latex-delimiter-renderer",
			"fold-anywhere",
			"lmath",
			"templater",
			"quickadd",
		],
	},
	{
		id: "notes",
		name: "笔记、任务与生活",
		summary: "笔记速览、标题工具、任务/看板/间隔复习，以及 Life 生活面板。",
		members: [
			"note-insights",
			"heading-tools",
			"tasks",
			"task-center",
			"spaced-repetition",
			"kanban",
			"life",
			"hearth",
			"tracetime",
		],
	},
	{
		id: "office",
		name: "办公、PDF 与白板",
		summary: "Office/OnlyOffice、PDF Studio/PDF++、Drawio/Excalidraw/Canvas 与高级表格。",
		members: [
			"office-suite",
			"onlyoffice",
			"pdf-studio",
			"pdf-plus",
			"drawio-editor",
			"excalidraw",
			"advanced-canvas",
			"advanced-tables",
		],
	},
	{
		id: "media",
		name: "媒体",
		summary: "音频录制、播放器、音乐与媒体笔记。",
		members: [
			"audio-recorder",
			"media-journal",
			"music-player",
			"media-extended",
			"audio-player",
		],
	},
	{
		id: "intelligence",
		name: "搜索、AI 与文本",
		summary: "全库搜索、智能连接、LLM、图片分析、文本提取与词典。",
		members: [
			"omnisearch",
			"unified-search",
			"smart-connections",
			"llm-hub",
			"ai-image-analyzer",
			"text-extractor",
			"fleurdict",
		],
	},
	{
		id: "sync",
		name: "同步、版本与维护",
		summary: "OneDrive/局域网/LiveSync 同步、Git、快照、日志、巡检与清理。",
		members: [
			"sync-engine",
			"easy-sync",
			"lan-vault-sync",
			"sync-embeds",
			"obsidian-livesync",
			"obsidian-git",
			"save-control",
			"time-machine",
			"vault-log",
			"triage",
			"diagnostics",
			"vault-lint",
			"maintenance",
		],
	},
	{
		id: "system",
		name: "开发、自动化与系统",
		summary: "终端、Shell 命令、浏览器、插件市场、Tine 大纲与系统兼容。",
		members: [
			"terminal",
			"shellcommands",
			"browser",
			"plugin-community",
			"obsidian-messages",
			"chs-patch",
			"tine-outline-editor",
		],
	},
];

/**
 * 把静态组定义套到当前 descriptor 表上。未知/重复 id 不静默吞掉：
 * 返回给设置页打日志；未归类的 descriptor 收进自动生成的「其他」组，
 * 保证升级后新增模块不会从设置页消失。
 */
export function resolveModuleGroups<T extends { id: string }>(
	descriptors: T[],
	definitions: ModuleGroupDefinition[] = MODULE_GROUPS,
): ResolvedModuleGroups<T> {
	const byId = new Map<string, T>();
	for (const descriptor of descriptors) byId.set(descriptor.id, descriptor);

	const assigned = new Set<string>();
	const groups: ResolvedModuleGroup<T>[] = [];
	const unknown: string[] = [];
	const duplicates: string[] = [];

	for (const definition of definitions) {
		const members: string[] = [];
		const groupDescriptors: T[] = [];
		for (const id of definition.members) {
			if (assigned.has(id)) {
				duplicates.push(id);
				continue;
			}
			const descriptor = byId.get(id);
			if (!descriptor) {
				unknown.push(id);
				continue;
			}
			assigned.add(id);
			members.push(id);
			groupDescriptors.push(descriptor);
		}
		if (groupDescriptors.length) {
			groups.push({
				id: definition.id,
				name: definition.name,
				summary: definition.summary,
				members,
				descriptors: groupDescriptors,
			});
		}
	}

	const unassigned = descriptors.filter((descriptor) => !assigned.has(descriptor.id));
	if (unassigned.length) {
		groups.push({
			id: "other",
			name: "其他",
			summary: "尚未归入功能组的模块。",
			members: unassigned.map((descriptor) => descriptor.id),
			descriptors: unassigned,
		});
	}

	return { groups, unassigned, unknown, duplicates };
}
