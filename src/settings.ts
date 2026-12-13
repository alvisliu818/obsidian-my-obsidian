/**
 * The merged plugin's own settings: which sub-features are on, plus each
 * sub-feature's private data.
 *
 * Every module keeps reading and writing `this.loadData()` / `this.saveData()`
 * exactly as it did as a standalone plugin — the host patches those two methods
 * so a module only ever sees its own slice. That is what lets four plugins,
 * each with its own settings shape, share one data.json without any of them
 * having to know they were merged.
 */
import type { App, PluginManifest } from "obsidian";
import { Notice, Platform, PluginSettingTab, Setting as SettingCtor, setIcon } from "obsidian";
import { DEFAULT_CODE_EXTENSIONS } from "./codeFileView";
import { resolveModuleGroups, type ResolvedModuleGroup } from "./moduleGroups";
import { setTitlebarMenuSuppressed } from "./windowFrame";
import {
	setMenuFollowMouseScroll,
	setRibbonFollowMouseScroll,
	setSidebarClickKeepScroll,
} from "./menuScroll";

export interface ModuleState {
	/** Master switch. Off = the module is never loaded at all. */
	enabled: boolean;
	/** The module's own settings blob (what it thinks is its whole data.json). */
	data: unknown;
}

/** 「脚本命令」右键子菜单默认读取的库内目录（相对库根）。 */
export const DEFAULT_SCRIPT_MENU_FOLDER = "scripts/obsidian";

export interface MyObsidianSettings {
	modules: Record<string, ModuleState>;
	/** 宿主自己的代码文件视图接管哪些扩展名（Markdown 永远不在其中） */
	codeFileExtensions?: string[];
	/** 「脚本命令」右键子菜单读取的目录（相对库根）。空 = 默认 scripts/obsidian。 */
	scriptMenuFolder?: string;
	/** true = 接管无边框窗口顶栏的标签条空白区:右键弹「最小化/还原/关闭」
	 *  Obsidian 简版菜单;false/缺省 = 完全放手,原生完整系统菜单与拖窗照旧
	 *  （主窗口 drag 区自带,无需代码）。用户 2026-11-21 终版定案。 */
	suppressTitlebarMenu?: boolean;
	/** 全局代理地址（http/https/socks5；空 = 直连）。宿主级配置——经 startModule
	 *  注入的 hostServices.getProxy() 提供给需要联网的模块（2026-11-23：
	 *  Plugin Community 的克隆走它），实时读取改动即时生效。 */
	proxy?: string;
	/** 长右键菜单是否跟随光标自动滚动（2026-12-03 从 Virtual Tree 提升为
	 *  宿主级设置）。true = 跟随；false/缺省 = 只走滚轮，菜单滚动条隐藏。 */
	menuFollowMouseScroll?: boolean;
	/** 左右两侧 Ribbon 图标列表是否跟随光标自动滚动（2026-12-06 恢复独立
	 *  开关）。false/缺省 = 不跟随；true = 光标 Y 位置映射为列表滚动位置。 */
	ribbonFollowMouseScroll?: boolean;
	/** 点击左右侧栏顶部标签或 Ribbon 图标后是否保持滚动位置（2026-12-04
	 *  用户澄清：不要 Ribbon 跟随光标，点击图标不要自己滚到最前）。
	 *  true/缺省 = 点击不滚动；false = Obsidian 原生会把点中的元素滚进可视区。 */
	sidebarClickKeepScroll?: boolean;
}

/** Catalogue of what can be switched on. Order = the order shown in settings. */
export interface ModuleDescriptor {
	/** Our own id (the key in settings.modules). */
	id: string;
	/** Shown as this module's settings-section name. */
	name: string;
	summary: string;
	/** Desktop-only modules are refused when Obsidian has no Node/electron. */
	desktopOnly: boolean;
	/**
	 * Boot this module after another one, without changing the settings order.
	 * Used where two modules patch the same Obsidian method and the later
	 * wrapper has to see the earlier module's result.
	 */
	bootAfter?: string;
	/**
	 * Boot this module before another one, without changing the settings order.
	 * Used when two modules claim the same file extensions: Obsidian's
	 * `registerExtensions` is first-claimant-wins, so the editor that should
	 * own e.g. `.docx` has to boot before the read-only previewer.
	 */
	bootBefore?: string;
	/**
	 * Enabling this module cannot take effect by a live reload, because its
	 * extensions/views are already held by a module that booted earlier. The
	 * toggle saves the state and asks for a restart instead of reporting a
	 * half-working module.
	 */
	restartOnEnable?: boolean;
	/**
	 * Per-module manifest overrides, merged over the host's manifest before
	 * the copy is handed to the instance.
	 *
	 * 单一插件 id 策略下只允许 `version` 这类语义字段：一些模块的内部逻辑
	 * 读 `manifest.version` 做版本门禁/迁移（vault-explorer 的迁移链、
	 * terminal 的版本显示），须保持上游值；宿主自己的 0.1.0 会把它们带偏。
	 * `id` 覆盖已随插件表别名机制移除（2026-11-03）；`dir` 永远不许覆盖
	 * （sidecar 路径落在真插件目录）；`name` 总是取自 descriptor。
	 */
	manifest?: Partial<PluginManifest>;
	/**
	 * 一次性设置迁移来源：曾作为独立插件装在库里的 id。模块数据片为空且
	 * `<configDir>/plugins/<该id>/data.json` 存在时，宿主在 loadSettings 阶段
	 * 把它读进数据片——合并版首次启动即继承原独立版的设置（只做一次：
	 * 导入后写回 data.json，此后以数据片为准）。
	 */
	migrateFrom?: string;
	/**
	 * 兼容别名：上游插件 id（可多个）。模块启动后由宿主在
	 * `app.plugins.plugins` 上挂只读 getter，指向本模块实例；外部插件和用户
	 * 脚本继续按 `app.plugins.plugins["obsidian-tasks-plugin"]` 等旧路径查找。
	 * 独立版仍启用时键已存在，不覆盖。
	 */
	compatIds?: string[];
	/**
	 * 若该 id 的独立插件仍在库的启用列表里，本模块本次不启动。
	 *
	 * 少数插件（Templater、Dataview 的完整版等）在独立版与合并版同时 onload
	 * 时会重复注册命令/文件创建监听，甚至让模板被执行两次。宿主给这类模块
	 * 一个让位开关：独立版还开着就跳过合并版，等用户停用独立版并重启后再由
	 * 合并版接管；不做自动停用用户插件这种破坏性动作。
	 */
	skipWhenPluginEnabled?: string;
	/**
	 * 内层子插件实例会注册的设置 tab id 清单（如 momentum 的 WorkLife 报
	 * worklife-calendar）。垫片按此截获这类 tab 进「其他」区，避免它们
	 * 在设置侧栏单独成栏。
	 */
	internalTabIds?: string[];
	/**
	 * 随本模块一并启停的伴生子插件（2026-11-21 momentum 并入 life）：宿主在
	 * 启动本模块后立即启动它，数据片嵌在本模块 data 的以 id 为键的子对象里
	 * （迁移自旧的独立 modules.<id> 片），设置 tab 截进 capturedTabs 的
	 * <id> 键——设置列表不再单独成行，入口走 subPages。
	 */
	companion?: { id: string; cls: new (app: App, manifest: unknown) => SubPluginLike; name: string };
	/**
	 * 本模块设置页之外的附属设置页（如并入 life 的 momentum）：模块行上多画
	 * 一个齿轮直达 capturedTabs.get(id)，设置搜索也把这些页爬进索引。
	 */
	subPages?: Array<{ id: string; name: string }>;
	/** The module's own Plugin class, imported from modules/<id>/src/main. */
	cls: new (app: App, manifest: unknown) => SubPluginLike;
}

