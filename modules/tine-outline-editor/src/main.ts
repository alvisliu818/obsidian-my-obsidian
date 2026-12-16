/**
 * Tine outline editor module for the merged Obsidian plugin.
 *
 * The upstream Tine Solid app runs in its own iframe view. This file owns the
 * Obsidian-side integration: the view registration, the manual entry points
 * (command, ribbon, file menu) and — when the user asks for it — the routing
 * that sends ordinary Markdown opens to Tine instead of the note's usual
 * editor. Routing is opt-in per folder (settings) or per note (`editor: tine`
 * page property); nothing here claims `.md` globally.
 */
import {
	FileView,
	Menu,
	Notice,
	Platform,
	Plugin,
	TFile,
	Workspace,
	WorkspaceLeaf,
	parseYaml,
	type OpenViewState,
	type PaneType,
	type ViewState,
} from "obsidian";
import { vaultLinkFromFileUrl, vaultPathFromFileUrl } from "./filePath";
import { TineOutlineView, VIEW_TYPE_TINE_OUTLINE } from "./view";
import { TineKernel, resolveTineIndexDb } from "./kernel";
import { emitKernelEvent, kernelCall, setKernelProvider } from "./kernelRegistry";
import { TineEditorHost } from "./editorHost";
import { stopStaticServer } from "./server";
import { GitAutoCommitter, normalizeGitFolders, type GitCommitResult, type GitRepoStatus } from "./gitAutoCommit";
import { TineOutlineSettingTab, DEFAULT_JOURNAL_TITLE_FORMAT } from "./settings";
import {
	normalizeShortcutOverrides,
	type TineShortcutBinding,
	type TineShortcutCatalogRow,
} from "./shortcutCatalog";
import { TreeLinkService } from "./treeLinks";
import {
	editorChoiceFromPageText,
	editorChoiceFromProps,
	inFolders,
	normalizeFolders,
	type EditorChoice,
} from "./routing";
import { normalizePagePropertyFormat, splitFrontmatter, type PagePropertyFormat } from "./properties";
import { YamlFrontmatterModal } from "./yamlFrontmatterModal";
import { TineBlockLinkView, VIEW_TYPE_TINE_BLOCK_LINK } from "./blockLinkView";
import { BlockLinkFilesModal } from "./blockLinkPanel";
import { TineKernelLogView, VIEW_TYPE_TINE_KERNEL_LOG } from "./kernelLogView";
import { BlockPickerModal } from "./blockPickerModal";
import { installBlockLinkPropertyDots } from "./propertyDots";
import { collectPageBlocks, blockPreview } from "./pageBlocks";
import {
	BLOCK_LINK_EXT,
	absoluteLinkPath,
	blockLinkPathForBlock,
	blockLinkPathStates,
	buildBlockLinkContent,
	collectBlockLinkRows,
	ensureBlockLinkPageEditors,
	linkBaseName,
	linkParentPath,
	markBlockLinkPageEditor,
	migrateBlockLinkPaths,
	missingBlockLinksFor,
	parseBlockLinkContent,
	recordBlockLinkAt,
	resolveBlockLinkPage,
	revealVaultPath,
	siblingBlockLinkPath,
} from "./blockLinkFiles";

const MARKDOWN = /\.(md|markdown)$/i;

/** Tine 编辑器侧的设备偏好，镜像 Tine 设置页「编辑器」里的设备级开关。
 *  iframe 里的偏好存储活不过重启（浏览器 mock），所以插件数据是持久的那一侧。 */
export interface TineEditorPrefs {
	/** 拼写检查（红色波浪线）。 */
	spellcheck: boolean;
	/** 拼写检查语言，逗号分隔（空 = 跟随系统）。 */
	spellcheckLanguages: string;
	/** 粘贴视频链接时自动转成嵌入块。 */
	autoEmbedVideoLinks: boolean;
	/** 引用悬浮预览的停留秒数。 */
	hoverPreviewDelaySeconds: number;
	/** 接受 [[链接]] 补全后自动补一个空格（关掉即 Logseq 行为）。 */
	spaceAfterRefCompletion: boolean;
	/** 复制时去掉 collapsed:: 这类折叠状态。 */
	copyStripCollapsed: boolean;
	/** 普通点击块引用时缩放进去（Logseq 行为），否则原地滚动。 */
	refClickZoom: boolean;
	/** 宽屏模式：正文铺满窗格；关闭即窄屏阅读宽度。 */
	wideMode: boolean;
	/** Tine 编辑区右下角的帮助悬浮图标；默认关闭。 */
	showHelpButton: boolean;
	/** 页面属性写进 .md 的语法：`obsidian` = YAML frontmatter（默认），
	 *  `tine` = 文件顶部的 `key:: value` 属性块（Logseq/Tine 格式）。 */
	pagePropertiesFormat: PagePropertyFormat;
	/** Tine 里的页面属性只读（默认开）。Obsidian 原生属性面板不受影响。 */
	pagePropertiesReadOnly: boolean;
	/** Tine 命令的键位覆盖，id → Tine 的绑定语法（字符串或备选数组）。 */
	shortcuts: Record<string, TineShortcutBinding>;
}

export const DEFAULT_TINE_EDITOR: TineEditorPrefs = {
	spellcheck: true,
	spellcheckLanguages: "",
	autoEmbedVideoLinks: true,
	hoverPreviewDelaySeconds: 1,
	spaceAfterRefCompletion: true,
	copyStripCollapsed: true,
	refClickZoom: false,
	wideMode: false,
	showHelpButton: false,
	pagePropertiesFormat: "obsidian",
	pagePropertiesReadOnly: true,
	shortcuts: {},
};

/** 核心里 `GraphMeta` 的两个图形开关：值存在 config.edn，不在插件 data.json。 */
export type TineCoreFlag = "logical_outdenting" | "enable_tooltip";

export interface TineCoreMeta {
	logical_outdenting?: boolean;
	enable_tooltip?: boolean;
	root?: string;
	journal_page_title_format?: string;
	journal_file_name_format?: string;
	[key: string]: unknown;
}

export interface TinePluginData {
	/** Vault-relative folders whose Markdown opens in Tine by default. */
	folders: string[];
	/** Let `[[...]]` links reach files of the enabled external mounts. */
	linkMounts: boolean;
	/** Show YAML frontmatter as page properties and write edits back to it. */
	syncProperties: boolean;
	/** Keep one editor frame alive in the background (preload + reuse). */
	preloadEditor: boolean;
	/** 启动 Obsidian 时用一个新标签页打开 Tine（上次的笔记/今天的日记）。 */
	startWithObsidian?: boolean;
	/** 上次布局里是否有 Tine 标签页；用户手动关掉后不再强制打开。 */
	tineOpenInLastLayout?: boolean;
	/** 最后一次真正在 Tine 里显示的笔记，供下次启动恢复。 */
	lastTinePath?: string;
	/** Route 2: the graph lives in the resident Rust kernel; no whole-vault
	 *  snapshot is pushed into the frame. Default off until verified. */
	kernelGraph?: boolean;
	/** 随 Obsidian 启动就把常驻内核拉起来（首次打开 Tine 不再等启动/建图）。 */
	kernelAutostart?: boolean;
	/** Tine 编辑器偏好（拼写检查、预览延迟、复制/补全行为等）。 */
	tineEditor?: Partial<TineEditorPrefs>;
	/** Tine 里点击页链接的打开方式：新标签页（默认）或当前标签页跳转。 */
	linkOpenMode?: "newTab" | "currentTab";
	/** 模块设置里选的日记日期格式；对应内核 :journal/page-title-format。 */
	journalTitleFormat?: string;
	/** 首次升级时是否已经给内核补过默认日期格式（避免每次启动覆盖用户设置）。 */
	journalFormatApplied?: boolean;
	/** 是否把 Tine 所在的库仓库按 Tine 的 Git 策略自动提交。默认关闭。 */
	gitAutoCommit?: boolean;
	/** 自动提交的最大等待间隔（分钟）；编辑停止一分钟后的提交不受它限制。 */
	gitCommitIntervalMinutes?: number;
	/** 只自动提交这些库内文件夹（相对库根）；空数组表示整个库。 */
	gitCommitFolders?: string[];
	/** 页面属性 `editor: tine` / `editor:: tine` 的文件，即使不在文件夹范围也自动提交。 */
	gitCommitPageProps?: boolean;
	/** 旧版总开关；只在读取老数据时用来迁移到下面两个独立开关，不再写回。 */
	globalHotkeys?: boolean;
	/** 「生成文档链接文件」的系统级热键是否启用。 */
	globalHotkeyLinkEnabled?: boolean;
	/** 「链接到笔记里的块」的系统级热键是否启用。 */
	globalHotkeyLinkBlockEnabled?: boolean;
	/** 「生成文档链接文件」的系统级组合键，写法如 Ctrl+Alt+L。 */
	globalHotkeyLink?: string;
	/** 「链接到笔记里的块」的系统级组合键，写法如 Ctrl+Alt+K。 */
	globalHotkeyLinkBlock?: string;
}

/** 内核回报的全局热键注册结果，设置页拿它显示「是否真的生效」。 */
export interface TineHotkeyStatus {
	ok?: boolean;
	enabled: boolean;
	linkEnabled?: boolean;
	linkBlockEnabled?: boolean;
	trayReady?: boolean;
	error?: string;
	link?: { accel: string; registered: boolean; error?: string | null };
	linkBlock?: { accel: string; registered: boolean; error?: string | null };
}

/** 两个系统级热键的默认值（和内核里的默认一致）。 */
export const DEFAULT_GLOBAL_HOTKEY_LINK = "Ctrl+Alt+L";
export const DEFAULT_GLOBAL_HOTKEY_LINK_BLOCK = "Ctrl+Alt+K";

/** 组合键统一成 `Ctrl+Alt+L` 这种：去空格、常见别名归一；认不出就回默认值。 */
export function normalizeGlobalHotkey(input: unknown, fallback: string): string {
	if (typeof input !== "string") return fallback;
	const parts = input
		.split("+")
		.map((part) => part.trim())
		.filter(Boolean);
	if (parts.length < 2) return fallback;
	const mods: string[] = [];
	for (const part of parts.slice(0, -1)) {
		switch (part.toLowerCase()) {
			case "ctrl":
			case "control":
			case "ctl":
				if (!mods.includes("Ctrl")) mods.push("Ctrl");
				break;
			case "alt":
				if (!mods.includes("Alt")) mods.push("Alt");
				break;
			case "shift":
				if (!mods.includes("Shift")) mods.push("Shift");
				break;
			case "win":
			case "meta":
			case "cmd":
			case "super":
				if (!mods.includes("Win")) mods.push("Win");
				break;
			default:
				return fallback;
		}
	}
	if (mods.length === 0) return fallback;
	const key = parts[parts.length - 1];
	const keyLabel = key.length === 1
		? key.toUpperCase()
		: key.charAt(0).toUpperCase() + key.slice(1).toLowerCase();
	return [...["Ctrl", "Alt", "Shift", "Win"].filter((mod) => mods.includes(mod)), keyLabel].join("+");
}

export default class TineOutlinePlugin extends Plugin {
	settings: TinePluginData = {
		folders: [],
		linkMounts: true,
		syncProperties: true,
		preloadEditor: false,
		startWithObsidian: true,
		tineOpenInLastLayout: false,
		lastTinePath: "",
		kernelGraph: false,
		kernelAutostart: false,
		tineEditor: { ...DEFAULT_TINE_EDITOR },
		journalTitleFormat: DEFAULT_JOURNAL_TITLE_FORMAT,
		journalFormatApplied: false,
		gitAutoCommit: false,
		gitCommitIntervalMinutes: 10,
		gitCommitFolders: [],
		gitCommitPageProps: true,
		globalHotkeyLinkEnabled: true,
		globalHotkeyLinkBlockEnabled: true,
		globalHotkeyLink: DEFAULT_GLOBAL_HOTKEY_LINK,
		globalHotkeyLinkBlock: DEFAULT_GLOBAL_HOTKEY_LINK_BLOCK,
	};

	/** 内核最近一次回报的热键注册结果；设置页用它显示「是否真的生效」。 */
	hotkeyStatus: TineHotkeyStatus | null = null;

	/** `[[...]]` targets outside Tine's own graph (attachments, mounts). */
	readonly treeLinks = new TreeLinkService(this);
	/** The one Tine editor every tab shares. */
	readonly editor = new TineEditorHost(this);
	/** Tine 的 Git 自动提交（关闭时不注册定时器、不跑 git）。 */
	readonly gitAuto = new GitAutoCommitter(this);

