/**
 * 社区插件「预构建产物」接入表。
 *
 * 这些上游插件体量大、构建链各不相同（Svelte / React / 自研 bundler），
 * 逐仓源码直连会把宿主 tsconfig 和依赖树拖成第二个 monorepo。这里沿用
 * lmath / drawio / excalidraw / templater 的既有做法：把 GitHub Release 的
 * `main.js` 原样落成 `modules/<id>/main.cjs`，由宿主 require 桥加载；上游
 * `styles.css` 已并入根 `styles.css` 的独立分段。
 *
 * 每个模块仍保留上游 manifest id：`migrateFrom` 首次继承独立版 data.json，
 * `skipWhenPluginEnabled` 在独立版仍启用时让位，`compatIds` 让外部插件和
 * 用户脚本继续能通过 `app.plugins.plugins[<上游 id>]` 找到合并版实例。
 */
import type { ModuleDescriptor } from "./settings";

type PluginCtor = ModuleDescriptor["cls"];

/**
 * 上游 release 的导出形态并不统一：有的是 `module.exports = class`，有的是
 * `exports.default = class`，esbuild 产物还会再包一层 `__toCommonJS`。逐层
 * 解到真正的构造器；解不到就抛错，由调用方把该模块整段跳过。
 */
function resolvePluginCtor(entry: unknown): PluginCtor {
	let value: unknown = entry;
	for (let depth = 0; depth < 4; depth++) {
		if (typeof value === "function") return value as PluginCtor;
		if (!value || typeof value !== "object" || !("default" in value)) break;
		value = (value as { default: unknown }).default;
	}
	throw new Error("预构建产物没有导出 Plugin 构造器");
}

function loadPrebuilt(label: string, loader: () => unknown): PluginCtor | null {
	try {
		return resolvePluginCtor(loader());
	} catch (e) {
		console.error(
			`[my-obsidian] ${label}: 预构建产物载入失败（检查 modules/${label}/main.cjs 是否存在）`,
			e,
		);
		return null;
	}
}

const QuickAdd = loadPrebuilt("quickadd", () => require("../modules/quickadd/main.cjs"));
const MetaBind = loadPrebuilt("meta-bind", () => require("../modules/meta-bind/main.cjs"));
const PdfPlus = loadPrebuilt("pdf-plus", () => require("../modules/pdf-plus/main.cjs"));
const Tasks = loadPrebuilt("tasks", () => require("../modules/tasks/main.cjs"));
const Linter = loadPrebuilt("linter", () => require("../modules/linter/main.cjs"));
const SmartConnections = loadPrebuilt("smart-connections", () =>
	require("../modules/smart-connections/main.cjs"),
);
const AdvancedTables = loadPrebuilt("advanced-tables", () =>
	require("../modules/advanced-tables/main.cjs"),
);
const HoverEditor = loadPrebuilt("hover-editor", () => require("../modules/hover-editor/main.cjs"));
const Kanban = loadPrebuilt("kanban", () => require("../modules/kanban/main.cjs"));
const AdvancedCanvas = loadPrebuilt("advanced-canvas", () =>
	require("../modules/advanced-canvas/main.cjs"),
);