/**
 * What the host needs from a sub-plugin: the lifecycle hooks, plus the two
 * data methods it shadows with per-module slices.
 */
export interface SubPluginLike {
	onload(): Promise<void> | void;
	onunload?(): void;
	loadData?(): Promise<unknown>;
	saveData?(data: unknown): Promise<void>;
}

/**
 * 宿主注入到每个模块实例的全局服务（startModule 装配，2026-11-23）。
 * 模块经 inst.hostServices 读取宿主级设置——实时 getter，改动即时生效。
 */
export interface HostServices {
	/** 宿主设置里的全局代理（http/https/socks5，空 = 直连） */
	getProxy(): string;
	/** 宿主设置里的「菜单跟随鼠标滚动」（实时读取；不含 Ribbon 开关） */
	getMenuFollowMouseScroll(): boolean;
}

export const DEFAULT_SETTINGS: MyObsidianSettings = { modules: {}, codeFileExtensions: [], scriptMenuFolder: DEFAULT_SCRIPT_MENU_FOLDER, suppressTitlebarMenu: false, proxy: "", menuFollowMouseScroll: false, ribbonFollowMouseScroll: false, sidebarClickKeepScroll: true };

export function defaultModuleState(desktopOnly: boolean): ModuleState {
	return { enabled: !desktopOnly || isDesktopApp(), data: {} };
}

function isDesktopApp(): boolean {
	return typeof window !== "undefined" && !!(window as unknown as { require?: unknown }).require;
}

/** 设置搜索索引条目(节点为活体,搬移后控件可用)。 */
interface SettingSearchEntry {
	moduleId: string;
	moduleLabel: string;
	name: string;
	desc: string;
	node: HTMLElement;
}

type CrawlableTab = {
	containerEl: HTMLElement;
	display(): void;
	onLoad?(): unknown;
	__myLoaded?: boolean;
	update?(): unknown;
	renderTab?(): unknown;
};

export class MyObsidianSettingTab extends PluginSettingTab {
	private readonly host: {
		settings: MyObsidianSettings;
		descriptors: ModuleDescriptor[];
		save(): Promise<void>;
		reload(id: string): Promise<void>;
		capturedTabs: Map<string, unknown>;
	};

	/**
	 * 设置搜索(用户 2026-11-20:插件支持搜索设置,能在搜索出的设置里直接改设置)。
	 *
	 * 索引 = 离散爬取全部模块设置页:对每个 captured tab 走模块二级页同款
	 * 渲染配方(containerEl 迁入分离容器 + update/renderTab 或 display),
	 * 收集 .setting-item 的名字/描述与**节点本体**。结果列表直接把真实节点
	 * 搬进去(appendChild 移动,监听器全保留)——开关/输入框在结果里就是活的,
	 * 改动经模块自己的 onChange 落库,完全满足「直接改」;之后打开该模块页时
	 * update()/renderTab() 会重建全新节点,自愈。
	 */
	private searchEntries: SettingSearchEntry[] | null = null;

	/**
	 * 上一次搜索词(仅内存,不落盘):点结果里的齿轮进模块二级页再返回时,
	 * closePage 出栈后框架重放本 tab 的 display()(obsidian.asar 逆向:栈空走
	 * activeTab.renderTab(),legacy tab 的 settingItems 恒空 → this.display()),
	 * 输入框与结果区都是全新节点——靠它回填并自动恢复结果。
	 */
	private lastQuery = "";

	constructor(
		app: App,
		plugin: unknown,
		host: {
			settings: MyObsidianSettings;
			descriptors: ModuleDescriptor[];
			save(): Promise<void>;
			reload(id: string): Promise<void>;
			/** 模块自己的设置页（addSettingTab 截获物），键 = 模块 id。 */
			capturedTabs: Map<string, unknown>;
		},
	) {
		super(app, plugin as never);
		this.host = host;
	}

	/**
	 * 模块设置二级页（用户拍板的形态：不内嵌展开，点开进下一页）。
	 *
	 * 形状逆向自 Obsidian 1.15 app.js 的 page 基类（aT）与 openPage 契约：
	 * rootEl = div.setting-page.vertical-tab-content，其下 titlebarEl =
	 * div.setting-page-titlebar（框架塞返回键与标题）、containerEl =
	 * div.setting-page-content。openPage 负责把 rootEl 挂进设置容器并做
	 * 滑入动画（旧页自动 detach），closePage 滑出并回渲染宿主页；但
	 * clearPageStack（切换 tab 时）只调 page.hide() 不摘 DOM——hide 里延迟
	 * detach 兜底，避免残页叠在宿主页上。
	 *
	 * 页内容渲染复用 1.15 配方：模块 tab 的 display() 在 1.15 已成空壳
	 * （displayLegacy 只 beginRenderCycle + empty），真实渲染 = update() 从
	 * getSettingDefinitions() 填 settingItems + renderTab() 铺 DOM；1.14 及
	 * 更早没有 openPage，走到这里直接提示（Obsidian 自动升级，1.14 分支
	 * 不再维护）。
	 */
	private modulePage: {
		title: string;
		rootEl: HTMLElement;
		titlebarEl: HTMLElement;
		containerEl: HTMLElement;
		display(): void;
		hide(): void;
	} | null = null;