	private readonly views = new Set<TineOutlineView>();
	/** 由 Tine 打开的原生「笔记属性」侧栏叶子；随当前 Tine 页面切换。 */
	private propertiesLeaf: WorkspaceLeaf | null = null;
	/** 常驻 Rust 内核：图活在它进程里，跨换页/重开复用。 */
	private kernelHost: TineKernel | null = null;
	private kernelOpening: Promise<TineKernel> | null = null;
	/** 内核最近一次给出的 GraphMeta（设置页显示、写盘后刷新）。 */
	private coreMeta: TineCoreMeta | null = null;
	/** One-shot "let this open go through untouched" leaves (open-as-Markdown). */
	private readonly skipNext = new WeakSet<WorkspaceLeaf>();
	/** Page-property lookups keyed by path, valid for the mtime they were read at. */
	private readonly pageChoice = new Map<string, { mtime: number; choice: EditorChoice }>();
	/** 同一路径的打开请求串行化：并发点击只允许生成一个 Tine 标签页。 */
	private readonly opening = new Map<string, Promise<void>>();
	/** 用户刚手动关掉的 Tine 页；短期内不允许布局/路由把它补回来。 */
	private readonly tineClosedAt = new Map<string, number>();
	/** 关闭代数：异步打开完成时若代数变了，说明用户已经关掉，不能再落标签页。 */
	private readonly tineCloseEpoch = new Map<string, number>();
	/** 关闭后的路由冷却时间：足够覆盖 Obsidian 本轮 layout/active 回调。 */
	private static readonly TINE_CLOSE_COOLDOWN_MS = 400;
	/** 属性面板保存 `editor` 后会连续写盘；合并成一次编辑器切换。 */
	private readonly editorSwitchTimers = new Map<string, number>();
	/** 正在把同一个 leaf 从 Tine 换成 Markdown：标签头要保留给新视图。 */
	private readonly switchingEditor = new Set<WorkspaceLeaf>();
	/** 运行期间的 Tine 标签页去重防抖；布局变化和关闭事件都会触发。 */
	private dedupeTimer: number | null = null;
	private deduping = false;
	private originalSetViewState: WorkspaceLeaf["setViewState"] | null = null;
	private originalOpenLinkText: Workspace["openLinkText"] | null = null;
	private routing = false;
	/** Last catalogue the live Tine iframe described; settings shows it without a rebuild. */
	private shortcutCatalogRows: TineShortcutCatalogRow[] = [];
	/** 已经提醒过失效块链接的笔记：路径 → 上次提醒的失效清单（同一批只提醒一次）。 */
	private readonly warnedBlockLinks = new Map<string, string>();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.gitAuto.configure(
			this.settings.gitAutoCommit === true,
			this.settings.gitCommitIntervalMinutes ?? 10,
			this.settings.gitCommitFolders ?? [],
			this.settings.gitCommitPageProps !== false,
		);
		// bridge 的 RPC 处理器通过注册表拿常驻内核，全插件一个进程。
		setKernelProvider(() => this.ensureKernel());

		this.registerView(VIEW_TYPE_TINE_OUTLINE, (leaf) => {
			const view = new TineOutlineView(leaf, this);
			this.views.add(view);
			return view;
		});

		// `.tinelink` 块链接文件：打开即跳到目标页，并把文件位置登记进属性。
		this.registerView(VIEW_TYPE_TINE_BLOCK_LINK, (leaf) => new TineBlockLinkView(leaf, this));
		this.registerExtensions([BLOCK_LINK_EXT], VIEW_TYPE_TINE_BLOCK_LINK);
		// 原生属性面板里的同一属性也补上两个圆点（Tine 页面由前端组件渲染）。
		this.register(installBlockLinkPropertyDots(this));
		// `.tinelink` 的注册表关联由宿主启动时写（模块可能还没启动）。
		// 内核日志流：一条时间线看 page-mail 事件与 kernel-selftest.log。
		this.registerView(VIEW_TYPE_TINE_KERNEL_LOG, (leaf) => new TineKernelLogView(leaf, this));

		this.addSettingTab(new TineOutlineSettingTab(this.app, this));

		this.addRibbonIcon("list-tree", "用 Tine 大纲编辑器打开当前文件", () => {
			void this.openActive();
		});

		this.addCommand({
			id: "open-current-in-tine-outline",
			name: "用 Tine 大纲编辑器打开当前文件",
			checkCallback: (checking) => {
				const file = this.activeMarkdownFile();
				if (!file) return false;
				if (!checking) void this.openFile(file);
				return true;
			},
		});

		this.addCommand({
			id: "open-in-tine-outline",
			name: "在新标签页用 Tine 大纲编辑器打开…",
			checkCallback: (checking) => {
				const file = this.activeMarkdownFile();
				if (!file) return false;
				if (!checking) void this.openFile(file, true);
				return true;
			},
		});

		this.addCommand({
			id: "open-properties-sidebar",
			name: "在侧栏打开当前笔记属性",
			checkCallback: (checking) => {
				const path = this.activeMarkdownPath();
				if (!path) return false;
				if (!checking) void this.openPropertiesPanel(path);
				return true;
			},
		});

		this.addCommand({
			id: "edit-yaml-frontmatter",
			name: "Tine：编辑当前页 YAML frontmatter（完整 YAML）",
			checkCallback: (checking) => {
				const file = this.activeMarkdownFile();
				if (!file) return false;
				if (!checking) {
					if (this.editorPrefs().pagePropertiesReadOnly) {
						new Notice("页面属性只读已开启：请在 Obsidian 原生的「笔记属性」面板里编辑。");
					} else {
						new YamlFrontmatterModal(this.app, file).open();
					}
				}
				return true;
			},
		});

		this.addCommand({
			id: "open-tine-journals",
			name: "Tine：打开 Journals（日志流）",
			callback: () => void this.openJournals(),
		});

		this.addCommand({
			id: "open-current-as-markdown",
			name: "用 Obsidian 编辑器打开当前文件（退出 Tine）",
			checkCallback: (checking) => {
				const path = this.activeMarkdownPath();
				if (!path) return false;
				if (!checking) void this.reopenAsMarkdown(path);
				return true;
			},
		});

		this.addCommand({
			id: "kernel-selftest",
			name: "Tine 内核（Rust）自检",
			callback: () => void this.kernelSelfTest(),
		});