export const COMMUNITY_PREBUILT_MODULES: ModuleDescriptor[] = [
	...(QuickAdd
		? [
				{
					id: "quickadd",
					name: "QuickAdd",
					summary:
						"快速添加：捕获面板、模板、宏、Multi-choice 与批量命令，把常用的新建、追加、移动动作做成命令和快捷键；可与 Templater、虚拟文档树新建流程并存。上游 Christian B. B. Houmann（MIT）。",
					desktopOnly: false,
					manifest: { version: "2.35.0" },
					migrateFrom: "quickadd",
					skipWhenPluginEnabled: "quickadd",
					compatIds: ["quickadd"],
					cls: QuickAdd,
				} satisfies ModuleDescriptor,
			]
		: []),
	...(MetaBind
		? [
				{
					id: "meta-bind",
					name: "Meta Bind",
					summary:
						"在笔记里插入输入框、按钮、开关、滑块、选择器等交互控件，直接读写 frontmatter / 页面属性；支持 JS 表达式、条件显示与调用 Obsidian 命令。上游 mProjectsCode（GPL-3.0）。",
					desktopOnly: false,
					manifest: { version: "1.5.1" },
					migrateFrom: "obsidian-meta-bind-plugin",
					skipWhenPluginEnabled: "obsidian-meta-bind-plugin",
					compatIds: ["obsidian-meta-bind-plugin"],
					restartOnEnable: true,
					cls: MetaBind,
				} satisfies ModuleDescriptor,
			]
		: []),
	...(PdfPlus
		? [
				{
					id: "pdf-plus",
					name: "PDF++",
					summary:
						"PDF 高亮、摘录、双链回链与批注管理：把选区、颜色、页码变成可回溯的 Markdown 链接，支持反向链接、引用格式和嵌入 PDF 的批注。上游 Ryota Ushio（MIT）。",
					desktopOnly: false,
					manifest: { version: "0.40.31" },
					migrateFrom: "pdf-plus",
					skipWhenPluginEnabled: "pdf-plus",
					compatIds: ["pdf-plus"],
					restartOnEnable: true,
					cls: PdfPlus,
				} satisfies ModuleDescriptor,
			]
		: []),
	...(Tasks
		? [
				{
					id: "tasks",
					name: "Tasks",
					summary:
						"任务查询与全局筛选：到期、重复、优先级、标签、依赖与自定义查询，支持任务编辑、完成日期和查询结果视图。上游 Obsidian Tasks（MIT）。",
					desktopOnly: false,
					manifest: { version: "8.7.0" },
					migrateFrom: "obsidian-tasks-plugin",
					skipWhenPluginEnabled: "obsidian-tasks-plugin",
					compatIds: ["obsidian-tasks-plugin"],
					restartOnEnable: true,
					cls: Tasks,
				} satisfies ModuleDescriptor,
			]
		: []),
	...(Linter
		? [
				{
					id: "linter",
					name: "Linter",
					summary:
						"Markdown 规范化：保存时或手动整理 YAML frontmatter、标题层级、空行、列表、脚注、日期格式与自定义正则规则。上游 platers（MIT）。",
					desktopOnly: false,
					manifest: { version: "1.35.0" },
					migrateFrom: "obsidian-linter",
					skipWhenPluginEnabled: "obsidian-linter",
					compatIds: ["obsidian-linter"],
					cls: Linter,
				} satisfies ModuleDescriptor,
			]
		: []),
	...(SmartConnections
		? [
				{
					id: "smart-connections",
					name: "Smart Connections",
					summary:
						"语义相关笔记与库内问答：本地/远程嵌入、相关笔记视图、Smart Chat 与嵌入模型配置。固定 3.0.80（GPL-3.0，可与本仓聚合分发）；4.x 的 Smart Plugins License 限制再分发，未采用。上游 Brian Petro。",
					desktopOnly: false,
					manifest: { version: "3.0.80" },
					migrateFrom: "smart-connections",
					skipWhenPluginEnabled: "smart-connections",
					compatIds: ["smart-connections"],
					restartOnEnable: true,
					cls: SmartConnections,
				} satisfies ModuleDescriptor,
			]
		: []),
	...(AdvancedTables
		? [
				{
					id: "advanced-tables",
					name: "Advanced Tables",
					summary:
						"Markdown 表格编辑增强：Tab 跳格、自动对齐、行列移动、公式、排序与 CSV 导入导出。上游 tgrosinger（GPL-3.0）。",
					desktopOnly: false,
					manifest: { version: "0.23.2" },
					migrateFrom: "table-editor-obsidian",
					skipWhenPluginEnabled: "table-editor-obsidian",
					compatIds: ["table-editor-obsidian"],
					restartOnEnable: true,
					cls: AdvancedTables,
				} satisfies ModuleDescriptor,
			]
		: []),
	...(HoverEditor
		? [
				{
					id: "hover-editor",
					name: "Hover Editor",
					summary:
						"把页面预览弹窗升级成可编辑的悬浮窗口：拖动、缩放、pin、多标签与独立历史，适合边写边查。上游 nothingislost（MIT）。",
					desktopOnly: false,
					manifest: { version: "0.11.31" },
					migrateFrom: "obsidian-hover-editor",
					skipWhenPluginEnabled: "obsidian-hover-editor",
					compatIds: ["obsidian-hover-editor"],
					restartOnEnable: true,
					cls: HoverEditor,
				} satisfies ModuleDescriptor,
			]
		: []),
	...(Kanban
		? [
				{
					id: "kanban",
					name: "Kanban",
					summary:
						"Markdown 看板：列表与卡片拖拽、归档、日期、模板和看板视图；支持独立 .kanban 文件与 Markdown 看板。上游 mgmeyers（GPL-3.0，仓库已归档到 community-archive）。",
					desktopOnly: false,
					manifest: { version: "2.0.51" },
					migrateFrom: "obsidian-kanban",
					skipWhenPluginEnabled: "obsidian-kanban",
					compatIds: ["obsidian-kanban"],
					restartOnEnable: true,
					cls: Kanban,
				} satisfies ModuleDescriptor,
			]
		: []),
	...(AdvancedCanvas
		? [
				{
					id: "advanced-canvas",
					name: "Advanced Canvas",
					summary:
						"Canvas 增强：节点样式、分组、边框、箭头、演示模式、导出、快捷键与画布交互改进。上游 Developer-Mike（GPL-3.0）。",
					desktopOnly: false,
					manifest: { version: "7.1.3" },
					migrateFrom: "advanced-canvas",
					skipWhenPluginEnabled: "advanced-canvas",
					compatIds: ["advanced-canvas"],
					restartOnEnable: true,
					cls: AdvancedCanvas,
				} satisfies ModuleDescriptor,
			]
		: []),
];