	private modulePageTab: {
		containerEl: HTMLElement;
		display(): void;
		hide?(): void;
		update?(): unknown;
		renderTab?(): unknown;
	} | null = null;

	/** 待执行的延迟 detach 定时器（hide 挂、openModulePage 取消——防单例 rootEl 复用竞态）。 */
	private modulePageDetachTimer: number | null = null;

	/** 正在跑「本页渲染」：update() 的补渲染钩子据此防重入（见 ensureTabAutoRefresh）。 */
	private renderingTab = false;

	private openModulePage(moduleId: string, moduleName: string): void {
		const tab = this.host.capturedTabs.get(moduleId) as
			| {
					containerEl: HTMLElement;
					display(): void;
					hide?(): void;
					update?(): unknown;
					renderTab?(): unknown;
			  }
			| undefined;
		if (!tab) {
			new Notice(`「${moduleName}」暂无设置页（模块可能尚未启动）`);
			return;
		}
		this.openTabPage(tab, moduleName);
	}

	/**
	 * 打开一个设置二级页。模块页和模块组页共用这套栈管理/挂载确认逻辑；
	 * `tab` 只要求一个 containerEl + display()，模块组页因此不用伪装成
	 * 一个真正的模块设置 tab。
	 */
	private openTabPage(
		tab: {
			containerEl: HTMLElement;
			display(): void;
			hide?(): void;
			update?(): unknown;
			renderTab?(): unknown;
		},
		pageName: string,
	): void {
		const api = this.app.setting as unknown as {
			openPage?(page: unknown): void;
			closePage?(): void;
			pageStack?: Array<unknown>;
		};
		if (typeof api.openPage !== "function") {
			new Notice("当前 Obsidian 版本不支持设置二级页（需要 1.15+）");
			return;
		}

		/*
		 * 每次进模块都重建二级页（用户实报「点开一次、返回后点不开」的根治）：
		 * 之前复用单例 modulePage，页面从栈里弹出后 rootEl 会留在旧设置容器的
		 * 动画层里；框架的 page 对象又按声明式定义复用，第二次 openPage
		 * 可能把 rootEl 挂回一个已经脱离文档的容器，表现就是点了齿轮/设置项没
		 * 反应。重建 rootEl 让每次进入都是干净的 DOM 与 pageStack 状态；模块
		 * tab 的 containerEl 随后被搬进新 rootEl，模块状态本身不丢。
		 */
		if (this.modulePage) {
			this.cancelModulePageDetach();
			const isModulePageInStack = (): boolean =>
				(api.pageStack ?? []).some(
					(e) => e === this.modulePage || (e as { page?: unknown })?.page === this.modulePage,
				);
			// 二级页可能还压在模块页上面（例如从模块内又打开了 Obsidian 的
			// 其它页）；逐层弹出，最多 8 层，避免异常栈把设置页卡死。
			for (let guard = 0; isModulePageInStack() && guard < 8; guard++) {
				api.closePage?.();
			}
			this.cancelModulePageDetach();
			this.disposeModulePage();
		}

		this.modulePage = this.buildModulePage();
		this.modulePageTab = tab;
		this.modulePage.title = `${pageName} 设置`;
		try {
			api.openPage(this.modulePage);
		} catch {
			// 重复 push 被核心拒绝（栈状态与我们的判断不一致）时：先出栈再试一次
			api.closePage?.();
			api.openPage(this.modulePage);
		}
		// 挂载确认：openPage 返回后 rootEl 应已入 DOM。没入（核心吞了 push）=
		// 用户看到的「打不开」——出栈重试一次。
		if (!this.modulePage.rootEl.isConnected) {
			api.closePage?.();
			api.openPage(this.modulePage);
			if (!this.modulePage.rootEl.isConnected) {
				new Notice(`「${pageName}」设置页打开失败，请重试`);
			}
		}
	}

	private buildModulePage(): {
		title: string;
		rootEl: HTMLElement;
		titlebarEl: HTMLElement;
		containerEl: HTMLElement;
		display(): void;
		hide(): void;
	} {
		const self = this;
		const rootEl = createDiv("setting-page vertical-tab-content myobsidian-settings-page");
		const titlebarEl = rootEl.createDiv("setting-page-titlebar");
		const containerEl = rootEl.createDiv("setting-page-content");
		return {
			title: "",
			rootEl,
			titlebarEl,
			containerEl,
			display() {
				const tab = self.modulePageTab;
				if (!tab) return;
				containerEl.empty();
				containerEl.appendChild(tab.containerEl);
				// polyipseity 系 tab 的 UI widgets 在其 onLoad() 里注册（构造期
				// 经 Promise.then→addChild(LambdaComponent) 触发）；1.15 下
				// 该链断掉（addChild 挂起 / load() 不达 onload，两者实测），
				// display() 的 ui.update() 无 widget 可渲染——宿主直接补调
				// 一次 onLoad（打标防重复；多次调用会重复注册语言监听与
				// widget）。
				const t0 = tab as { __myLoaded?: boolean; onLoad?(): unknown };
				if (!t0.__myLoaded && typeof t0.onLoad === "function") {
					t0.__myLoaded = true;
					try {
						t0.onLoad();
					} catch {
						/* lifecycle best-effort */
					}
				}
				// 模块 tab 的 containerEl 类名是 .vertical-tab-content——1.x 里
				// 它自身就是滚动容器（height:100% + overflow-y:auto），嵌进
				// 二级页后与 .setting-page 的滚动叠加成双滚动条（实测）。加标
				// 记类取消它的高度约束与滚动，滚动职责上交 .setting-page。
				tab.containerEl.addClass("module-page-embed");
				// 每次挂载前清空旧渲染并重置框架的 renderedItems：声明式设置
				// 的 page 行点击监听是渲染时挂的，保留上一次的 DOM 会让返回后
				// 的行变成「有样子、点了没反应」的空壳（用户实报的点不开）。
				tab.containerEl.empty();
				const renderedTab = tab as { renderedItems?: unknown[] };
				if (Array.isArray(renderedTab.renderedItems)) {
					renderedTab.renderedItems.length = 0;
				}
				self.ensureTabAutoRefresh(tab);
				self.renderTabNow(tab);
			},
			hide() {
				self.modulePageTab?.hide?.();
				// closePage 路径：框架滑出动画（150ms）后自会 detach；
				// clearPageStack 路径无人摘 DOM——延迟兜底。对已 detach 的
				// rootEl 再 detach 无害。
				//
				// 但这个 detach 必须可取消（用户实报「模块设置页有时打不开」的
				// 根因之一）：单例 rootEl 复用——关页后 250ms 内又点开别的模块
				// 页，openPage 把同一个 rootEl 重新挂上，此时若延迟 detach 照跑，
				// 刚挂好的页又被摘掉（表现=点了齿轮没反应）。openModulePage 进
				// 场时会 cancelModulePageDetach()。
				self.modulePageDetachTimer = window.setTimeout(() => {
					self.modulePageDetachTimer = null;
					// 双保险：若 rootEl 已被重新挂载成活动页（isConnected 且仍是
					// 当前单例），放弃摘除
					if (rootEl.isConnected && self.modulePage?.rootEl === rootEl) return;
					try {
						rootEl.detach();
					} catch {
						/* already detached */
					}
				}, 250);
			},
		};
	}