		this.addCommand({
			id: "save-current-note",
			name: "Tine：保存当前笔记（Ctrl+S）",
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(TineOutlineView);
				if (!view) return false;
				if (!checking) void view.save();
				return true;
			},
		});

		this.addCommand({
			id: "kernel-page-probe",
			name: "Tine 内核（Rust）读当前页",
			callback: () => void this.kernelPageProbe(),
		});

		this.addCommand({
			id: "kernel-graph-probe",
			name: "Tine 内核（Rust）图自证",
			callback: () => void this.kernelGraphProbe(),
		});

		this.addCommand({
			id: "git-commit-now",
			name: "Tine Git：立即提交当前库",
			callback: () => void this.commitGitNow(),
		});

		this.addCommand({
			id: "toggle-kernel-graph",
			name: "Tine 切换内核图模式（重启 Tine 生效）",
			callback: () => void this.toggleKernelGraph(),
		});

		this.addCommand({
			id: "create-block-link-file",
			name: "Tine：为当前页生成块链接文件（.tinelink）",
			hotkeys: [{ modifiers: ["Mod", "Shift"], key: "l" }],
			checkCallback: (checking) => {
				const file = this.activeMarkdownFile();
				if (!file) return false;
				if (!checking) {
					void this.openKernelLinkWindow("doc").then((opened) => {
						if (!opened) void this.createBlockLinkFile(file);
					});
				}
				return true;
			},
		});

		this.addCommand({
			id: "create-block-link-for-block",
			name: "Tine：链接到当前页里的某个块…",
			hotkeys: [{ modifiers: ["Mod", "Shift"], key: "k" }],
			checkCallback: (checking) => {
				const file = this.activeMarkdownFile();
				if (!file) return false;
				if (!checking) {
					void this.openKernelLinkWindow("block").then((opened) => {
						if (!opened) void this.pickBlockForLink(file);
					});
				}
				return true;
			},
		});

		this.addCommand({
			id: "open-kernel-log-view",
			name: "Tine：打开内核日志流",
			hotkeys: [{ modifiers: ["Mod", "Shift"], key: "j" }],
			callback: () => void this.openKernelLogView(),
		});

		this.addCommand({
			id: "open-block-link-files-panel",
			name: "Tine：块链接文件位置管理面板",
			callback: () => this.openBlockLinkPanel(),
		});

		this.addCommand({
			id: "check-block-link-files",
			name: "Tine：检查块链接文件是否还在",
			callback: () => void this.checkBlockLinks(true),
		});

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu: Menu, file) => {
				if (!(file instanceof TFile) || !MARKDOWN.test(file.path)) return;
				menu.addItem((item) =>
					item
						.setTitle("用 Tine 大纲编辑器打开")
						.setIcon("list-tree")
						.setSection("open")
						.onClick(() => void this.openFile(file)),
				);
				menu.addItem((item) =>
					item
						.setTitle("编辑 YAML frontmatter")
						.setIcon("file-code")
						.setSection("open")
						.onClick(() => new YamlFrontmatterModal(this.app, file).open()),
				);
				menu.addItem((item) =>
					item
						.setTitle("生成块链接文件（.tinelink）")
						.setIcon("link")
						.setSection("action")
						.onClick(() => void this.createBlockLinkFile(file)),
				);
				menu.addItem((item) =>
					item
						.setTitle("链接到笔记里的块…")
						.setIcon("list-tree")
						.setSection("action")
						.onClick(() => void this.pickBlockForLink(file)),
				);
			}),
		);

		// 内核托盘菜单/全局热键（Ctrl+Alt+L / Ctrl+Alt+K）走这里：
		// obsidian://tine-block-link?op=create|pick-block[&page=<库内相对路径>]
		// 协议处理器由宿主在启动时注册（模块可能还在后台启动队列里），见
		// src/main.ts 的 forwardTineBlockLink；这里不再重复注册。

		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (!(file instanceof TFile)) return;
				this.pageChoice.delete(oldPath);
				if (this.settings.lastTinePath === oldPath) this.rememberLastTinePath(file.path);
				this.refreshTreeLinks();
				this.gitAuto.noteChange(file.path, this.isPagePropTineFile(file));
				for (const view of this.views) view.handleRename(oldPath, file.path);
			}),
		);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				this.pageChoice.delete(file.path);
				this.gitAuto.noteChange(
					file.path,
					file instanceof TFile ? this.isPagePropTineFile(file) : false,
				);
				// 原生属性面板/外部编辑器写盘后，让同路径的 Tine 页稍后核一次
				// 磁盘版本。Tine 自己的写盘会被 isOwnWrite 过滤掉，不会回声重载。
				if (file instanceof TFile) {
					for (const view of this.views) {
						if (view.path === file.path) view.scheduleReloadIfChanged();
					}
					this.scheduleEditorRouteSync(file);
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				this.pageChoice.delete(file.path);
				if (this.settings.lastTinePath === file.path) this.forgetLastTinePath(file.path);
				this.refreshTreeLinks();
				this.gitAuto.noteChange(
					file.path,
					file instanceof TFile ? this.isPagePropTineFile(file) : false,
				);
			}),
		);
		this.registerEvent(
			this.app.vault.on("create", (file) => {
				this.refreshTreeLinks();
				this.gitAuto.noteChange(
					file.path,
					file instanceof TFile ? this.isPagePropTineFile(file) : false,
				);
			}),
		);

		this.patchSetViewState();
		this.patchOpenLinkText();
		// Moving between two Tine tabs moves the shared editor with the user.
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				const view = leaf?.view;
				if (view instanceof TineOutlineView) {
					this.editor.focus(view);
					// 属性侧栏等宿主侧写入文件后，回到 Tine 时先核一次磁盘版本：
					// 变了就软重载，避免下一次属性保存拿旧 frontmatter 覆盖。
					void view.reloadIfChanged();
				}
			}),
		);
		// Tabs restored from the previous session are already `markdown`; give
		// them the same routing a fresh open would get. Then, when requested,
		// open Tine in its own tab — never by replacing the restored active note.
		this.app.workspace.onLayoutReady(() => {
			void this.startAfterLayout();
			// 老版本的 `tine-link-paths` 记的是库内相对路径；统一迁成绝对路径，
			// 让页面属性里的圆点动作和资源管理器/虚拟树使用同一个地址。
			window.setTimeout(() => {
				// 链接语义落在目标笔记：旧 `.tinelink` 指向的页面补 `editor: tine`。
				// 独立的磁盘迁移，不能被页面属性同步（可能等待 Tine 就绪）挡住。
				void ensureBlockLinkPageEditors(this.app)
					.then(async (pages) => {
						// Tine 里已经打开的页还拿着旧头部：让它们接管写入后的属性。
						for (const page of pages) await this.adoptBlockLinkProps(page);
						if (pages.length) this.kernelLog(`ensured block link page editor=${pages.length}`);
					})
					.catch((error) => this.kernelLog(`ensure block link page editor failed ${String(error)}`));
				void migrateBlockLinkPaths(this.app)
					.then(async (pages) => {
						// Tine 里已经打开的页还拿着旧头部：让它们接管迁移后的磁盘头，
						// 否则下一次落盘会把相对路径写回来。
						for (const page of pages) await this.adoptBlockLinkProps(page);
						if (pages.length) this.kernelLog(`migrated block link paths=${pages.length}`);
					})
					.catch((error) => this.kernelLog(`migrate block link paths failed ${String(error)}`));
			}, 1_500);
			// 启动时核一遍块链接文件：被删/被搬走的那些要主动说一声。
			window.setTimeout(() => void this.checkBlockLinks(false), 6_000);
			// 记录用户对 Tine 标签页的去留：手动关掉后，下次启动不再补开。
			this.registerEvent(
				this.app.workspace.on("layout-change", () => {
					this.captureTineLayoutPresence();
					// 运行期间也可能经 setViewState / 文件树 / 链接并发开出同路径的
					// Tine 标签页；全局只保留一个，否则关掉前面那个、后面那个还在。
					this.scheduleTineDedupe();
				}),
			);
		});
	}

	/** 命令面板入口：切换内核图模式，销毁常驻实例让下次打开走新路径。 */
	async toggleKernelGraph(): Promise<void> {
		this.settings.kernelGraph = this.settings.kernelGraph !== true;
		await this.saveSettings();
		this.editor.destroy();
		new Notice(`内核图模式：${this.settings.kernelGraph ? "开" : "关"}（重新打开 Tine 生效）`);
	}

	/** 宿主「关闭 Obsidian 和内核」用：立刻停掉常驻内核（含托盘进程）。 */
	/** 用户显式关闭（设置页/顶栏菜单）：共享索引内核也一起停。 */
	async stopKernelNow(): Promise<void> {
		const kernel = this.kernelHost;
		this.kernelHost = null;
		await kernel?.shutdown();
	}

	onunload(): void {
		// The prototype wrapper stays installed (another module may sit inside
		// it); it stops deciding anything once `routing` is off.
		this.routing = false;
		for (const timer of this.editorSwitchTimers.values()) window.clearTimeout(timer);
		this.editorSwitchTimers.clear();
		this.gitAuto.dispose();
		this.views.clear();
		this.editor.destroy();
		// HTTP 模式只断 SSE；索引内核是共享的，卸载视图不该杀它。
		this.kernelHost?.stop();
		this.kernelHost = null;
		void stopStaticServer();
	}

	forget(view: TineOutlineView): void {
		this.views.delete(view);
	}

	/** Bridge 脏页变化：刷新每个 Tine 视图的保存按钮/未保存样式。 */
	tineDirtyChanged(): void {
		for (const view of this.views) view.refreshSaveState();
	}

	/** 内核写盘后的旁路通知：让 save-control 记带基线的「写盘」版本。 */
	noteTinePagesSaved(changes: { path: string; previousText: string | null }[]): void {
		if (!changes.length) return;
		const appWithTable = this.app as unknown as {
			plugins?: { plugins?: Record<string, unknown> | undefined };
		};
		const table = appWithTable.plugins?.plugins;
		const hostInst = table?.['obsidian-my-obsidian'] as
			| { moduleInstance?: (id: string) => unknown }
			| undefined;
		const sc = (hostInst?.moduleInstance?.('save-control') ?? table?.['save-control']) as
			| { onVaultFileSaved?: (file: TFile, previousContent?: string | null) => void }
			| undefined;
		for (const change of changes) {
			const file = this.app.vault.getAbstractFileByPath(change.path);
			if (file instanceof TFile) sc?.onVaultFileSaved?.(file, change.previousText);
		}
	}

	/** The vault's file list changed: rebuild the link index in the editor. */
	private refreshTreeLinks(): void {
		this.treeLinks.invalidate();
		this.editor.notifyLinksChanged();
	}

	// ------------------------------------------------------------ settings

	private async loadSettings(): Promise<void> {
		const raw = (await this.loadData()) as Partial<TinePluginData> | null;
		const editor = raw?.tineEditor ?? {};
		const delay = Number(editor.hoverPreviewDelaySeconds);
		const gitInterval = Number(raw?.gitCommitIntervalMinutes);
		// 老数据只有总开关 globalHotkeys：没有新字段时，两项都继承它。
		const legacyHotkeys = raw?.globalHotkeys !== false;
		this.settings = {
			folders: normalizeFolders(raw?.folders),
			linkMounts: raw?.linkMounts !== false,
			syncProperties: raw?.syncProperties !== false,
			// 默认关闭后台常驻：隐藏 iframe + 整库图/快照常驻内存太大；显式开过才保留。
			preloadEditor: raw?.preloadEditor === true,
			startWithObsidian: raw?.startWithObsidian !== false,
			// 老数据没有这个字段：默认视为上次没开 Tine，避免升级后又补开一次；
			// 全新安装仍按设置页默认值自动打开。
			tineOpenInLastLayout: raw === null ? true : raw?.tineOpenInLastLayout === true,
			lastTinePath: typeof raw?.lastTinePath === "string" ? raw.lastTinePath : "",
			kernelGraph: raw?.kernelGraph === true,
			kernelAutostart: raw?.kernelAutostart === true,
			journalTitleFormat: typeof raw?.journalTitleFormat === "string"
				&& raw.journalTitleFormat.trim()
				? raw.journalTitleFormat.trim()
				: DEFAULT_JOURNAL_TITLE_FORMAT,
			journalFormatApplied: raw?.journalFormatApplied === true,
			gitAutoCommit: raw?.gitAutoCommit === true,
			gitCommitIntervalMinutes: Number.isFinite(gitInterval)
				? Math.min(1440, Math.max(1, Math.round(gitInterval)))
				: 10,
			gitCommitFolders: normalizeGitFolders(raw?.gitCommitFolders),
			gitCommitPageProps: raw?.gitCommitPageProps !== false,
			globalHotkeyLinkEnabled: typeof raw?.globalHotkeyLinkEnabled === "boolean"
				? raw.globalHotkeyLinkEnabled
				: legacyHotkeys,
			globalHotkeyLinkBlockEnabled: typeof raw?.globalHotkeyLinkBlockEnabled === "boolean"
				? raw.globalHotkeyLinkBlockEnabled
				: legacyHotkeys,
			globalHotkeyLink: normalizeGlobalHotkey(raw?.globalHotkeyLink, DEFAULT_GLOBAL_HOTKEY_LINK),
			globalHotkeyLinkBlock: normalizeGlobalHotkey(
				raw?.globalHotkeyLinkBlock,
				DEFAULT_GLOBAL_HOTKEY_LINK_BLOCK,
			),
			tineEditor: {
				spellcheck: editor.spellcheck !== false,
				spellcheckLanguages: typeof editor.spellcheckLanguages === "string"
					? editor.spellcheckLanguages
					: DEFAULT_TINE_EDITOR.spellcheckLanguages,
				autoEmbedVideoLinks: editor.autoEmbedVideoLinks !== false,
				hoverPreviewDelaySeconds: Number.isFinite(delay) && delay >= 0
					? delay
					: DEFAULT_TINE_EDITOR.hoverPreviewDelaySeconds,
				spaceAfterRefCompletion: editor.spaceAfterRefCompletion !== false,
				copyStripCollapsed: editor.copyStripCollapsed !== false,
				refClickZoom: editor.refClickZoom === true,
				wideMode: editor.wideMode === true,
				showHelpButton: editor.showHelpButton === true,
				pagePropertiesFormat: normalizePagePropertyFormat(editor.pagePropertiesFormat),
				pagePropertiesReadOnly: editor.pagePropertiesReadOnly !== false,
				shortcuts: normalizeShortcutOverrides(editor.shortcuts),
			},
		};
	}

	async saveSettings(): Promise<void> {
		await this.saveData({
			folders: this.settings.folders,
			linkMounts: this.settings.linkMounts,
			syncProperties: this.settings.syncProperties,
			preloadEditor: this.settings.preloadEditor,
			startWithObsidian: this.settings.startWithObsidian !== false,
			tineOpenInLastLayout: this.settings.tineOpenInLastLayout === true,
			lastTinePath: this.settings.lastTinePath ?? "",
			kernelGraph: this.settings.kernelGraph === true,
			kernelAutostart: this.settings.kernelAutostart === true,
			journalTitleFormat: this.settings.journalTitleFormat ?? DEFAULT_JOURNAL_TITLE_FORMAT,
			journalFormatApplied: this.settings.journalFormatApplied === true,
			gitAutoCommit: this.settings.gitAutoCommit === true,
			gitCommitIntervalMinutes: this.settings.gitCommitIntervalMinutes ?? 10,
			gitCommitFolders: normalizeGitFolders(this.settings.gitCommitFolders),
			gitCommitPageProps: this.settings.gitCommitPageProps !== false,
			globalHotkeyLinkEnabled: this.settings.globalHotkeyLinkEnabled !== false,
			globalHotkeyLinkBlockEnabled: this.settings.globalHotkeyLinkBlockEnabled !== false,
			globalHotkeyLink: this.settings.globalHotkeyLink ?? DEFAULT_GLOBAL_HOTKEY_LINK,
			globalHotkeyLinkBlock: this.settings.globalHotkeyLinkBlock ?? DEFAULT_GLOBAL_HOTKEY_LINK_BLOCK,
			tineEditor: this.editorPrefs(),
		});
	}

	/** 合并默认值后的 Tine 编辑器偏好：iframe 启动参数和设置页都读这一份。 */
	editorPrefs(): TineEditorPrefs {
		return { ...DEFAULT_TINE_EDITOR, ...(this.settings.tineEditor ?? {}) };
	}

	/** 改完偏好：落库并推给正在运行的 iframe（不需要重开视图）。 */
	async updateEditorPrefs(patch: Partial<TineEditorPrefs>): Promise<void> {
		this.settings.tineEditor = { ...this.editorPrefs(), ...patch };
		// The catalogue carries effective bindings; a changed override makes the
		// cached copy stale until the settings page asks the iframe again.
		if (patch.shortcuts !== undefined) this.shortcutCatalogRows = [];
		await this.saveSettings();
		this.editor.syncEditorPrefs();
	}

	/** 设置页显示最近一次由 Tine 前端描述的命令目录。 */
	shortcutCatalog(): TineShortcutCatalogRow[] {
		return this.shortcutCatalogRows;
	}

	/** 从实时 Tine 前端取一份命令目录（含默认键位、当前生效键位和 scope）。 */
	async refreshShortcutCatalog(): Promise<TineShortcutCatalogRow[] | null> {
		const rows = await this.editor.requestShortcutCatalog();
		if (rows) this.shortcutCatalogRows = rows;
		return rows;
	}

	/** 写入/清除某个 Tine 命令的本地覆盖；null 表示恢复默认。 */
	async setTineShortcut(id: string, binding: TineShortcutBinding | null): Promise<void> {
		const shortcuts = { ...this.editorPrefs().shortcuts };
		if (binding === null) delete shortcuts[id];
		else shortcuts[id] = binding;
		await this.updateEditorPrefs({ shortcuts });
	}

	/** 内核回传的 GraphMeta：bridge 读/写 config.edn 后都会送一份过来。 */
	rememberCoreMeta(meta: unknown): void {
		if (meta && typeof meta === "object") this.coreMeta = meta as TineCoreMeta;
	}

	/** 内核图形开关的当前值（没有 meta 时用 Tine 的默认）。 */
	coreFlag(key: TineCoreFlag, fallback: boolean): boolean {
		const value = this.coreMeta?.[key];
		return typeof value === "boolean" ? value : fallback;
	}

	/** 当前日记标题格式（内核 GraphMeta 优先）。 */
	journalTitleFormat(): string {
		const value = this.coreMeta?.journal_page_title_format;
		return typeof value === "string" && value.trim()
			? value
			: (this.settings.journalTitleFormat ?? DEFAULT_JOURNAL_TITLE_FORMAT);
	}

	/** 写内核 :journal/page-title-format；设置页和 Tine 自带设置页共用这份。 */
	async setJournalTitleFormat(format: string): Promise<string> {
		const next = format.trim() || DEFAULT_JOURNAL_TITLE_FORMAT;
		try {
			const reply = await kernelCall("config.set", {
				key: "journal_title_format",
				value: next,
			}, 60_000);
			const meta = reply.json;
			if (meta && typeof meta === "object") {
				this.coreMeta = meta as TineCoreMeta;
				this.editor.applyGraphMeta(meta);
			}
			this.settings.journalTitleFormat = next;
			this.settings.journalFormatApplied = true;
			await this.saveSettings();
		} catch (error) {
			this.kernelLog(`config.set journal_title_format=${next} failed ${String(error)}`);
			new Notice("内核写入日记格式失败：看插件日志（tine-kernel.log）");
		}
		return this.journalTitleFormat();
	}

	/** Tine 的 Git 自动提交是否打开。 */
	gitAutoCommitEnabled(): boolean {
		return this.settings.gitAutoCommit === true;
	}

	/** 自动提交的最大等待间隔（分钟）。 */
	gitCommitIntervalMinutes(): number {
		const value = Number(this.settings.gitCommitIntervalMinutes);
		return Number.isFinite(value) ? Math.min(1440, Math.max(1, Math.round(value))) : 10;
	}

	/** 只自动提交这些库内文件夹；空数组表示整个库。 */
	gitCommitFolders(): string[] {
		return normalizeGitFolders(this.settings.gitCommitFolders);
	}

	/** 设置页文本框的回显值，一行一个文件夹。 */
	gitCommitFoldersText(): string {
		return this.gitCommitFolders().join("\n");
	}

	/** 页面属性指定 Tine 的文件是否也纳入自动提交。 */
	gitCommitPageProps(): boolean {
		return this.settings.gitCommitPageProps !== false;
	}

	/** 库内所有用页面属性显式指定给 Tine 的 Markdown 文件。 */
	async gitPagePropFiles(): Promise<string[]> {
		if (!this.gitCommitPageProps() || this.gitCommitFolders().length === 0) return [];
		const files: string[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			// 文件夹范围已经由 folder pathspec 覆盖，不必再逐个列文件。
			if (inFolders(file.path, this.gitCommitFolders())) continue;
			let choice: EditorChoice = null;
			const frontmatter = this.app.metadataCache.getCache(file.path)?.frontmatter as
				| Record<string, unknown>
				| undefined;
			choice = editorChoiceFromProps(frontmatter);
			if (!choice) choice = await this.pageEditorChoice(file);
			if (choice === "tine") files.push(file.path);
		}
		return files;
	}

	/** 设置页改 Git 策略：落库并把定时器换成新策略。 */
	async setGitAutoCommit(enabled: boolean, intervalMinutes = this.gitCommitIntervalMinutes()): Promise<void> {
		this.settings.gitAutoCommit = enabled;
		this.settings.gitCommitIntervalMinutes = Math.min(1440, Math.max(1, Math.round(intervalMinutes)));
		this.gitAuto.configure(
			this.settings.gitAutoCommit,
			this.settings.gitCommitIntervalMinutes,
			this.gitCommitFolders(),
			this.gitCommitPageProps(),
		);
		await this.saveSettings();
	}

	/** 设置页改自动提交范围；只影响之后的状态检查和提交。 */
	async setGitCommitFolders(folders: unknown): Promise<void> {
		this.settings.gitCommitFolders = normalizeGitFolders(folders);
		this.gitAuto.configure(
			this.gitAutoCommitEnabled(),
			this.gitCommitIntervalMinutes(),
			this.settings.gitCommitFolders,
			this.gitCommitPageProps(),
		);
		await this.saveSettings();
	}

	/** 设置页切换“页面属性文件也提交”。 */
	async setGitCommitPageProps(value: boolean): Promise<void> {
		this.settings.gitCommitPageProps = value;
		this.gitAuto.configure(
			this.gitAutoCommitEnabled(),
			this.gitCommitIntervalMinutes(),
			this.gitCommitFolders(),
			this.gitCommitPageProps(),
		);
		await this.saveSettings();
	}

	/** 设置页/命令的「立即提交」；提交结果显示在设置页并弹一次 Notice。 */
	async commitGitNow(): Promise<GitCommitResult> {
		const result = await this.gitAuto.commitNow("manual");
		new Notice(result.message);
		return result;
	}

	/** 当前库的 git 仓库信息，自动提交设置页用它显示分支/HEAD/脏状态。 */
	gitRepoStatus(): Promise<GitRepoStatus> {
		return this.gitAuto.repoStatus();
	}

	/** 自动提交的 git 工作目录：Tine 图谱就是当前库根。 */
	vaultRootPath(): string | null {
		const adapter = this.app.vault.adapter as { getBasePath?: () => string };
		try {
			return adapter.getBasePath?.() ?? null;
		} catch {
			return null;
		}
	}

	/** 首次升级把 Tine 默认的 MMM do, yyyy 补成模块默认的 yyyy_MM_dd；
	 *  已在图里显式设置过别的格式则原样尊重，不覆盖。 */
	private async applyDefaultJournalFormat(kernel: TineKernel): Promise<void> {
		if (this.settings.journalFormatApplied === true) return;
		const reply = await kernel.call("meta", {}, 15_000);
		const meta = reply.json;
		if (!meta || typeof meta !== "object") return;
		this.coreMeta = meta as TineCoreMeta;
		const current = (meta as TineCoreMeta).journal_page_title_format;
		if (typeof current === "string" && current.trim() && current !== "MMM do, yyyy") {
			this.settings.journalFormatApplied = true;
			await this.saveSettings();
			return;
		}
		const desired = this.settings.journalTitleFormat ?? DEFAULT_JOURNAL_TITLE_FORMAT;
		if (desired === current) {
			this.settings.journalFormatApplied = true;
			await this.saveSettings();
			return;
		}
		const written = await kernel.call("config.set", {
			key: "journal_title_format",
			value: desired,
		}, 60_000);
		if (written.ok === false) return;
		if (written.json && typeof written.json === "object") {
			this.coreMeta = written.json as TineCoreMeta;
			this.editor.applyGraphMeta(written.json);
		}
		this.settings.journalFormatApplied = true;
		await this.saveSettings();
		this.kernelLog(`journal title format defaulted to ${desired}`);
	}

	/** 主动向内核要一次 meta；设置页不依赖已打开的 Tine 视图。 */
	async refreshCoreMeta(): Promise<TineCoreMeta | null> {
		try {
			const reply = await kernelCall("meta", {}, 15_000);
			const meta = reply.json;
			if (meta && typeof meta === "object") {
				this.coreMeta = meta as TineCoreMeta;
				this.editor.applyGraphMeta(meta);
			}
		} catch {
			// 设置页只是显示用，内核不可达时保留旧值。
		}
		return this.coreMeta;
	}

	/** 写 config.edn：真正落在核心里，刷新 meta 并推给运行中的 iframe。 */
	async setCoreFlag(key: TineCoreFlag, enabled: boolean): Promise<boolean> {
		try {
			// 不经过 iframe：内核没起会顺手拉起并打开库，设置页因此不依赖 Tine 视图。
			const reply = await kernelCall("config.set", {
				key,
				enabled: enabled ? "true" : "false",
			}, 60_000);
			const meta = reply.json;
			if (meta && typeof meta === "object") {
				this.coreMeta = meta as TineCoreMeta;
				this.editor.applyGraphMeta(meta);
			}
		} catch (error) {
			this.kernelLog(`config.set ${key}=${enabled} failed ${String(error)}`);
			new Notice("内核写入失败：看插件日志（tine-kernel.log）");
		}
		return this.coreFlag(key, enabled);
	}

	foldersText(): string {
		return this.settings.folders.join("\n");
	}

	// ------------------------------------------------------------ open paths

	/** The Markdown file the user is looking at, in Tine or in any other view. */
	activeMarkdownFile(): TFile | null {
		const path = this.activeMarkdownPath();
		const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
		return file instanceof TFile ? file : null;
	}

	activeMarkdownPath(): string | null {
		const view = this.app.workspace.activeLeaf?.view as
			| (TineOutlineView & { getState?: () => Record<string, unknown> })
			| undefined;
		if (view instanceof TineOutlineView && view.path) return view.path;
		const file = this.app.workspace.getActiveFile();
		if (file && MARKDOWN.test(file.path)) return file.path;
		// A markdown tab opened from an absolute `file:` URL has no active
		// TFile; its own state still carries the path, just not in vault form.
		const statePath = (view?.getState?.() as { file?: string } | undefined)?.file;
		const normalized = statePath ? this.normalizeInputPath(statePath) : null;
		if (!normalized) return null;
		const resolved = this.app.vault.getAbstractFileByPath(normalized);
		return resolved instanceof TFile && MARKDOWN.test(resolved.path) ? resolved.path : null;
	}

	/** Desktop vault root; empty on a hypothetical adapter with no local path. */
	vaultBasePath(): string | null {
		try {
			const adapter = this.app.vault.adapter as { getBasePath?: () => string };
			return adapter.getBasePath?.() ?? null;
		} catch {
			return null;
		}
	}

	/** A tab state path or link target may be a `file:` URL inside the vault. */
	normalizeInputPath(raw: string): string {
		return vaultPathFromFileUrl(raw, this.vaultBasePath());
	}

	/**
	 * Tine's own persisted tab state may carry a graph-relative path such as
	 * `pages/foo.md` (Tine 的图根是配置文件夹 `Tine/`). 转成库内真实路径，
	 * 否则恢复出来的标签页既拿不到 TFile，也无法和 `Tine/pages/foo.md`
	 * 这样的新标签页去重。
	 */
	normalizeTinePath(raw: string): string {
		const normalized = this.normalizeInputPath(raw);
		if (!normalized) return normalized;
		if (this.app.vault.getAbstractFileByPath(normalized)) return normalized;
		if (/^(?:[A-Za-z]:[\\/]|\/)/.test(normalized)) return normalized;
		const relative = normalized.replace(/^\.?\//, "");
		for (const folder of this.settings.folders) {
			const prefix = folder.replace(/^\/+|\/+$/g, "");
			if (!prefix) continue;
			const candidate = `${prefix}/${relative}`;
			const file = this.app.vault.getAbstractFileByPath(candidate);
			if (file instanceof TFile) return file.path;
		}
		return normalized;
	}

	/** Same conversion for a link, preserving `#heading` / `^block` suffixes. */
	normalizeInputLink(raw: string): string {
		return vaultLinkFromFileUrl(raw, this.vaultBasePath());
	}

	/** 已打开的 Tine 标签页路径；冷启动时把这些页一起种进 WASM 图。 */
	openTinePaths(): string[] {
		const paths: string[] = [];
		for (const view of this.views) if (view.path) paths.push(view.path);
		if (this.settings.lastTinePath) paths.push(this.settings.lastTinePath);
		// 没有打开中的标签页时，用启动时会选的那篇作为种子，保证 Tine
		// 默认的 Journals 首页也能在空内核图里解析到今天/上次的页面。
		if (paths.length === 0) {
			const seed = this.startupTineFile();
			if (seed) paths.push(seed.path);
		}
		return paths;
	}

	/** 「随 Obsidian 启动」是否打开；默认开启，显式关闭才停。 */
	startWithObsidianEnabled(): boolean {
		return this.settings.startWithObsidian !== false;
	}

	/** 当前工作区是否有 Tine 标签页。 */
	private hasTineLeaf(): boolean {
		return this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE).length > 0;
	}

	/** 布局变化时更新「上次是否开着 Tine」，只落一个小字段。 */
	private captureTineLayoutPresence(): void {
		const open = this.hasTineLeaf();
		if (this.settings.tineOpenInLastLayout === open) return;
		this.settings.tineOpenInLastLayout = open;
		void this.saveSettings().catch((error: unknown) =>
			this.kernelLog(`save tine layout state failed ${String(error)}`),
		);
	}

	/** 记住最后真正显示过的 Tine 页面；只写一个小字段，不阻塞切换。 */
	rememberLastTinePath(path: string): void {
		if (!path || !MARKDOWN.test(path) || this.settings.lastTinePath === path) return;
		this.settings.lastTinePath = path;
		void this.saveSettings().catch((error: unknown) =>
			this.kernelLog(`save last tine path failed ${String(error)}`),
		);
	}

	/** 页面被删除/改名后，清掉启动恢复记录。 */
	private forgetLastTinePath(path: string): void {
		if (this.settings.lastTinePath !== path) return;
		this.settings.lastTinePath = "";
		void this.saveSettings().catch((error: unknown) =>
			this.kernelLog(`clear last tine path failed ${String(error)}`),
		);
	}

	/**
	 * 启动时选择一个 Tine 页面：
	 * 上次真正看过的笔记 → 最近的日记 → 配置文件夹里的第一个笔记。
	 * 不退回「任意活动笔记」，避免把用户当前的非 Tine 笔记强行塞进 Tine。
	 */
	private startupTineFile(): TFile | null {
		const last = this.settings.lastTinePath;
		if (last) {
			const file = this.app.vault.getAbstractFileByPath(last);
			if (file instanceof TFile && MARKDOWN.test(file.path)) return file;
		}

		const folders = this.settings.folders;
		const journals: TFile[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			const normalized = file.path.replace(/\\/g, "/");
			if (!/(^|\/)journals\//i.test(normalized)) continue;
			if (folders.length > 0 && !inFolders(file.path, folders)) continue;
			journals.push(file);
		}
		if (journals.length > 0) {
			journals.sort((a, b) => b.stat.mtime - a.stat.mtime);
			return journals[0];
		}

		if (folders.length > 0) {
			for (const file of this.app.vault.getMarkdownFiles()) {
				if (MARKDOWN.test(file.path) && inFolders(file.path, folders)) return file;
			}
		}
		return null;
	}

	/**
	 * Layout is ready: start the kernel without waiting for it, route restored
	 * tabs, then open Tine in a fresh tab. The frame boots in parallel with the
	 * kernel instead of waiting for a hidden preload before showing anything.
	 */
	private async startAfterLayout(): Promise<void> {
		const started = Date.now();
		const autoTine = this.startWithObsidianEnabled();
		const preload = this.settings.preloadEditor === true;
		// 内核按需拉起（真正打开 Tine / 前端预热请求时）；只有显式开启
		// kernelAutostart 才在启动时预启动，避免没用 Tine 也常驻一个内核进程。
		if (this.settings.kernelAutostart === true) {
			void this.ensureKernel().catch((error: unknown) =>
				this.kernelLog(`startup kernel failed ${String(error)}`),
			);
		}

		try {
			await this.convertOpenMarkdownLeaves();
		} catch (error) {
			this.kernelLog(`startup convert failed ${String(error)}`);
		}
		// Restored workspaces can carry two identical Tine leaves in the same tab
		// group (concurrent opens, or a reload that re-created a tab before the
		// old one detached). Closing the front one then looks like "关不掉".
		this.dedupeTineLeaves();

		let hasTineView = this.hasTineLeaf();
		// Restored tabs are user intent; remember them before deciding whether
		// a closed tab needs to be reopened. Do not resurrect Tine when the
		// previous layout had none — that is exactly a manual close.
		if (hasTineView) this.captureTineLayoutPresence();
		if (autoTine && !hasTineView && this.settings.tineOpenInLastLayout === true) {
			const file = this.startupTineFile();
			if (file) {
				try {
					await this.openFile(file, true);
					hasTineView = this.hasTineLeaf();
				} catch (error) {
					this.kernelLog(`startup tine open failed ${String(error)}`);
				}
			}
		}

		if (preload && !hasTineView) this.preloadEditorWhenIdle();
		this.kernelLog(
			`startup autoTine=${String(autoTine)} preload=${String(preload)} view=${String(hasTineView)} ${Date.now() - started}ms`,
		);
	}

	/** 只在工作区空闲时预热；不要让隐藏 iframe 的 10MB 脚本抢 Obsidian 首屏。 */
	private preloadEditorWhenIdle(): void {
		const run = () => {
			if (this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE).length > 0) return;
			this.editor.preload();
		};
		const idle = (window as Window & {
			requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
		}).requestIdleCallback;
		if (typeof idle === "function") idle(run, { timeout: 1500 });
		else window.setTimeout(run, 800);
	}

	async openActive(): Promise<void> {
		const file = this.activeMarkdownFile();
		if (!file) {
			new Notice("当前文件不是 Markdown 文件");
			return;
		}
		await this.openFile(file);
	}

	async openFile(file: TFile, forceNew = false): Promise<void> {
		if (!MARKDOWN.test(file.path)) {
			new Notice("Tine 大纲编辑器只支持 Markdown 文件");
			return;
		}
		if (!forceNew) {
			const pending = this.opening.get(file.path);
			if (pending) {
				await pending;
				await this.revealTineFile(file.path);
				return;
			}
		} else if (this.isTineCloseCoolingDown(file.path)) {
			// 只有「随 Obsidian 启动自动补开」这类强制打开才吃关闭冷却；
			// 用户自己刚关掉又点开同一篇时必须立刻响应。
			this.kernelLog(`skip auto reopening recently closed tine path=${file.path}`);
			return;
		}
		const run = this.openFileNow(file, forceNew);
		if (forceNew) {
			await run;
			return;
		}
		this.opening.set(file.path, run);
		try {
			await run;
		} finally {
			if (this.opening.get(file.path) === run) this.opening.delete(file.path);
		}
	}

	/**
	 * 选择承载 Tine 视图的叶。
	 *
	 * 普通打开走 `getLeaf(false)`（当前活动叶），但用户从右侧「链接当前文件」
	 * 等侧栏面板里点一条笔记时，活动叶就是侧栏本身——再打开会把 Tine/Markdown
	 * 塞进侧栏，侧栏出现一个文件图标标签。这里检测到活动叶在左右侧栏时，
	 * 改为在主区新开标签。
	 */
	private openFileLeaf(forceNew: boolean): WorkspaceLeaf {
		const workspace = this.app.workspace;
		if (forceNew) return workspace.getLeaf("tab");
		const active = workspace.getLeaf(false);
		const root = active?.getRoot?.();
		const inSidebar =
			root != null &&
			(root === workspace.leftSplit || root === workspace.rightSplit);
		if (!inSidebar) return active;
		this.kernelLog("open from sidebar -> main area tab");
		return workspace.getLeaf("tab");
	}

	private async openFileNow(file: TFile, forceNew: boolean): Promise<void> {
		const key = this.normalizeTinePath(file.path);
		const closeEpoch = this.tineCloseEpochFor(key);
		if (forceNew && this.isTineCloseCoolingDown(file.path)) {
			this.kernelLog(`skip auto reopening recently closed tine path=${key}`);
			return;
		}
		this.rememberLastTinePath(file.path);
		if (!forceNew && (await this.revealTineFile(file.path))) return;
		if (this.tineCloseEpochFor(key) !== closeEpoch) return;
		let leaf: WorkspaceLeaf;
		try {
			leaf = this.openFileLeaf(forceNew);
		} catch {
			// A workspace with no tab group yet cannot make a tab leaf; let
			// Obsidian pick one rather than throwing an unhandled rejection.
			leaf = this.app.workspace.getLeaf(false);
		}
		try {
			await leaf.setViewState({
				type: VIEW_TYPE_TINE_OUTLINE,
				state: { file: file.path },
				active: true,
			});
		} catch (error) {
			if (this.tineCloseEpochFor(key) === closeEpoch) throw error;
			return;
		}
		// setViewState 期间用户可能已经点了标签页关闭。此时再 reveal 会让
		// Obsidian 重新挂回 leaf，表现就是「关掉又自动开一个、而且关不掉」。
		if (this.tineCloseEpochFor(key) !== closeEpoch) {
			this.dropResurrectedTineLeaf(leaf, key);
			return;
		}
		await this.app.workspace.revealLeaf(leaf);
		if (this.tineCloseEpochFor(key) !== closeEpoch) {
			this.dropResurrectedTineLeaf(leaf, key);
			return;
		}
		// setViewState 与 revealLeaf 之间可能插入另一条并发打开；落定后再清一次。
		this.scheduleTineDedupe(0);
	}

	/** 异步打开创建出来的 leaf 若已被用户关掉，就不要再留在工作区。 */
	private dropResurrectedTineLeaf(leaf: WorkspaceLeaf, key: string): void {
		if (this.tineLeafIdentity(leaf) !== key) return;
		const view = leaf.view;
		if (view instanceof TineOutlineView) view.markDedupeClose();
		this.detachTineLeaf(leaf);
		this.kernelLog(`drop resurrected tine tab path=${key}`);
	}

	/**
	 * 关掉一个 Tine leaf，并确保它的标签头也从 DOM 移除。Obsidian 在视图
	 * 还在加载时 `detach()` 有时只摘叶子、留下一个点不掉的空标签头。
	 */
	private detachTineLeaf(leaf: WorkspaceLeaf): void {
		const header = (leaf as unknown as { tabHeaderEl?: HTMLElement }).tabHeaderEl;
		leaf.detach();
		if (header?.isConnected) header.remove();
	}

	/**
	 * 用户点标签页关闭后，Obsidian 偶尔会留下一个没有 leaf 的 Tine 标签头；
	 * 它看着像「自动又开了一个、而且关不掉」。等到工作区里已经没有 Tine
	 * leaf 时，把所有残留的 Tine 标签头清掉。
	 */
	scheduleTineHeaderCleanup(view: TineOutlineView): void {
		// 同一 leaf 正在从 Tine 换成 Markdown：onClose 也会触发，但标签头
		// 马上要归新视图使用，绝不能在这里删掉。
		if (this.switchingEditor.has(view.leaf)) return;
		const leaf = view.leaf;
		const header = (leaf as unknown as { tabHeaderEl?: HTMLElement }).tabHeaderEl;
		if (!header) return;
		let tries = 0;
		const tick = () => {
			if (this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE).length === 0) {
				for (const item of document.querySelectorAll(
					`.workspace-tab-header[data-type="${VIEW_TYPE_TINE_OUTLINE}"]`,
				)) {
					item.remove();
				}
				return;
			}
			if (++tries < 6) window.setTimeout(tick, 100);
		};
		window.setTimeout(tick, 0);
	}

	/** 用户手动关闭 Tine 标签页：记下冷却时间和关闭代数。 */
	noteTineClosed(view: TineOutlineView): void {
		const key = view.isJournals ? "@journals" : this.normalizeTinePath(view.path);
		if (!key) return;
		this.tineClosedAt.set(key, Date.now());
		this.tineCloseEpoch.set(key, (this.tineCloseEpoch.get(key) ?? 0) + 1);
		this.kernelLog(`user closed tine tab path=${key}`);
	}

	private tineCloseEpochFor(path: string): number {
		return this.tineCloseEpoch.get(this.normalizeTinePath(path)) ?? 0;
	}

	private isTineCloseCoolingDown(path: string): boolean {
		const key = this.normalizeTinePath(path);
		const at = this.tineClosedAt.get(key);
		return at !== undefined && Date.now() - at < TineOutlinePlugin.TINE_CLOSE_COOLDOWN_MS;
	}

	/** 已有同路径 Tine 标签页时直接切过去，返回是否命中。 */
	private async revealTineFile(path: string): Promise<boolean> {
		const target = this.normalizeTinePath(path);
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE)) {
			if (this.tineLeafIdentity(leaf) !== target) continue;
			await this.app.workspace.revealLeaf(leaf);
			this.scheduleTineDedupe(0);
			return true;
		}
		return false;
	}

	/** 标签页当前显示的库内路径；Journals 用 `@journals`，无法解析时退回 state。 */
	private tineLeafIdentity(leaf: WorkspaceLeaf): string {
		if (leaf.view instanceof TineOutlineView) {
			return leaf.view.isJournals ? "@journals" : this.normalizeTinePath(leaf.view.path);
		}
		const state = leaf.view.getState() as { file?: string; journals?: boolean };
		if (state.journals === true) return "@journals";
		return state.file ? this.normalizeTinePath(state.file) : "";
	}

	/**
	 * 用户关掉一个 Tine 标签页时，把同路径的重复标签页一并关掉。否则重复
	 * 标签页里关掉前面一个、后面还剩一个，用户会以为「关不掉」。去重逻辑
	 * 自己 detach 的标签页会带 dedupeClosing 标记，不会再触发这里。
	 */
	closeRemainingTineLeaves(source: TineOutlineView): void {
		const key = source.identityKey;
		if (!key) return;
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE)) {
			const view = leaf.view;
			if (view === source || !(view instanceof TineOutlineView)) continue;
			if (view.identityKey !== key) continue;
			view.markDedupeClose();
			this.detachTineLeaf(leaf);
		}
	}

	/**
	 * 同一篇笔记在 Tine 里只保留一个标签页。Tine 的编辑器是全局单实例，
	 * 同路径的第二个标签页只会显示「编辑器在另一个标签页里」；跨分栏保留
	 * 两份也没有意义，反而会让用户关掉一个后以为「关不掉」。运行期间新建
	 * 的重复标签页由 layout-change 的防抖清理。
	 */
	private dedupeTineLeaves(): void {
		if (this.deduping) return;
		this.deduping = true;
		try {
			const groups = new Map<string, WorkspaceLeaf[]>();
			for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE)) {
				const key = this.tineLeafIdentity(leaf);
				if (!key) continue;
				const list = groups.get(key);
				if (list) list.push(leaf);
				else groups.set(key, [leaf]);
			}
			for (const [key, leaves] of groups) {
				if (leaves.length < 2) continue;
				const active = this.app.workspace.activeLeaf;
				const keep = leaves.find((leaf) => leaf === active) ?? leaves[0];
				let closed = 0;
				for (const leaf of leaves) {
					if (leaf !== keep) {
						const view = leaf.view;
						if (view instanceof TineOutlineView) view.markDedupeClose();
						this.detachTineLeaf(leaf);
						closed++;
					}
				}
				if (closed > 0) this.kernelLog(`dedupe tine tabs path=${key} closed=${closed}`);
			}
		} finally {
			this.deduping = false;
		}
	}

	/** 布局变化/关闭事件后的短防抖；detach 自身也会触发布局事件，靠 deduping 截断。 */
	scheduleTineDedupe(delay = 200): void {
		if (this.dedupeTimer !== null) window.clearTimeout(this.dedupeTimer);
		this.dedupeTimer = window.setTimeout(() => {
			this.dedupeTimer = null;
			this.dedupeTineLeaves();
		}, delay);
	}

	/** 命令面板入口：打开 Tine 自己的 Journals 日志流（不是某一篇日记）。 */
	async openJournals(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE)) {
			if (leaf.view instanceof TineOutlineView && leaf.view.isJournals) {
				await this.app.workspace.revealLeaf(leaf);
				return;
			}
		}
		let leaf: WorkspaceLeaf;
		try {
			leaf = this.app.workspace.getLeaf("tab");
		} catch {
			leaf = this.app.workspace.getLeaf(false);
		}
		await leaf.setViewState({
			type: VIEW_TYPE_TINE_OUTLINE,
			state: { journals: true },
			active: true,
		});
		await this.app.workspace.revealLeaf(leaf);
	}

	/** Navigate one existing leaf to a note in Tine (no new tab, no reuse search). */
	async openFileIn(leaf: WorkspaceLeaf, file: TFile): Promise<void> {
		if (!MARKDOWN.test(file.path)) return;
		await leaf.setViewState({
			type: VIEW_TYPE_TINE_OUTLINE,
			state: { file: file.path },
			active: true,
		});
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
	}

	/** 设置页/Tine 里点链接：新标签页打开还是在原标签页跳转（Ctrl 等修饰键始终新标签）。 */
	linkOpensInNewTab(explicitNewTab = false): boolean {
		if (explicitNewTab) return true;
		return (this.settings.linkOpenMode ?? "newTab") !== "currentTab";
	}

	/** 当前正在显示 Tine 的叶子（优先活动叶），用于原标签页跳转。 */
	activeTineLeaf(): WorkspaceLeaf | null {
		const active = this.app.workspace.activeLeaf;
		if (active?.view instanceof TineOutlineView) return active;
		return this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE)[0] ?? null;
	}

	/** Build an Obsidian navigation-history entry that points back at a Tine page. */
	private tineHistoryEntryForFile(file: TFile): Record<string, unknown> {
		const title = file.basename;
		return {
			title,
			icon: "list-tree",
			state: {
				type: VIEW_TYPE_TINE_OUTLINE,
				state: { file: file.path },
				icon: "list-tree",
				title,
			},
			eState: {},
		};
	}

	/**
	 * When a link opens a brand-new tab, seed that tab's back history with the
	 * source page. Obsidian leaves fresh tabs with an empty history, so its
	 * header ← button would otherwise do nothing (or jump to an unrelated
	 * workspace entry) instead of returning to the note the link came from.
	 */
	private seedLinkSourceHistory(
		sourceFile: TFile | null,
		sourceLeaf: WorkspaceLeaf | null,
		targetFile: TFile,
	): void {
		if (!sourceFile || !MARKDOWN.test(sourceFile.path) || sourceFile.path === targetFile.path) return;
		const leaf = this.app.workspace.activeLeaf;
		if (!leaf || leaf === sourceLeaf) return;
		// Guard against a failed/forbidden tab creation: only seed the tab that
		// actually landed on the target file.
		const view = leaf.view as { file?: TFile | null; filePath?: string } | null;
		const activePath = view?.filePath || view?.file?.path || "";
		if (activePath !== targetFile.path) return;
		const history = (leaf as unknown as { history?: { backHistory?: unknown[] } }).history;
		if (!history || (history.backHistory?.length ?? 0) > 0) return;
		(leaf as unknown as { recordHistory?: (entry: unknown) => void }).recordHistory?.(
			this.tineHistoryEntryForFile(sourceFile),
		);
	}

	/**
	 * 打开 Tine 里点到的链接目标（Markdown 进 Tine，其他文件走 Obsidian 原生视图）。
	 * newTab 由 `linkOpensInNewTab` 结合设置与修饰键算出。
	 */
	async openLinkedFile(file: TFile, newTab: boolean): Promise<void> {
		const sourceFile = this.app.workspace.getActiveFile();
		const sourceLeaf = this.app.workspace.activeLeaf;
		if (!MARKDOWN.test(file.path)) {
			const leaf = newTab
				? this.app.workspace.getLeaf("tab")
				: this.activeTineLeaf() ?? this.app.workspace.getLeaf(false);
			await leaf.openFile(file);
			this.app.workspace.setActiveLeaf(leaf, { focus: true });
			if (newTab) {
				this.app.workspace.revealLeaf(leaf);
				this.seedLinkSourceHistory(sourceFile, sourceLeaf, file);
			}
			return;
		}
		if (newTab) {
			await this.openFile(file, true);
			this.seedLinkSourceHistory(sourceFile, sourceLeaf, file);
			return;
		}
		const leaf = this.activeTineLeaf();
		if (leaf) {
			await this.openFileIn(leaf, file);
			this.app.workspace.revealLeaf(leaf);
			return;
		}
		await this.openFile(file, false);
	}

	// -------------------------------------------------------- 块链接文件

	/** `.tinelink` 被打开：登记位置，再把同一枚叶子跳到目标页。 */
	async openBlockLinkFile(link: TFile, leaf?: WorkspaceLeaf | null): Promise<void> {
		let text = "";
		try {
			text = await this.app.vault.read(link);
		} catch (error) {
			new Notice(`读不到块链接文件：${link.path}（${(error as Error)?.message ?? String(error)}）`, 6000);
			return;
		}
		const parsed = parseBlockLinkContent(text);
		const target = resolveBlockLinkPage(this.app, parsed.page);
		if (!target) {
			new Notice(`块链接文件指向的页面不存在：${parsed.page || "（内容为空）"}`, 8000);
			return;
		}
		await this.recordBlockLink(target.path, link.path);
		const host = leaf ?? this.app.workspace.getLeaf("tab");
		try {
			await this.openFileIn(host, target);
		} catch (error) {
			this.kernelLog(`open block link in place failed ${String(error)}`);
			await this.openFile(target, true);
		}
		if (parsed.block) {
			// 跨块定位走宿主 RPC：iframe 自己知道 DOM 里哪一块对应 `data-block-id`，
			// 宿主只把 `.tinelink` 里记的块 id 和原文送进去，由它滚动并高亮。
			const hit = await this.editor.revealBlock(parsed.block, parsed.blockText).catch(
				(error: unknown) => ({ ok: false, reason: String(error) }),
			);
			if (!hit.ok) {
				const where = parsed.blockText ? `「${blockPreview(parsed.blockText, 40)}」` : parsed.block;
				new Notice(`已打开「${target.basename}」；没能在页内定位到块 ${where}`, 6000);
			}
		}
	}

	/** 为当前页生成旁边的 `.tinelink`，并把它的位置登记进该页属性。 */
	async createBlockLinkFile(
		file: TFile,
		opts: { block?: string; blockText?: string } = {},
	): Promise<void> {
		if (!MARKDOWN.test(file.path)) {
			new Notice("块链接文件只能指向 Markdown 笔记");
			return;
		}
		const block = String(opts.block ?? "").trim();
		const linkPath = block
			? blockLinkPathForBlock(file.path, block)
			: siblingBlockLinkPath(file.path);
		if (!(await this.createBlockLinkViaKernel(file.path, linkPath, file.basename, block, opts.blockText))) {
			const content = buildBlockLinkContent({
				page: file.path,
				title: file.basename,
				block,
				blockText: opts.blockText,
			});
			try {
				const existing = this.app.vault.getAbstractFileByPath(linkPath);
				if (existing instanceof TFile) await this.app.vault.modify(existing, content);
				else await this.app.vault.create(linkPath, content);
			} catch (error) {
				new Notice(`生成块链接文件失败：${(error as Error)?.message ?? String(error)}`, 6000);
				return;
			}
		}
		await this.recordBlockLink(file.path, linkPath);
		new Notice(
			block
				? `已生成块链接文件：${linkPath}（指向「${blockPreview(opts.blockText ?? block, 24)}」）`
				: `已生成块链接文件：${linkPath}`,
			4000,
		);
	}

	/** 选一个块，然后生成指向它的链接文件（文件树右键、命令、托盘热键都走这里）。 */
	async pickBlockForLink(file: TFile): Promise<void> {
		if (!MARKDOWN.test(file.path)) {
			new Notice("块链接文件只能指向 Markdown 笔记");
			return;
		}
		let text = "";
		try {
			text = await this.app.vault.cachedRead(file);
		} catch (error) {
			new Notice(`读不到笔记内容：${(error as Error)?.message ?? String(error)}`, 6000);
			return;
		}
		const blocks = collectPageBlocks(text);
		if (!blocks.length) {
			new Notice(`「${file.basename}」里没有可以链接的块（标题、列表、引用、段落都算块）`, 6000);
			return;
		}
		new BlockPickerModal(this.app, blocks, (picked) => {
			void this.createBlockLinkFile(file, { block: picked.id, blockText: picked.text });
		}).open();
	}

	/**
	 * 优先用内核自带的窗口（`linkWindow.open`）：它扫的是整个库，且和托盘/热键
	 * 是同一个界面。内核没跑或不是 Windows 时返回 false，调用方再退回本地弹窗。
	 */
	async openKernelLinkWindow(mode: "doc" | "block"): Promise<boolean> {
		const host = this.kernelHost;
		if (!host) return false;
		try {
			const reply = (await host.call("linkWindow.open", { mode }, 8000)) as { ok?: boolean } | null;
			return reply?.ok !== false;
		} catch {
			return false;
		}
	}

	/**
	 * 内核托盘菜单与全局热键的落点：`obsidian://tine-block-link?op=create|pick-block`
	 * 带上 `page` 时按该页生成，不带就用当前活动页。
	 */
	async handleBlockLinkProtocol(params: Record<string, string>): Promise<void> {
		// Obsidian 会把自己的协议名写进 action（tine-block-link），真正的动作走 op。
		const raw = String(params.op ?? params.action ?? "create").toLowerCase();
		const action = raw === "tine-block-link" ? "create" : raw;
		const page = String(params.page ?? "").trim();
		// 资源管理器双击 .tinelink：启动器把文件里的 page/block 转成这个协议。
		if (action === "open") {
			const file = resolveBlockLinkPage(this.app, page);
			if (!(file instanceof TFile)) {
				new Notice(`块链接文件指向的页面不存在：${page || "（内容为空）"}`, 8000);
				return;
			}
			// 从资源管理器/启动器打开也要把路由属性写回目标页，而不只是这一次强制进 Tine。
			try {
				if (await markBlockLinkPageEditor(this.app, file.path)) {
					await this.adoptBlockLinkProps(file.path);
				}
			} catch {
				// 属性写失败不挡打开；下次插件内打开还会补。
			}
			const leaf = this.app.workspace.getLeaf("tab");
			await this.openFileIn(leaf, file);
			const block = String(params.block ?? "").trim();
			if (block) {
				const blockText = String(params.blocktext ?? "");
				const hit = await this.editor
					.revealBlock(block, blockText)
					.catch((error: unknown) => ({ ok: false, reason: String(error) }));
				if (!hit.ok) {
					const where = blockText ? `「${blockPreview(blockText, 40)}」` : block;
					new Notice(`已打开「${file.basename}」；没能在页内定位到块 ${where}`, 6000);
				}
			}
			return;
		}
		const isBlock = action === "pick-block" || action === "block" || action === "pick";
		if (!page && (await this.openKernelLinkWindow(isBlock ? "block" : "doc"))) return;
		let file: TFile | null = null;
		if (page) {
			file = resolveBlockLinkPage(this.app, page);
		} else {
			file = this.activeMarkdownFile();
		}
		if (!(file instanceof TFile)) {
			new Notice("Tine：没有可用的 Markdown 页面（先打开一篇笔记再按快捷键）", 6000);
			return;
		}
		if (isBlock) {
			await this.pickBlockForLink(file);
			return;
		}
		await this.createBlockLinkFile(file);
	}

	/** 打开内核日志流标签页（已有就复用）。 */
	async openKernelLogView(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_KERNEL_LOG);
		if (existing.length) {
			await this.app.workspace.revealLeaf(existing[0]);
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TYPE_TINE_KERNEL_LOG, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	/** 插件写盘的日志文件（内核日志流的 `log` 一路）。 */
	kernelLogPath(): string {
		return `${this.kernelDir()}/kernel-selftest.log`;
	}

	/** 读日志文件尾部若干行；移动端没有 fs 就返回空数组。 */
	readKernelLogTail(maxLines = 400): string[] {
		try {
			const req = (window as unknown as { require?: (id: string) => unknown }).require;
			if (typeof req !== "function") return [];
			const fs = req("fs") as { readFileSync?: (path: string, encoding: string) => string } | null;
			const text = fs?.readFileSync?.(this.kernelLogPath(), "utf8") ?? "";
			const lines = text.split(/\r?\n/).filter((line) => line.trim());
			return lines.slice(-Math.max(1, maxLines));
		} catch {
			return [];
		}
	}

	kernelRunning(): boolean {
		return this.kernelHost !== null;
	}

	/**
	 * 把两个独立的「全局快捷键」开关和组合键推给内核：内核在托盘窗口线程里注销旧的、
	 * 注册新的，并把「是否真的注册上」回给我们（被别的软件占用时会带回原因）。
	 * 关掉其中一项只注销这一项，另一项不受影响。
	 */
	async pushHotkeySetting(): Promise<TineHotkeyStatus | null> {
		if (!this.kernelHost) return null;
		try {
			const linkEnabled = this.settings.globalHotkeyLinkEnabled !== false;
			const linkBlockEnabled = this.settings.globalHotkeyLinkBlockEnabled !== false;
			// 直接用宿主 call：组合键写错时内核会回 ok:false + error，这里要拿到原文，
			// 不能走 kernelCall（它会把 ok:false 抛成异常）。
			const reply = await this.kernelHost.call(
				"hotkeys",
				{
					// 总闸仍保留给旧版内核：两个子开关都关时不注册任何项。
					enabled: linkEnabled || linkBlockEnabled,
					linkEnabled,
					linkBlockEnabled,
					link: this.settings.globalHotkeyLink ?? DEFAULT_GLOBAL_HOTKEY_LINK,
					linkBlock: this.settings.globalHotkeyLinkBlock ?? DEFAULT_GLOBAL_HOTKEY_LINK_BLOCK,
				},
				8000,
			);
			const status = reply as unknown as TineHotkeyStatus;
			this.hotkeyStatus = status;
			this.kernelLog(
				`hotkeys link=${status.link?.accel ?? "?"}`
					+ `(${status.link?.registered ? "ok" : status.link?.error ?? "off"})`
					+ ` block=${status.linkBlock?.accel ?? "?"}`
					+ `(${status.linkBlock?.registered ? "ok" : status.linkBlock?.error ?? "off"})`
					+ ` flags=${linkEnabled ? "1" : "0"}/${linkBlockEnabled ? "1" : "0"}`,
			);
			const problems: string[] = [];
			if (linkEnabled && status.link?.error) problems.push(`「生成文档链接文件」${status.link.error}`);
			if (linkBlockEnabled && status.linkBlock?.error) {
				problems.push(`「链接到笔记里的块」${status.linkBlock.error}`);
			}
			if (status.error) {
				problems.unshift(status.error);
			}
			if (problems.length > 0) {
				new Notice(`全局快捷键未生效：${problems.join("；")}`);
			}
			return status;
		} catch (error) {
			this.kernelLog(`push hotkeys failed ${String(error)}`);
			return null;
		}
	}

	/** 设置页开着时，热键结果变化后重画一遍，让状态行跟内核回报对齐。 */
	refreshHotkeySettings(): void {
		const setting = (this.app as unknown as {
			setting?: { pluginTabs?: Array<{ plugin?: unknown; display?: () => void }> };
		}).setting;
		for (const tab of setting?.pluginTabs ?? []) {
			if (tab.plugin === this && typeof tab.display === "function") tab.display();
		}
	}

	/**
	 * 生成交给后台服务：内核在跑就走 `linkfile.create`，和思源托盘脚本同一条路；
	 * 内核不在（移动端、还没开过 Tine）返回 false，由前端写库兜底。
	 */
	private async createBlockLinkViaKernel(
		pagePath: string,
		linkPath: string,
		title: string,
		block = "",
		blockText = "",
	): Promise<boolean> {
		if (!this.kernelHost) return false;
		try {
			const reply = await kernelCall(
				"linkfile.create",
				{
					page: pagePath,
					path: linkPath,
					title,
					block,
					text: blockText,
					record: false,
				},
				8000,
			);
			this.kernelLog(
				`linkfile.create via kernel path=${String(reply.path ?? linkPath)} created=${String(reply.created === true)} block=${block || "-"}`,
			);
			return reply.ok !== false;
		} catch (error) {
			this.kernelLog(`linkfile.create failed ${String(error)}`);
			return false;
		}
	}

	/**
	 * 把链接文件的位置写进目标页属性（`tine-link-paths`）。
	 * 目标页可能正开在 Tine 里：先 flush 它的待写正文，写完再让前端接管新头部，
	 * 否则 Tine 下一次落盘会拿旧的 frontmatter 覆盖掉这条记录。
	 */
	async recordBlockLink(pagePath: string, linkPath: string): Promise<boolean> {
		try {
			await this.editor.flush(pagePath);
		} catch {
			// 这一页没开在 Tine 里，没有待写内容。
		}
		let changed = false;
		try {
			changed = await recordBlockLinkAt(this.app, pagePath, linkPath);
		} catch (error) {
			this.kernelLog(`record block link failed page=${pagePath} link=${linkPath} ${String(error)}`);
			return false;
		}
		if (changed) await this.adoptBlockLinkProps(pagePath);
		return changed;
	}

	/** 属性被面板改过：让同路径的 Tine 页接管磁盘上的新头部。 */
	async adoptBlockLinkProps(pagePath: string): Promise<void> {
		try {
			await this.editor.adoptDiskFrontmatter(pagePath);
		} catch {
			// 页没开在 Tine 里：下次打开自然会读磁盘。
		}
	}

	/** 页面属性里的路径圆点：一次给出绝对路径与存在性。 */
	blockLinkState(paths: string[]): ReturnType<typeof blockLinkPathStates> {
		return blockLinkPathStates(
			this.app,
			(Array.isArray(paths) ? paths : []).map((path) => String(path ?? "")).filter(Boolean),
		);
	}

	/** 页面属性里的资源管理器圆点。 */
	async revealBlockLink(path: string): Promise<boolean> {
		const absolute = absoluteLinkPath(this.app, path);
		if (!absolute) return false;
		const ok = revealVaultPath(this.app, absolute);
		if (!ok) new Notice(`无法在资源管理器中打开：${absolute}`, 6000);
		return ok;
	}

	/** 页面属性里的虚拟文档树圆点；文件没了就定位它所在的文件夹。 */
	async locateBlockLink(path: string): Promise<boolean> {
		const absolute = absoluteLinkPath(this.app, path);
		if (!absolute) return false;
		const state = blockLinkPathStates(this.app, [absolute])[0];
		const target = state?.exists === false ? linkParentPath(absolute) : absolute;
		if (!target) return false;
		const host = (this.app as unknown as {
			plugins?: { plugins?: Record<string, unknown> };
		}).plugins?.plugins?.["obsidian-my-obsidian"] as
			| { locatePathInVirtualTree?: (abs: string) => Promise<boolean> }
			| undefined;
		if (typeof host?.locatePathInVirtualTree !== "function") {
			new Notice("虚拟文档树模块没有启用，无法定位", 6000);
			return false;
		}
		try {
			const ok = await host.locatePathInVirtualTree(target);
			if (!ok) new Notice(`虚拟文档树里没有这个位置：${target}`, 6000);
			return ok;
		} catch (error) {
			new Notice(`虚拟文档树定位失败：${(error as Error)?.message ?? String(error)}`, 6000);
			return false;
		}
	}

	openBlockLinkPanel(): void {
		new BlockLinkFilesModal(this.app, this).open();
	}

	/** 启动/命令入口：全库看一遍登记的链接文件还在不在。 */
	async checkBlockLinks(verbose: boolean): Promise<void> {
		let rows: ReturnType<typeof collectBlockLinkRows> = [];
		try {
			rows = collectBlockLinkRows(this.app);
		} catch (error) {
			if (verbose) new Notice(`检查失败：${(error as Error)?.message ?? String(error)}`, 5000);
			return;
		}
		const missing = rows.reduce((sum, row) => sum + row.missing, 0);
		const pages = rows.filter((row) => row.missing > 0).length;
		if (!missing) {
			if (verbose) new Notice(`块链接文件全部存在（${rows.length} 篇笔记）`, 3500);
			return;
		}
		new Notice(
			`Tine：${missing} 个块链接文件已不存在（涉及 ${pages} 篇笔记）。`
				+ "用命令「Tine：块链接文件位置管理面板」查看。",
			9000,
		);
	}

	/** 打开某篇笔记时提醒它身上已经失效的链接文件；同一批只提醒一次。 */
	async notifyMissingBlockLinks(pagePath: string): Promise<void> {
		if (!pagePath) return;
		let missing: string[] = [];
		try {
			missing = missingBlockLinksFor(this.app, pagePath);
		} catch {
			return;
		}
		if (!missing.length) {
			this.warnedBlockLinks.delete(pagePath);
			return;
		}
		const key = missing.join("|");
		if (this.warnedBlockLinks.get(pagePath) === key) return;
		this.warnedBlockLinks.set(pagePath, key);
		const names = missing.slice(0, 3).map(linkBaseName).join("、");
		new Notice(
			`这篇笔记有 ${missing.length} 个块链接文件已不存在：${names}${missing.length > 3 ? " 等" : ""}`,
			8000,
		);
	}

	/** 插件目录（绝对）与内核可执行文件位置。manifest.dir 常是相对库根的路径。 */
	private kernelDir(): string {
		const basePath = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "";
		const rawDir = this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;
		return /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(rawDir) ? rawDir : `${basePath}/${rawDir}`.replace(/\\/g, "/");
	}

	/**
	 * OS-local app-data for Tine's launch checkpoint (ADR 0070). It must be
	 * outside the graph root: a checkpoint under the vault is ignored by the
	 * store and would also sync a large opaque file through the vault.
	 */
	private kernelCacheDir(): string {
		try {
			const req = (window as unknown as { require: (id: string) => unknown }).require;
			const os = req("os") as { homedir: () => string };
			const path = req("path") as { join: (...parts: string[]) => string };
			const crypto = req("crypto") as {
				createHash: (algorithm: string) => { update: (value: string) => { digest: (encoding: string) => string } };
			};
			const process = req("process") as {
				platform: string;
				env: Record<string, string | undefined>;
			};
			const base =
				process.platform === "win32"
					? process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
					: path.join(os.homedir(), ".cache");
			const root = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? this.app.vault.getName();
			const vaultKey = crypto
				.createHash("sha256")
				.update(root.replace(/\\/g, "/").toLowerCase())
				.digest("hex")
				.slice(0, 16);
			return path.join(base, "obsidian-my-obsidian", "tine-kernel", vaultKey);
		} catch {
			return "";
		}
	}

	private kernelLog(line: string): void {
		// CDP 覆写 console 抓不到插件包内日志，Notice 也读不到，留一份可判定的落盘证据。
		try {
			const fs = (window as unknown as { require: (id: string) => { appendFileSync: (p: string, d: string) => void } }).require("fs");
			fs.appendFileSync(`${this.kernelDir()}/kernel-selftest.log`, `${new Date().toISOString()} ${line}\n`);
		} catch {
			/* 落盘失败不影响内核本身 */
		}
	}

	/** Drop Tine's launch checkpoint only when the kernel binary changed.
	 *  The manifest version is deliberately not part of the stamp: a JS-only
	 *  plugin update must not throw away the expensive graph checkpoint. */
	private invalidateKernelCacheOnBinaryChange(): void {
		try {
			const req = (window as unknown as { require: (id: string) => unknown }).require;
			const fs = req("fs") as {
				existsSync: (p: string) => boolean;
				readFileSync: (p: string, encoding: string) => string;
				writeFileSync: (p: string, data: string) => void;
				unlinkSync: (p: string) => void;
				mkdirSync: (p: string, opts: { recursive: boolean }) => void;
				statSync: (p: string) => { size: number; mtimeMs: number };
			};
			const path = req("path") as { join: (...parts: string[]) => string };
			const dir = this.kernelCacheDir();
			if (!dir) return;
			const binary = `${this.kernelDir()}/tine-kernel.exe`;
			const stat = fs.statSync(binary);
			const stamp = `${stat.size}:${Math.round(stat.mtimeMs)}`;
			const stampFile = path.join(dir, "kernel-stamp.txt");
			let previous = "";
			try {
				previous = fs.readFileSync(stampFile, "utf8");
			} catch {
				/* first run for this cache dir */
			}
			if (previous === stamp) return;
			// Migrate the old `<manifest.version>:<size>:<mtime>` stamp without
			// discarding a checkpoint that was already built by this binary.
			if (previous.endsWith(`:${stamp}`)) {
				fs.writeFileSync(stampFile, stamp);
				return;
			}
			try {
				fs.unlinkSync(path.join(dir, "launch-checkpoint.bin"));
			} catch {
				/* absent checkpoint is fine */
			}
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(stampFile, stamp);
		} catch {
			/* non-Node runtimes keep their own cache */
		}
	}

	/**
	 * 常驻内核：整个插件生命周期只拉起一个进程，图就活在这个进程里，
	 * 之后换页、重开标签都不再重建图。失败不缓存，下次调用会重试。
	 */
	async ensureKernel(): Promise<TineKernel> {
		if (this.kernelHost) return this.kernelHost;
		if (this.kernelOpening) return this.kernelOpening;
		this.invalidateKernelCacheOnBinaryChange();
		const binary = `${this.kernelDir()}/tine-kernel.exe`;
		const vaultRoot = ((this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "").replace(/\\/g, "/");
		const dbPath = resolveTineIndexDb(this.app);
		this.kernelOpening = (async () => {
			const kernel = new TineKernel(binary, { dbPath, vault: vaultRoot, tray: Platform.isDesktopApp });
			const started = await kernel.start();
			kernel.onEvent(emitKernelEvent);
			this.kernelLog(`start=${String(started)} binary=${binary} db=${dbPath ?? "-"}`);
			if (!started) throw new Error(kernel.stderr || "内核进程未启动");
			// 协议探针：HTTP 面复用索引内核时也返回 protocol:1；旧版本 exe 会缺
			// `tine.` op，必须在这里停住而不是等 open 静默失败。
			const ping = await kernel.call("ping", {}, 15_000);
			if (ping?.protocol !== 1) {
				kernel.stop();
				throw new Error("内核协议不匹配：请重新部署 tine-kernel.exe");
			}
			const appData = `${this.kernelDir()}/kernel-data`;
			const opened = await kernel.call(
				"open",
				{ vault: vaultRoot, appData, cacheDir: this.kernelCacheDir() },
				60_000,
			);
			if (!opened.ok) {
				kernel.stop();
				throw new Error(String(opened.error ?? "open failed"));
			}
			this.kernelLog(
				`open=${String(opened.ms)}ms build=${String(opened.warmMs)}ms checkpoint=${String(opened.checkpoint === true)} 常驻 transport=${String(ping.transport ?? "http")}`,
			);
			// Open returns as soon as the store is up; finish the launch diff
			// in the background so the first page click does not pay it.
			void kernel
				.call("warm", {}, 60_000)
				.then((warmed) =>
					this.kernelLog(`warm=${String(warmed.ms)}ms ok=${String(warmed.ok === true)}`),
				)
				.catch((error: unknown) => this.kernelLog(`warm failed ${String(error)}`));
			this.kernelHost = kernel;
			void this.pushHotkeySetting();
			void this.applyDefaultJournalFormat(kernel).catch((error: unknown) =>
				this.kernelLog(`apply journal format failed ${String(error)}`),
			);
			return kernel;
		})();
		try {
			return await this.kernelOpening;
		} finally {
			this.kernelOpening = null;
		}
	}

	/** 通过注册表读一页：验证 bridge 将要走的同一条通路。 */
	async kernelPageProbe(): Promise<void> {
		const active = this.app.workspace.getActiveFile();
		const name = active ? active.basename : "vault-note";
		try {
			const started = Date.now();
			const reply = await kernelCall("page", { name, kind: "page" });
			const json = reply.json as { blocks?: unknown[] } | undefined;
			this.kernelLog(
				`page name=${name} found=${String(reply.found)} blocks=${String(json?.blocks?.length ?? -1)} ${Date.now() - started}ms`,
			);
			new Notice(`内核读页：${name} blocks=${String(json?.blocks?.length ?? -1)}`, 6000);
		} catch (error) {
			this.kernelLog(`page FAILED ${(error as Error)?.message ?? String(error)}`);
		}
	}

	/** 内核图自证：打开的根路径 + 反链条数，用来核对是否读到了同一个库。 */
	async kernelGraphProbe(): Promise<void> {
		const active = this.app.workspace.getActiveFile();
		const name = active ? active.basename : "vault-note";
		try {
			const meta = await kernelCall("meta", {});
			const backlinks = await kernelCall("backlinks", { name });
			const groups = Array.isArray(backlinks.json) ? (backlinks.json as unknown[]).length : -1;
			this.kernelLog(
				`graph root=${String(meta.root)} backlinks(${name})=${String(groups)}`,
			);
			new Notice(`内核库 ${String(meta.root)}｜${name} 反链 ${String(groups)} 组`, 8000);
		} catch (error) {
			this.kernelLog(`graph FAILED ${(error as Error)?.message ?? String(error)}`);
		}
	}

	/** Rust 内核自检：复用常驻进程，只取页面清单，报耗时与规模。 */	async kernelSelfTest(): Promise<void> {
		try {
			const kernel = await this.ensureKernel();
			const inventory = await kernel.call("inventory", {}, 60_000);
			this.kernelLog(`selftest bytes=${String(inventory.bytes)} stderr=${kernel.stderr}`);
			new Notice(`Rust 内核（常驻）：清单 ${String(inventory.bytes)} 字节`, 6000);
		} catch (error) {
			this.kernelLog(`FAILED ${(error as Error)?.message ?? String(error)}`);
			new Notice(`Rust 内核自检失败：${(error as Error)?.message ?? String(error)}`, 8000);
		}
	}

	/**
	 * 在右侧栏打开 Obsidian 自己的「笔记属性」视图（核心 `file-properties`）。
	 * 它和 Tine 读写同一份 YAML frontmatter，是真正的原生属性面板，不是另做一套 UI。
	 */
	async openPropertiesPanel(path: string): Promise<void> {
		if (!path) return;
		// 手动保存模式：属性面板读盘，先把这篇 Tine 里未落盘的编辑写出去。
		if (this.editor.isDirty(path) && !(await this.editor.saveAll())) {
			new Notice("Tine 保存未完成，暂不能打开属性面板；请先处理冲突。");
			return;
		}
		let leaf = this.propertiesLeaf;
		if (!leaf || leaf.view?.getViewType() !== "file-properties") {
			leaf = this.app.workspace.getLeavesOfType("file-properties")[0] ?? null;
		}
		leaf ??= this.app.workspace.getRightLeaf(true);
		if (!leaf) {
			new Notice("无法打开笔记属性：右侧栏没有可用的标签页。");
			return;
		}
		this.propertiesLeaf = leaf;
		try {
			await this.showPropertiesIn(leaf, path);
		} catch (error) {
			console.warn("Tine outline: could not open the properties panel", error);
			new Notice("无法打开笔记属性面板：请确认 Obsidian 的「属性」核心插件已启用。");
			return;
		}
		await this.app.workspace.revealLeaf(leaf);
		// 右侧栏折叠时 setViewState 只把视图挂进叶子、不展开侧栏，和 file-props
		// 模块的处理一致：兜底显式 toggle 一次。
		const root = leaf.getRoot() as unknown as { collapsed?: boolean; toggle?: () => void };
		if (root?.collapsed && typeof root.toggle === "function") root.toggle();
	}

	/**
	 * 让一个已经打开的原生属性视图改看 `path`，且不改变当前活动笔记。
	 *
	 * `file-properties` 继承 `FileView`，但 `FileView` 子类会把 `state.file`
	 * 覆盖成 `workspace.getActiveFile()`；直接调用 `FileView` 基类才能让侧栏
	 * 跟随 Tine 当前页，而不是跟随用户点开的那个侧栏标签。
	 */
	async showPropertiesIn(leaf: WorkspaceLeaf, path: string): Promise<void> {
		if (!leaf.view || leaf.view.getViewType() !== "file-properties") {
			await leaf.setViewState({ type: "file-properties", state: { file: path } });
			return;
		}
		const base = FileView.prototype.setState as unknown as (
			this: FileView,
			state: { file: string },
			result: Record<string, unknown>,
		) => Promise<void>;
		await base.call(leaf.view as FileView, { file: path }, {});
	}

	/** Tine 当前页切换后，让由它打开的属性侧栏跟着换文件。 */
	followPropertiesPanel(path: string): void {
		const leaf = this.propertiesLeaf;
		if (!leaf || !leaf.view || leaf.view.getViewType() !== "file-properties") return;
		const current = (leaf.getViewState().state as { file?: string } | undefined)?.file;
		if (current === path) return;
		void this.showPropertiesIn(leaf, path).catch((error) => {
			console.warn("Tine outline: properties panel did not follow the page", error);
		});
	}

	/** Leave Tine for the note's normal editor, without the routing bouncing it back. */
	async reopenAsMarkdown(path: string): Promise<void> {
		let target: WorkspaceLeaf | null = null;
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE)) {
			const state = leaf.view.getState() as { file?: string };
			if (state.file === path) {
				target = leaf;
				break;
			}
		}
		// 手动保存模式：切回原生编辑器前先落盘，别让新编辑器读到旧内容。
		if (this.editor.isDirty(path) && !(await this.editor.saveAll())) {
			new Notice("Tine 保存未完成，无法安全切回 Obsidian 编辑器；请先处理冲突。");
			return;
		}
		target ??= this.app.workspace.getLeaf(false);
		this.skipNext.add(target);
		this.switchingEditor.add(target);
		try {
			await target.setViewState({ type: "markdown", state: { file: path } });
		} finally {
			this.switchingEditor.delete(target);
		}
	}

	/** One open that must not be routed to Tine (used by the view's own switch). */
	bypassOnce(leaf: WorkspaceLeaf): void {
		this.skipNext.add(leaf);
	}

	// ------------------------------------------------------------ routing

	/**
	 * Wrap `WorkspaceLeaf.setViewState` so a `markdown` open for a page that
	 * opts in becomes a Tine open. This is the same hook the block editor uses;
	 * installed last, it decides first, so an explicit `editor: logseq|native`
	 * here still falls through to the other module's rules.
	 */
	private patchSetViewState(): void {
		const proto = WorkspaceLeaf.prototype as unknown as {
			setViewState: WorkspaceLeaf["setViewState"];
		};
		this.originalSetViewState = proto.setViewState;
		this.routing = true;
		const plugin = this;
		proto.setViewState = async function patchedSetViewState(
			this: WorkspaceLeaf,
			state: ViewState,
			eState?: unknown,
		): Promise<void> {
			const original = plugin.originalSetViewState;
			if (!original) return;
			if (plugin.skipNext.has(this)) {
				plugin.skipNext.delete(this);
				return original.call(this, state, eState);
			}
			// A tab opened from an absolute `file:` URL must be brought back to
			// the vault path before the vault can resolve it (and before Tine's
			// folder rules can see which note it is).
			const rawPath =
				state?.type === "markdown"
					? (state.state as { file?: string } | undefined)?.file
					: undefined;
			const path = rawPath ? plugin.normalizeInputPath(rawPath) : undefined;
			const effective =
				path && path !== rawPath
					? {
							...state,
							state: { ...(state.state as Record<string, unknown>), file: path },
						}
					: state;
			if (plugin.routing && path && isMainRegion(this)) {
				// 用户刚关掉这个 Tine 标签页时，Obsidian 可能在本轮 layout
				// 回调里又把同一篇笔记按 markdown 打开。此时不要再转成 Tine，
				// 否则看起来就是「关掉后自动再开一个、而且一直关不掉」。
				if (plugin.isTineCloseCoolingDown(path)) {
					plugin.kernelLog(`routing suppressed after tine close path=${path}`);
					return original.call(this, effective, eState);
				}
				const file = plugin.app.vault.getAbstractFileByPath(path);
				if (file instanceof TFile && MARKDOWN.test(file.path)) {
					if (await plugin.routesToTine(file)) {
						return original.call(
							this,
							{
								...effective,
								type: VIEW_TYPE_TINE_OUTLINE,
								state: { file: file.path },
							},
							eState,
						);
					}
				}
			}
			return original.call(this, effective, eState);
		};
	}

	/**
	 * Obsidian's link resolver treats `sourcePath` as a vault path. When a
	 * note lives in a tab opened with `file:E:/...`, the property panel passes
	 * that absolute URL as the source, resolution fails, and Obsidian shows
	 * “file or folder does not exist” for a link whose file is right there.
	 * Normalizing both arguments here keeps the rest of Obsidian's link logic
	 * (subpaths, aliases, new-tab options) exactly as it was.
	 */
	private patchOpenLinkText(): void {
		const proto = Workspace.prototype as unknown as {
			openLinkText: Workspace["openLinkText"];
		};
		this.originalOpenLinkText = proto.openLinkText;
		const plugin = this;
		proto.openLinkText = async function patchedOpenLinkText(
			this: Workspace,
			linktext: string,
			sourcePath: string,
			newLeaf?: PaneType | boolean,
			openViewState?: OpenViewState,
		): Promise<void> {
			const original = plugin.originalOpenLinkText;
			if (!original || !plugin.routing) {
				if (!original) return;
				return original.call(this, linktext, sourcePath, newLeaf, openViewState);
			}
			const source = typeof sourcePath === "string"
				? plugin.normalizeInputPath(sourcePath)
				: sourcePath;
			const link = typeof linktext === "string"
				? plugin.normalizeInputLink(linktext)
				: linktext;
			return original.call(this, link, source, newLeaf, openViewState);
		};
	}

	/** 页面属性（仅 YAML 缓存）是否显式把该文件交给 Tine；用于 Git 事件的快速过滤。 */
	private isPagePropTineFile(file: TFile): boolean {
		try {
			const frontmatter = this.app.metadataCache.getCache(file.path)?.frontmatter as
				| Record<string, unknown>
				| undefined;
			return editorChoiceFromProps(frontmatter) === "tine";
		} catch {
			return false;
		}
	}

	/** Page property first (most specific), then the folder list. */
	private async routesToTine(file: TFile): Promise<boolean> {
		// 属性面板刚保存时 metadataCache 可能还拿着旧值；以磁盘为准，
		// 否则「改成 tine 后立刻重开」会被旧 native 值挡回 Markdown。
		const fromDisk = await this.diskEditorChoice(file);
		if (fromDisk) return fromDisk === "tine";
		const frontmatter = this.app.metadataCache.getCache(file.path)?.frontmatter as
			| Record<string, unknown>
			| undefined;
		const fromFrontmatter = editorChoiceFromProps(frontmatter);
		if (fromFrontmatter) return fromFrontmatter === "tine";
		const fromPage = await this.pageEditorChoice(file);
		if (fromPage) return fromPage === "tine";
		return inFolders(file.path, this.settings.folders);
	}

	/** Whether a Markdown file opts into Tine (page property or folder rule).
	 * Other modules route through this instead of bypassing Tine's open patch. */
	async routesFileToTine(file: TFile): Promise<boolean> {
		return this.routesToTine(file);
	}

	/**
	 * 属性面板保存 `editor` 后自动换编辑器：文件已经开着时只替换当前
	 * 标签页的视图，不关闭再重开，也不把正文重新序列化一遍。
	 */
	private scheduleEditorRouteSync(file: TFile): void {
		if (!this.routing || !MARKDOWN.test(file.path)) return;
		// 同步/批量写盘时会有成百上千个 modify；只对此刻真开着的标签页做切换。
		if (!this.hasOpenViewFor(file.path)) return;
		const previous = this.editorSwitchTimers.get(file.path);
		if (previous !== undefined) window.clearTimeout(previous);
		const timer = window.setTimeout(() => {
			this.editorSwitchTimers.delete(file.path);
			if (this.editor.isOwnWrite(file.path)) return;
			void this.syncEditorRoute(file).catch((error: unknown) =>
				this.kernelLog(`editor route sync failed path=${file.path} ${String(error)}`),
			);
		}, 300);
		this.editorSwitchTimers.set(file.path, timer);
	}

	private async syncEditorRoute(file: TFile): Promise<void> {
		if (!this.routing) return;
		const choice = await this.diskEditorChoice(file);
		const wantTine = choice ? choice === "tine" : await this.routesToTine(file);
		if (wantTine) {
			for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
				if (!isMainRegion(leaf) || this.leafFilePath(leaf) !== file.path) continue;
				// MarkdownView.save 把编辑器里还没落到磁盘的正文先写完，避免
				// 换视图时丢掉用户刚敲的内容。
				const view = leaf.view as unknown as { save?: () => Promise<void> };
				try {
					await view.save?.();
				} catch {
					/* 保存失败仍切换，至少 Tine 会按磁盘现存内容打开 */
				}
				await leaf.setViewState({
					type: VIEW_TYPE_TINE_OUTLINE,
					state: { file: file.path },
				});
				this.kernelLog(`editor switched to tine path=${file.path}`);
			}
			return;
		}
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE)) {
			if (!isMainRegion(leaf) || this.leafFilePath(leaf) !== file.path) continue;
			// Tine 里可能还有没提交的正文；先 flush，再交给原生编辑器。
			await this.editor.flush(file.path).catch(() => false);
			this.skipNext.add(leaf);
			this.switchingEditor.add(leaf);
			try {
				await leaf.setViewState({ type: "markdown", state: { file: file.path } });
			} finally {
				this.switchingEditor.delete(leaf);
			}
			this.kernelLog(`editor switched to markdown path=${file.path}`);
		}
	}

	private leafFilePath(leaf: WorkspaceLeaf): string {
		const raw = (leaf.getViewState().state as { file?: string } | undefined)?.file;
		return raw ? this.normalizeTinePath(raw) : "";
	}

	private hasOpenViewFor(path: string): boolean {
		const types = ["markdown", VIEW_TYPE_TINE_OUTLINE];
		for (const type of types) {
			for (const leaf of this.app.workspace.getLeavesOfType(type)) {
				if (isMainRegion(leaf) && this.leafFilePath(leaf) === path) return true;
			}
		}
		return false;
	}

	/** Read the `editor` property from disk, not the metadata cache that may
	 *  still hold the value from before the property panel's write landed. */
	private async diskEditorChoice(file: TFile): Promise<EditorChoice> {
		try {
			const text = await this.app.vault.cachedRead(file);
			const parts = splitFrontmatter(text);
			if (parts.yaml) {
				const parsed = parseYaml(parts.yaml) as Record<string, unknown> | null;
				const choice = editorChoiceFromProps(parsed);
				if (choice) return choice;
			}
			return editorChoiceFromPageText(text);
		} catch {
			return null;
		}
	}

	/** Logseq-style `editor::` property block at the top of the file (mtime-cached). */
	private async pageEditorChoice(file: TFile): Promise<EditorChoice> {
		const cached = this.pageChoice.get(file.path);
		if (cached && cached.mtime === file.stat.mtime) return cached.choice;
		let choice: EditorChoice = null;
		try {
			choice = editorChoiceFromPageText(await this.app.vault.cachedRead(file));
		} catch {
			choice = null;
		}
		this.pageChoice.set(file.path, { mtime: file.stat.mtime, choice });
		return choice;
	}

	private async convertOpenMarkdownLeaves(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const state = leaf.getViewState();
			const rawPath = (state.state as { file?: string } | undefined)?.file;
			if (!rawPath || !isMainRegion(leaf)) continue;
			const path = this.normalizeInputPath(rawPath);
			if (path !== rawPath) {
				await leaf.setViewState({
					...state,
					state: { ...(state.state as Record<string, unknown>), file: path },
				});
			}
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile) || !MARKDOWN.test(file.path)) continue;
			if (!(await this.routesToTine(file))) continue;
			await leaf.setViewState({
				...state,
				type: VIEW_TYPE_TINE_OUTLINE,
				state: { file: file.path },
			});
		}
	}
}

/**
 * Only the tab area converts. A sidebar leaf still being laid out has no
 * region yet, so an unattached leaf is allowed through rather than silently
 * losing its routing.
 */
function isMainRegion(leaf: WorkspaceLeaf): boolean {
	const el = leaf.containerEl;
	if (!el || !el.isConnected) return true;
	return !!el.closest(".mod-root");
}