	/**
	 * 拆掉当前模块二级页，供下次进入时重建。
	 *
	 * 只 detach rootEl；模块 tab 的 containerEl 仍在 rootEl 的 content 里，下一次
	 * display() 会把它搬到新 rootEl，模块自身状态（设置控件、滚动位置）保留。
	 */
	private disposeModulePage(): void {
		const page = this.modulePage;
		this.modulePage = null;
		this.modulePageTab = null;
		try {
			page?.rootEl.detach();
		} catch {
			/* already detached */
		}
	}

	/**
	 * 1.15 定义式模块 tab（getSettingDefinitions）的统一渲染配方：
	 * update() 只重建 settingItems，renderTab() 才铺 DOM——两步都要跑；
	 * 老式 tab（只有 display()）直接走 display()。
	 *
	 * 防重入：模块的 render 回调里若再次触发 update（llm-hub 的 ctx.display），
	 * 由 renderingTab 挡住，不会滚成死循环。
	 */
	private renderTabNow(tab: CrawlableTab): void {
		if (this.renderingTab) return;
		this.renderingTab = true;
		try {
			if (typeof tab.update === "function" && typeof tab.renderTab === "function") {
				tab.update();
				tab.renderTab();
			} else {
				tab.display();
			}
		} finally {
			this.renderingTab = false;
		}
	}

	/**
	 * 模块自己的「改完设置后重画」入口因代际而不同：老 tab 调 display()，
	 * 1.15 定义式 tab 调 update()（llm-hub 的 SettingsContext.display 就是
	 * `() => this.update()`）。
	 *
	 * 但 update() 的契约只是「重建 settingItems」——真重画 DOM 发生在框架自己的
	 * 渲染循环里。tab 被我们搬进二级页手工渲染后就不在那个循环里了：模块内
	 * onChange 调 update() 界面纹丝不动，用户实报「添加 Local LLM 要退出模块
	 * 设置页重新进才显示」（2026-11-24，llm-hub 复现：update 后行数不变、
	 * 补一次 renderTab 才出现）。
	 *
	 * 修法：给实例的 update 包一层（只包一次，__myAutoRefresh 打标），调完原
	 * 方法后，若该 tab 正嵌在**已挂载**的模块页里，补一次完整渲染。
	 */
	private ensureTabAutoRefresh(tab: CrawlableTab): void {
		const t = tab as CrawlableTab & { __myAutoRefresh?: boolean };
		if (t.__myAutoRefresh) return;
		if (typeof t.update !== "function" || typeof t.renderTab !== "function") return;
		t.__myAutoRefresh = true;
		const self = this;
		const origUpdate = t.update.bind(t);
		t.update = function () {
			const out = origUpdate();
			if (
				!self.renderingTab &&
				self.modulePageTab === tab &&
				!!self.modulePage?.rootEl.isConnected &&
				tab.containerEl.isConnected
			) {
				self.renderTabNow(tab);
			}
			return out;
		};
	}

	/** 取消待执行的延迟 detach（快速连续换模块页时防竞态）。 */
	private cancelModulePageDetach(): void {
		if (this.modulePageDetachTimer !== null) {
			window.clearTimeout(this.modulePageDetachTimer);
			this.modulePageDetachTimer = null;
		}
	}

	/**
	 * 就地重渲染（tab 动态注册的补救，2026-11-07 用户报「设置页面有时会
	 * 加载不全」）:宿主页 display() 一次性铺完,内层实例的 tab（「其他」区）
	 * 在启动中后段才注册——启动窗口期打开设置就终身停在缺行状态。垫片截获
	 * 新 tab / 启动收尾时调用;仅当设置弹窗开着且宿主页正显示时重画
	 * （containerEl.isConnected 就是「正显示」判据,未显示等下次 display）。
	 */
	refreshIfVisible(): void {
		if (!this.containerEl.isConnected) return;
		this.display();
	}

	/**
	 * 宿主级设置（不属任何模块页，直接铺在 display() 的 listEl 里）此前不在
	 * 搜索索引里——爬虫只爬 capturedTabs。这里用 detached 节点重建一份同款
	 * 开关（onChange 与 display() 完全一致），并入索引（2026-11-29 用户报
	 * 「搜顶栏右键窗口菜单搜不到」）。不搬 display() 里的活节点：主页面
	 * 不会像模块页那样自动重建，搬走就缺行。
	 */
	private collectHostEntries(): SettingSearchEntry[] {
		const entries: SettingSearchEntry[] = [];

		const menuHost = createDiv();
		new SettingCtor(menuHost)
			.setName("菜单跟随鼠标滚动")
			.setDesc(
				"开启后，长右键菜单会跟随光标位置自动滚动；" +
					"关闭后只用滚轮滚动，菜单滚动条隐藏。移动端不适用。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.menuFollowMouseScroll === true).onChange(async (value) => {
					this.host.settings.menuFollowMouseScroll = value;
					setMenuFollowMouseScroll(value);
					await this.host.save();
				}),
			);
		const menuNode = menuHost.querySelector<HTMLElement>(".setting-item");
		if (menuNode) {
			entries.push({
				moduleId: "__host__",
				moduleLabel: "My Obsidian",
				name: "菜单跟随鼠标滚动",
				desc: "开启后长右键菜单跟随光标自动滚动；关闭只用滚轮并隐藏菜单滚动条",
				node: menuNode,
			});
		}

		const ribbonHost = createDiv();
		new SettingCtor(ribbonHost)
			.setName("Ribbon 图标跟随鼠标滚动")
			.setDesc(
				"开启后，左右两侧 Ribbon 图标列表会跟随光标位置自动滚动；" +
					"关闭后列表只响应滚轮。与「点击侧栏图标不自动滚动」互不影响。移动端不适用。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.ribbonFollowMouseScroll === true).onChange(async (value) => {
					this.host.settings.ribbonFollowMouseScroll = value;
					setRibbonFollowMouseScroll(value);
					await this.host.save();
				}),
			);
		const ribbonNode = ribbonHost.querySelector<HTMLElement>(".setting-item");
		if (ribbonNode) {
			entries.push({
				moduleId: "__host__",
				moduleLabel: "My Obsidian",
				name: "Ribbon 图标跟随鼠标滚动",
				desc: "开启后左右 Ribbon 图标列表跟随光标自动滚动；关闭后只用滚轮",
				node: ribbonNode,
			});
		}

		const clickHost = createDiv();
		new SettingCtor(clickHost)
			.setName("点击侧栏图标不自动滚动")
			.setDesc(
				"开启后，点击左右侧栏顶部的标签或 Ribbon 图标时保持滚动位置，" +
					"不会把点中的图标滚到最前/滚进可视区，也不会先跳一下再弹回；关闭后恢复 Obsidian 原生行为。滚轮始终可用。移动端不适用。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.sidebarClickKeepScroll !== false).onChange(async (value) => {
					this.host.settings.sidebarClickKeepScroll = value;
					setSidebarClickKeepScroll(value);
					await this.host.save();
				}),
			);
		const clickNode = clickHost.querySelector<HTMLElement>(".setting-item");
		if (clickNode) {
			entries.push({
				moduleId: "__host__",
				moduleLabel: "My Obsidian",
				name: "点击侧栏图标不自动滚动",
				desc: "点击侧栏标签或 Ribbon 图标后保持滚动位置；滚轮不受影响",
				node: clickNode,
			});
		}

		const titleHost = createDiv();
		new SettingCtor(titleHost)
			.setName("顶栏右键窗口菜单")
			.setDesc(
				"开启后,无边框窗口顶栏的标签条空白区右键弹「还原/移动/大小/最小化/最大化/关闭 Obsidian 和内核/关闭」Obsidian 自绘菜单;按住右键拖动空白区可直接拖动窗口(最大化时先还原到原大小);关闭则恢复 Windows 原生完整系统菜单。标签本身的右键菜单不受影响。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.suppressTitlebarMenu === true).onChange(async (value) => {
					this.host.settings.suppressTitlebarMenu = value;
					setTitlebarMenuSuppressed(value);
					await this.host.save();
				}),
			);
		const titleNode = titleHost.querySelector<HTMLElement>(".setting-item");
		if (titleNode) {
			entries.push({
				moduleId: "__host__",
				moduleLabel: "My Obsidian",
				name: "顶栏右键窗口菜单",
				desc: "开启后接管标签栏空白区，右键弹自绘系统菜单；按住右键拖动空白区可直接拖窗（最大化时先还原）",
				node: titleNode,
			});
		}

		return entries;
	}

	/** 离散爬取全部模块设置项(每模块之间让出主线程;单模块失败不影响整体)。 */
	private async crawlSettingIndex(): Promise<SettingSearchEntry[]> {
		const entries: SettingSearchEntry[] = this.collectHostEntries();
		const items: Array<{ id: string; label: string; tab: CrawlableTab }> = [];
		for (const m of this.host.descriptors) {
			const tab = this.host.capturedTabs.get(m.id) as CrawlableTab | undefined;
			if (tab) items.push({ id: m.id, label: m.name, tab });
			// 附属设置页(momentum 并入 life):同主页一起爬进索引,搜索按
			// 附属页自己的名字分组,齿轮直达该页。
			for (const sp of m.subPages ?? []) {
				const spTab = this.host.capturedTabs.get(sp.id) as CrawlableTab | undefined;
				if (spTab) items.push({ id: sp.id, label: sp.name, tab: spTab });
			}
		}
		// 已被 descriptor.subPages 收编的 inner: 键不重复爬(如 WorkLife
		// Calendar 已是 Life 的附属页)。
		const subPageIds = new Set(
			this.host.descriptors.flatMap((m) => (m.subPages ?? []).map((sp) => sp.id)),
		);
		for (const [key, tab] of this.host.capturedTabs) {
			if (!key.startsWith("inner:") || subPageIds.has(key)) continue;
			const t = tab as { plugin?: { manifest?: { name?: string } } };
			items.push({
				id: key,
				label: t?.plugin?.manifest?.name || key.split(":")[2] || key,
				tab: tab as CrawlableTab,
			});
		}
		for (const it of items) {
			this.crawlOneTab(it, entries);
			await new Promise((r) => setTimeout(r, 0));
		}
		return entries;
	}

	/** 单模块爬取:二级页同款渲染配方 → 收集节标题上下文 + setting-item 节点。 */
	private crawlOneTab(it: { id: string; label: string; tab: CrawlableTab }, entries: SettingSearchEntry[]): void {
		const tab = it.tab;
		try {
			const holder = createDiv();
			holder.appendChild(tab.containerEl);
			const t0 = tab as { __myLoaded?: boolean; onLoad?(): unknown };
			if (!t0.__myLoaded && typeof t0.onLoad === "function") {
				t0.__myLoaded = true;
				try {
					t0.onLoad();
				} catch {
					/* lifecycle best-effort */
				}
			}
			if (typeof tab.update === "function" && typeof tab.renderTab === "function") {
				tab.update();
				tab.renderTab();
			} else {
				tab.display();
			}
			let section = "";
			for (const el of Array.from(tab.containerEl.querySelectorAll("h2, h3, .setting-item"))) {
				if (!(el instanceof HTMLElement)) continue;
				if (el.matches("h2, h3")) {
					section = el.textContent?.trim() ?? "";
					continue;
				}
				const name = el.querySelector(".setting-item-name")?.textContent?.trim() ?? "";
				const desc = el.querySelector(".setting-item-description")?.textContent?.trim() ?? "";
				if (!name && !desc) continue;
				entries.push({
					moduleId: it.id,
					moduleLabel: it.label,
					name,
					desc: section ? `${section} · ${desc}` : desc,
					node: el,
				});
			}
		} catch {
			/* 该模块设置爬不出来就跳过 */
		}
	}

	/** 渲染搜索结果:真实节点搬入(控件活性保留),按模块分组——模块名独立成栏
	 * (用户 2026-11-21「按模块分组,模块名单独占一栏,不要在设置项左侧占空间」);
	 * 空结果给提示。 */
	private renderSearchResults(query: string, resultsEl: HTMLElement, listEl: HTMLElement): void {
		resultsEl.empty();
		const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		const entries = this.searchEntries ?? [];
		const hits = entries
			.filter((e) => {
				const hay = `${e.moduleLabel} ${e.name} ${e.desc}`.toLowerCase();
				return tokens.every((t) => hay.includes(t));
			})
			.slice(0, 60);
		const countEl = resultsEl.createDiv({ cls: "setting-search-count" });
		countEl.setText(hits.length === 0 ? `没有匹配「${query.trim()}」的设置项` : `${hits.length} 个匹配(改动即时生效)`);
		// 按模块分组(保持索引序=设置页模块序);模块名独立成栏,右侧小齿轮
		// 进该模块设置页;组内条目不再带左侧芯片。
		const groups = new Map<string, { label: string; items: SettingSearchEntry[] }>();
		for (const h of hits) {
			const g = groups.get(h.moduleId) ?? { label: h.moduleLabel, items: [] };
			g.items.push(h);
			groups.set(h.moduleId, g);
		}
		for (const [, g] of groups) {
			const header = resultsEl.createDiv({ cls: "setting-search-group-header" });
			header.createSpan({ cls: "setting-search-group-name", text: g.label });
			if (g.items[0].moduleId !== "__host__") {
				const gear = header.createEl("button", {
					cls: "setting-search-group-gear clickable-icon",
					attr: { "aria-label": `打开 ${g.label} 设置页` },
				});
				setIcon(gear, "settings-2");
				gear.addEventListener("click", () => this.openModulePage(g.items[0].moduleId, g.label));
			}
			for (const item of g.items) {
				const wrap = resultsEl.createDiv({ cls: "setting-search-hit" });
				wrap.appendChild(item.node);
				item.node.addClass("setting-search-node");
			}
		}
		if (!hits.length) listEl.show();
	}

	private async onSearchInput(query: string, resultsEl: HTMLElement, listEl: HTMLElement): Promise<void> {
		if (!query.trim()) {
			resultsEl.empty();
			listEl.show();
			return;
		}
		listEl.hide();
		if (!this.searchEntries) {
			resultsEl.empty();
			resultsEl.createDiv({ cls: "setting-search-count", text: "正在索引全部模块设置…" });
			this.searchEntries = await this.crawlSettingIndex();
			// 爬取期间输入已变化/清空 → 以当前输入框值为准
			if (!(this.containerEl.querySelector(".setting-search-input") as HTMLInputElement | null)?.value.trim()) {
				resultsEl.empty();
				listEl.show();
				return;
			}
		}
		this.renderSearchResults(query, resultsEl, listEl);
	}


	/** 当前平台实际可启停的模块：移动端不把 desktopOnly 模块算进组开关。 */
	private availableDescriptors(descriptors: ModuleDescriptor[]): ModuleDescriptor[] {
		return descriptors.filter((m) => !m.desktopOnly || !Platform.isMobileApp);
	}

	private moduleState(m: ModuleDescriptor): ModuleState {
		let state = this.host.settings.modules[m.id];
		if (!state) {
			state = defaultModuleState(m.desktopOnly);
			this.host.settings.modules[m.id] = state;
		}
		return state;
	}

	/** 单模块行：主设置页的组内二级页、搜索组齿轮都复用这套开关/齿轮。 */
	private renderModuleRow(parent: HTMLElement, m: ModuleDescriptor, afterChange?: () => void): void {
		const state = this.moduleState(m);
		const row = new SettingCtor(parent)
			.setName(m.name)
			.setDesc(m.summary)
			.addToggle((toggle) =>
				toggle.setValue(state.enabled).onChange(async (value) => {
					state.enabled = value;
					await this.host.save();
					// Loading can happen right away; unloading cannot —
					// a plugin cannot revoke commands/views safely once
					// registered, so that waits for the next restart.
					if (value) {
						if (m.restartOnEnable) {
							new Notice(`「${m.name}」已启用，重启 Obsidian 后生效`);
						} else {
							await this.host.reload(m.id);
						}
					} else {
						new Notice(`「${m.name}」已关闭，重启 Obsidian 后生效`);
					}
					afterChange?.();
				}),
			)
			.addExtraButton((btn) =>
				btn
					.setIcon("settings-2")
					.setTooltip(`${m.name} 设置`)
					.onClick(() => this.openModulePage(m.id, m.name)),
			);
		// 附属设置页(momentum 并入 life,2026-11-21):每页一枚齿轮直达,
		// 与主齿轮同款样式——并入的模块不再单独占行。
		for (const sp of m.subPages ?? []) {
			row.addExtraButton((btn) =>
				btn
					.setIcon("settings-2")
					.setTooltip(`${sp.name} 设置`)
					.onClick(() => this.openModulePage(sp.id, sp.name)),
			);
		}
	}

	private renderGroupRow(
		parent: HTMLElement,
		group: ResolvedModuleGroup<ModuleDescriptor>,
	): void {
		const available = this.availableDescriptors(group.descriptors);
		const enabled = available.filter((m) => this.moduleState(m).enabled).length;
		const deviceNote =
			available.length === group.descriptors.length
				? ""
				: `，当前设备可用 ${available.length}/${group.descriptors.length}`;
		const row = new SettingCtor(parent)
			.setName(group.name)
			.setDesc(`${group.summary} 已启用 ${enabled}/${available.length} 个模块${deviceNote}。`)
			.addToggle((toggle) => {
				if (!available.length) {
					toggle.setDisabled(true);
					return;
				}
				toggle
					.setValue(enabled === available.length)
					.onChange((value) => void this.setGroupEnabled(group, value));
			})
			.addExtraButton((btn) =>
				btn
					.setIcon("settings-2")
					.setTooltip(`${group.name} 组内模块`)
					.onClick(() => this.openGroupPage(group)),
			);
		row.settingEl.addClass("myobsidian-module-group-row");
	}

	/**
	 * 整组启停：只改每个成员自己的 `enabled`（数据片/命令/兼容 id 全不动），
	 * 保存后按组内顺序把尚未运行的模块拉起来；关闭仍走「重启后卸载」的既有
	 * 语义。移动端跳过 desktopOnly 成员，避免把桌面配置误关掉。
	 */
	private async setGroupEnabled(
		group: ResolvedModuleGroup<ModuleDescriptor>,
		value: boolean,
	): Promise<void> {
		const members = this.availableDescriptors(group.descriptors);
		const toBoot: ModuleDescriptor[] = [];
		let changed = 0;
		let restartOnly = 0;
		for (const m of members) {
			const state = this.moduleState(m);
			if (state.enabled === value) continue;
			state.enabled = value;
			changed++;
			if (value) {
				if (m.restartOnEnable) restartOnly++;
				else toBoot.push(m);
			}
		}
		if (!changed) return;
		await this.host.save();
		if (!value) {
			new Notice(`「${group.name}」已关闭 ${changed} 个模块，重启 Obsidian 后生效`);
			return;
		}
		for (const m of toBoot) {
			await this.host.reload(m.id);
		}
		const suffix = restartOnly ? `，其中 ${restartOnly} 个需重启 Obsidian 生效` : "";
		new Notice(`「${group.name}」已启用 ${changed} 个模块${suffix}`);
	}

	/** 组内模块二级页：整组开关 + 每个成员的独立开关/设置齿轮。 */
	private openGroupPage(group: ResolvedModuleGroup<ModuleDescriptor>): void {
		const containerEl = createDiv("vertical-tab-content myobsidian-module-group-page");
		const render = (): void => {
			containerEl.empty();
			containerEl.createEl("h2", { text: group.name });
			containerEl.createEl("p", {
				text: group.summary,
				cls: "setting-item-description",
			});
			const available = this.availableDescriptors(group.descriptors);
			const enabled = available.filter((m) => this.moduleState(m).enabled).length;
			new SettingCtor(containerEl)
				.setName("整组开关")
				.setDesc(
					`组内共 ${group.descriptors.length} 个模块，当前设备可用 ${available.length} 个；` +
						`已启用 ${enabled} 个。关闭后需重启 Obsidian 才会卸载。`,
				)
				.addToggle((toggle) => {
					if (!available.length) {
						toggle.setDisabled(true);
						return;
					}
					toggle
						.setValue(enabled === available.length)
						.onChange((value) => void this.setGroupEnabled(group, value).then(render));
				});
			containerEl.createEl("h3", { text: "组内模块" });
			for (const m of group.descriptors) {
				if (m.desktopOnly && Platform.isMobileApp) {
					new SettingCtor(containerEl)
						.setName(m.name)
						.setDesc(`${m.summary}（桌面端专用，当前设备不加载）`)
						.setDisabled(true);
					continue;
				}
				this.renderModuleRow(containerEl, m, render);
			}
		};
		this.openTabPage({ containerEl, display: render }, group.name);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		// 设置页文字可选中复制（2026-11-23）：Obsidian 给 app UI（含设置）
		// user-select:none——本插件设置页整体放开，见 styles.css 的
		// .myobsidian-settings-page 规则。
		containerEl.addClass("myobsidian-settings-page");
		this.searchEntries = null; // 每次重渲染重建索引缓存
		containerEl.createEl("h2", { text: "My Obsidian" });
		containerEl.createEl("p", {
			text: "一个插件、一个 id。功能相近的模块已合并成模块组：每组一把总开关，组内模块仍可单独启停。关掉的模块在下次启动前不会占用资源；开启即时生效，关闭需重启 Obsidian 才能卸载已载入的模块。点每组齿轮进入组内模块列表。",
			cls: "setting-item-description",
		});

		// 设置搜索(用户 2026-11-20):输入即搜,结果里是活的设置控件,直接改。
		const searchWrap = containerEl.createDiv({ cls: "setting-search" });
		const searchInput = searchWrap.createEl("input", {
			type: "search",
			cls: "setting-search-input",
			attr: { placeholder: "搜索设置(模块名/项名/描述)——结果里可直接改动", spellcheck: "false" },
		});
		const resultsEl = containerEl.createDiv({ cls: "setting-search-results" });
		const listEl = containerEl.createDiv({ cls: "setting-search-list" });
		searchInput.addEventListener("input", () => {
			// 输入每次变化同步记忆(清空即置空);仅内存,不落盘。
			this.lastQuery = searchInput.value;
			void this.onSearchInput(searchInput.value, resultsEl, listEl);
		});

		// 二级页返回恢复(用户 2026-11-21「返回搜索结果没了」):display() 被框架
		// 重放后搜索 UI 全是新节点,lastQuery 非空则回填并自动触发一次恢复——
		// 走与正常搜索同一条 onSearchInput 路径,计数条/分组头/活控件完全一致;
		// searchEntries 重建索引是既有行为,爬取是异步的,期间输入再变化仍由
		// onSearchInput 的既有防护兜底(以输入框当前值为准)。
		if (this.lastQuery) {
			searchInput.value = this.lastQuery;
			void this.onSearchInput(this.lastQuery, resultsEl, listEl);
		}

		// 模块组按定义顺序显示；descriptor 数组本身不动（boot 顺序与 UI 无关）。
		const resolution = resolveModuleGroups(this.host.descriptors);
		if (resolution.unknown.length || resolution.duplicates.length) {
			console.warn(
				"[my-obsidian] module groups have unknown/duplicate ids",
				resolution.unknown,
				resolution.duplicates,
			);
		}
		for (const group of resolution.groups) {
			this.renderGroupRow(listEl, group);
		}

		// 内层子插件实例的设置页（addTab 垫片截获的 inner: 键）：没有对应的
		// descriptor 行，统一挂在末尾的「其他」区。显示名用内层插件的
		// manifest.name，内部 id 只作兜底。已被 descriptor.subPages 收编的
		// 键（如 WorkLife Calendar → Life 附属页）不在这里重复出现。
		const orphanSubPageIds = new Set(
			this.host.descriptors.flatMap((m) => (m.subPages ?? []).map((sp) => sp.id)),
		);
		for (const [key, tab] of this.host.capturedTabs) {
			if (!key.startsWith("inner:") || orphanSubPageIds.has(key)) continue;
			const t = tab as { plugin?: { manifest?: { name?: string } } } | undefined;
			const label = t?.plugin?.manifest?.name || key.split(":")[2] || key;
			new SettingCtor(listEl)
				.setName(label)
				.setDesc("内嵌模块设置页")
				.addExtraButton((btn) =>
					btn
						.setIcon("settings-2")
						.setTooltip("打开设置")
						.onClick(() => this.openModulePage(key, label)),
				);
		}

		listEl.createEl("h3", { text: "全局" });
		// 菜单 / Ribbon 跟随鼠标滚动 + 侧栏点击保位（2026-12-06 恢复 Ribbon
		// 独立开关，默认关闭；与点击保位互不影响）。
		new SettingCtor(listEl)
			.setName("菜单跟随鼠标滚动")
			.setDesc(
				"开启后，长右键菜单会跟随光标位置自动滚动；" +
					"关闭后只用滚轮滚动，菜单滚动条隐藏。移动端不适用。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.menuFollowMouseScroll === true).onChange(async (value) => {
					this.host.settings.menuFollowMouseScroll = value;
					setMenuFollowMouseScroll(value);
					await this.host.save();
				}),
			);
		new SettingCtor(listEl)
			.setName("Ribbon 图标跟随鼠标滚动")
			.setDesc(
				"开启后，左右两侧 Ribbon 图标列表会跟随光标位置自动滚动；" +
					"关闭后列表只响应滚轮。与「点击侧栏图标不自动滚动」互不影响。移动端不适用。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.ribbonFollowMouseScroll === true).onChange(async (value) => {
					this.host.settings.ribbonFollowMouseScroll = value;
					setRibbonFollowMouseScroll(value);
					await this.host.save();
				}),
			);
		new SettingCtor(listEl)
			.setName("点击侧栏图标不自动滚动")
			.setDesc(
				"开启后，点击左右侧栏顶部的标签或 Ribbon 图标时保持滚动位置，" +
					"不会把点中的图标滚到最前/滚进可视区，也不会先跳一下再弹回；关闭后恢复 Obsidian 原生行为。滚轮始终可用。移动端不适用。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.sidebarClickKeepScroll !== false).onChange(async (value) => {
					this.host.settings.sidebarClickKeepScroll = value;
					setSidebarClickKeepScroll(value);
					await this.host.save();
				}),
			);

		listEl.createEl("p", {
			text: "这些扩展名由本插件打开（Obsidian 原本对它们没有视图，点了只会是一片空白）。带 ▶ 运行的会在运行前自动保存。改动后需要重启 Obsidian。",
			cls: "setting-item-description",
		});
		new SettingCtor(listEl)
			.setName("接管的扩展名")
			.setDesc("英文逗号分隔。留空则用默认清单；Markdown 与 canvas 永远不会被接管。")
			.addText((text) =>
				text
					.setPlaceholder(
						`默认清单（${DEFAULT_CODE_EXTENSIONS.length} 个，含 ${DEFAULT_CODE_EXTENSIONS.slice(0, 8).join(", ")} …）`,
					)
					.setValue((this.host.settings.codeFileExtensions ?? []).join(","))
					.onChange(async (value) => {
						const list = value
							.split(/[,\s]+/)
							.map((s) => s.trim().replace(/^\./, "").toLowerCase())
							.filter(Boolean);
						this.host.settings.codeFileExtensions = list;
						await this.host.save();
					}),
			);

		// 「脚本命令」右键子菜单（2026-12-02）：目录相对库根，默认 scripts/obsidian。
		// 每次右键都重新扫描，新增/改名/删除无需重启；空值回落默认目录。
		new SettingCtor(listEl)
			.setName("脚本菜单目录")
			.setDesc(
				"文件树/编辑器右键「脚本命令」从该目录读取所有文件作为命令（相对库根）。" +
					`留空 = ${DEFAULT_SCRIPT_MENU_FOLDER}。.js/.mjs/.cjs 在应用内按 QuickAdd 约定执行，` +
					".py/.ps1/.sh/.bat/.cmd 走代码运行器，其余文件作为普通文件打开。",
			)
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SCRIPT_MENU_FOLDER)
					.setValue(this.host.settings.scriptMenuFolder ?? DEFAULT_SCRIPT_MENU_FOLDER)
					.onChange(async (value) => {
						this.host.settings.scriptMenuFolder = value.trim() || DEFAULT_SCRIPT_MENU_FOLDER;
						await this.host.save();
					}),
			);

		// 顶栏右键窗口菜单开关(用户 2026-11-21 终版定案「主窗口本来就有完整
		// 系统菜单,不需要写代码」):开 = 接管标签条空白区,右键弹 Obsidian 简版
		// 菜单(windowFrame 接管);关/缺省 = 完全放手,原生完整系统菜单与拖窗
		// 照旧。存值语义 = 抑制原生(true=接管),与开关方向一致。标签本身的
		// 右键菜单不受影响。
		new SettingCtor(listEl)
			.setName("顶栏右键窗口菜单")
			.setDesc(
				"开启后,无边框窗口顶栏的标签条空白区右键弹「还原/移动/大小/最小化/最大化/关闭 Obsidian 和内核/关闭」Obsidian 自绘菜单;按住右键拖动空白区可直接拖动窗口(最大化时先还原到原大小);关闭则恢复 Windows 原生完整系统菜单（还原/移动/大小/最小化/最大化/关闭）。标签本身的右键菜单不受影响。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.host.settings.suppressTitlebarMenu === true).onChange(async (value) => {
					// value = 开 = 接管(简版菜单);关 = 放手回原生完整菜单。
					this.host.settings.suppressTitlebarMenu = value;
					setTitlebarMenuSuppressed(value);
					await this.host.save();
				}),
			);

		// 全局代理（2026-11-23）：需要联网的宿主功能（如「Plugin Community」的克隆）
		// 走它；模块经 hostServices.getProxy() 实时读取，改动即时生效。
		new SettingCtor(listEl)
			.setName("代理")
			.setDesc(
				"全局代理地址（http/https/socks5，如 http://127.0.0.1:7890）——「Plugin Community」的克隆等联网功能走它；留空直连。",
			)
			.addText((text) =>
				text
					.setPlaceholder("http://127.0.0.1:7890")
					.setValue(this.host.settings.proxy ?? "")
					.onChange(async (value) => {
						this.host.settings.proxy = value.trim();
						await this.host.save();
					}),
			);
	}
}

