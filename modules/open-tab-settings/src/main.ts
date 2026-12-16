import {
    Plugin, Workspace, WorkspaceLeaf, WorkspaceRoot, WorkspaceFloating, View, TFile, PaneType, WorkspaceTabs,
    WorkspaceItem, Platform, Keymap, Notice, App, MarkdownView, TextFileView,
} from 'obsidian';
import * as monkeyAround from 'monkey-around';
import {
    OpenTabSettingsPluginSettingTab, OpenTabSettingsPluginSettings, DEFAULT_SETTINGS, NEW_TAB_TAB_GROUP_PLACEMENTS,
    DISABLED_KEY,
} from './settings';
import { TabGroup } from './types';
import { initializeI18n } from './i18n';
import { t } from 'i18next';

const MAIN_TAB_HEADER_SELECTOR =
    '.workspace-split.mod-root > .workspace-tabs.mod-top .workspace-tab-header';
const MAIN_TAB_CONTAINER_SELECTOR =
    '.workspace-split.mod-root > .workspace-tabs.mod-top .workspace-tab-header-container-inner';

/**
 * 布局树首叶查找(2026-11-19):1.15.1 移除了 Workspace.getLeaves()(原型
 * 86 方法实测无此键)——任何 workspace.getLeaves() 调用运行时都是 undefined。
 * 走 rootSplit 树行走拿第一个真实叶节点(布局树节点即 WorkspaceLeaf 实例,
 * getRoot/parent 语义完好)。
 */
function firstLayoutLeaf(workspace: Workspace): WorkspaceLeaf | null {
    let found: WorkspaceLeaf | null = null;
    const visit = (node: unknown): void => {
        const n = node as { type?: string; children?: unknown[] };
        if (found || !n) return;
        if ((n as { type?: string }).type === 'leaf') {
            found = n as unknown as WorkspaceLeaf;
            return;
        }
        for (const c of ((n as { children?: unknown[] }).children ?? []) as unknown[]) visit(c);
    };
    visit(workspace.rootSplit);
    return found;
}


/**
 * Special view types added by plugins that should be deduplicated like normal files.
 * This is only needed if the view is not registered as the default view for a file extension.
 */
const PLUGIN_VIEW_TYPES: Record<string, string[]> = {
    "md": ["excalidraw", "kanban", "smm"],
}


function isEmptyLeaf(leaf: WorkspaceLeaf) {
    // home-tab plugin replaces new tab with home tabs, which should be treated like empty.
    return ["empty", "home-tab-view"].includes(leaf.view.getViewType())
}

/** Check if leaf is in the main area (e.g. not in sidebar etc) */
function isMainLeaf(leaf: WorkspaceLeaf) {
    const root = leaf.getRoot();
    // parent can be null on detached leaves. Obsidian never calls openFile on a detached leaf, but some plugins seem to
    // see issue #80
    return (root instanceof WorkspaceRoot || root instanceof WorkspaceFloating) && leaf.parent;
}

/**
 * This is a bit hacky, but to support easily changing our settings in Mod click or menu items we're sticking the
 * overrides onto the string passed to getLeaf.
 */
function buildOverride(mode: PaneType|false, settings: Partial<OpenTabSettingsPluginSettings>) {
    return `${mode || ""}:${JSON.stringify(settings)}` as PaneType; // Deceptive cast to allow passing to getLeaf
}


function camelCase(s: string) { return s.replace(/[-_]\w/g, x => x[1].toUpperCase()); }
function kebabCase(s: string) { return s.replace(/[A-Z]/g, x => `-${x.toLowerCase()}`); }


function parseOverride(override?: string|boolean): [PaneType|false, Partial<OpenTabSettingsPluginSettings>] {
    if (!override) {
        return [false, {}];
    } else if (override === true) {
        return ['tab', {}];
    } else {
        const [mode, ...rest] = override.split(":");
        const json = rest.join(":") || "{}";
        return [(mode || false) as PaneType|false, JSON.parse(json) as Partial<OpenTabSettingsPluginSettings>];
    }
}

const OVERRIDES = {
    tab: "tab",
    same: buildOverride(false, {openInNewTab: false}),
    allowDuplicate: buildOverride(false, {deduplicateTabs: false}),
    opposite: buildOverride("tab", {newTabTabGroupPlacement: "opposite"}),
    noPreview: buildOverride("tab", {previewTabs: false}),
    placeAfterActive: buildOverride('tab', {newTabPlacement: "afterActive"}),
    placeAtBeginning: buildOverride('tab', {newTabPlacement: "beginning"}),
    placeAtEnd: buildOverride('tab', {newTabPlacement: "end"}),
}

export default class OpenTabSettingsPlugin extends Plugin {
    settings: OpenTabSettingsPluginSettings = {...DEFAULT_SETTINGS};
    private tabWidthObserver: MutationObserver | null = null;
    private tabWidthFrame = 0;
    private orphanTabCleanupTimer = 0;
    private readonly watchedTabContainers = new WeakSet<Element>();

    async onload() {
        await initializeI18n();

        await this.loadSettings();

        this.addSettingTab(new OpenTabSettingsPluginSettingTab(this.app, this));

        if (this.app.loadLocalStorage(DISABLED_KEY)) {
            return;
        }

        this.registerMonkeyPatches();
        this.registerCommands();
        this.registerFileMenuOptions();
        this.registerPreviewTabsEvents();
        this.tabWidthObserver = new MutationObserver(() => this.scheduleTabWidthFit());
        this.registerEvent(this.app.workspace.on('layout-change', () => {
            this.scheduleTabWidthFit();
            this.scheduleOrphanTabCleanup();
        }));
        this.applyTabWidth();
        this.scheduleOrphanTabCleanup();
        this.register(() => {
            this.tabWidthObserver?.disconnect();
            this.tabWidthObserver = null;
            if (this.tabWidthFrame) clearTimeout(this.tabWidthFrame);
            if (this.orphanTabCleanupTimer) clearTimeout(this.orphanTabCleanupTimer);
            this.orphanTabCleanupTimer = 0;
            document.body.classList.remove('ots-tab-max-width-on');
            document.body.style.removeProperty('--ots-tab-max-width');
            for (const header of document.querySelectorAll<HTMLElement>(MAIN_TAB_HEADER_SELECTOR)) {
                header.style.removeProperty('width');
                header.style.removeProperty('min-width');
                header.style.removeProperty('max-width');
                header.style.removeProperty('flex');
            }
        });
        // 标签溢出滚轮横滚(2026-11-22 用户)。Obsidian 1.15.1 已在
        // .workspace-tab-header-container-inner 上自带 wheel→scrollLeft(bundle 内
        // _0e:主轴分量滚动+preventDefault,passive:false),但只挂在 inner 上——
        // 滚轮悬停在 inner 之外(标签右侧空白/new-tab 按钮)时不触发。
        // 这里挂 document 兜底:原生已处理(defaultPrevented)就跳过避免双倍
        // 滚动;原生没吃到(inner 外落点)才补滚。
        this.registerDomEvent(document, 'wheel', (ev: WheelEvent) => {
            if (this.settings.tabWheelScroll === false) return;
            if (ev.defaultPrevented) return;
            const target = ev.target as HTMLElement | null;
            const container = target?.closest?.('.workspace-tab-header-container') as HTMLElement | null;
            if (!container) return;
            // 只处理主区标签条:侧栏图标 tab 的滚动/宽度不归本功能管
            if (container.closest('.mod-left-split, .mod-right-split')) return;
            const inner = container.querySelector('.workspace-tab-header-container-inner') as HTMLElement | null;
            const scroller =
                inner && inner.scrollWidth > inner.clientWidth
                    ? inner
                    : container.scrollWidth > container.clientWidth
                        ? container
                        : null;
            if (!scroller) return;
            const delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
            if (!delta) return;
            ev.preventDefault();
            scroller.scrollLeft += delta;
        }, { passive: false } as AddEventListenerOptions);
    }

    registerMonkeyPatches() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias -- can't use arrow functions here
        const plugin = this;

        this.register(monkeyAround.around(Workspace.prototype, {
            /**
             * Patch getLeaf to open leaves in new tab by default, based on settings.
             */
            getLeaf(oldMethod) {
                return function(this: Workspace, openModeIn?: string|boolean, ...args) {
                    // 空工作区级联守卫(2026-11-19):cleanup detach 全部叶后异常退出
                    // 会保存空布局——下次启动 getLeaves() 为 0,createNewLeaf 的
                    // root 查找抛 'No tab group found' 且每轮启动级联。走原生建叶
                    // 路径(Obsidian 对空 workspace 自建根叶)。
                    if ((this as unknown as { getLeaves?: () => WorkspaceLeaf[] }).getLeaves?.().length === 0) {
                        return (oldMethod as (...args: unknown[]) => WorkspaceLeaf).call(this, openModeIn, ...args);
                    }
                    const [openMode, override] = parseOverride(openModeIn);
                    const settings = {...plugin.settings, ...override};
                    const activeLeaf = this.getActiveViewOfType(View)?.leaf;

                    let leaf: WorkspaceLeaf;
                    if (openMode == 'tab' || (!openMode && settings.openInNewTab)) {
                        // Tabs opened via normal click are always focused regardless of focusNewTab setting.
                        leaf = plugin.createNewLeaf(!openMode ? true : undefined, settings);
                    } else if (!openMode) {
                        leaf = plugin.getUnpinnedLeaf(true, settings);
                    } else {
                        leaf = (oldMethod as (...args: unknown[]) => WorkspaceLeaf).call(this, openMode, ...args);
                    }

                    // we set these to be used in openFile so we can tell when to deduplicate files.
                    leaf.openTabSettings = {
                        ...leaf.openTabSettings,
                        openInfo: { openMode, override, openedFrom: activeLeaf?.id },
                    }

                    return leaf;
                }
            },

            /**
             * getUnpinnedLeaf is deprecated in favor of getLeaf(false). However, it is used in a couple places in
             * Obsidian and many plugins still use it directly. So we'll patch it as well to enforce new tab behavior.
             *
             * Note that as of 1.9.10, getUnpinnedLeaf takes an undocumented "focus" boolean. Obsidian uses this param
             * when using ctrl and arrow keys in the file explorer to open files.
             */
            getUnpinnedLeaf(_oldMethod) {
                return function(this: Workspace, focus?: boolean) {
                    if (plugin.settings.openInNewTab) {
                        return this.getLeaf(false);
                    } else {
                        return plugin.getUnpinnedLeaf(focus);
                    }
                }
            },
        }));

        // Patch openFile to deduplicate tabs
        this.register(monkeyAround.around(WorkspaceLeaf.prototype, {
            openFile(oldMethod) {
                return async function(this: WorkspaceLeaf, file, openState, ...args) {
                    // openFile doesn't return anything, but just in case that changes.
                    let result: void;

                    // these values are only valid immediately after creating a leaf. We clear them after openFile,
                    // and also clear them here if the leaf somehow gets populated without openFile
                    if (!isEmptyLeaf(this)) delete this.openTabSettings?.openInfo;

                    const {openMode, override, openedFrom} = this.openTabSettings?.openInfo ?? {};
                    const settings = {...plugin.settings, ...override};

                    let matches = file ? plugin.findMatchingLeaves(file) : [];
  
                    // if leaf is new and was opened via an explicit open in new window, split, or "allow duplicate",
                    // don't deduplicate. Note that opening in new window doesn't call getLeaf (it calls openPopoutLeaf
                    // directly) so we assume undefined openType is a new window. getLeaf("same") will update openType,
                    // so we shouldn't need to worry about if openType is undefined because the leaf was created before
                    // the plugin was loaded or such.
                    const isSpecialOpen = (
                        !isMainLeaf(this) ||
                        (isEmptyLeaf(this) && ![false, "tab"].includes(openMode ?? 'unknown'))
                    );
                    const isInternalLink = (
                        isEmptyLeaf(this) && openMode === false &&
                        !!openState?.eState?.subpath &&
                        matches.some(l => l.id == openedFrom)
                    );

                    let target: WorkspaceLeaf|undefined;
                    // eslint-disable-next-line @typescript-eslint/no-this-alias -- target
                    if (matches.includes(this)) target = this;
                    // if the link opened was an internal link, always deduplicate to undo open in new tab.
                    if (!target && isInternalLink && !isSpecialOpen) {
                        target = matches.find(l => l.id == openedFrom)!;
                    }
                    if (!settings.deduplicateAcrossTabGroups) {
                        matches = matches.filter(l => l.parent == this.parent);
                    }
                    // choose matches first from last opened from, then matches in same group, then first in list.
                    if (settings.deduplicateTabs && !isSpecialOpen && matches.length > 0) {
                        if (!target) target = matches.find(l => l.id == openedFrom);
                        // match that is already displayed in this group
                        if (!target) target = matches.find(l => l.isVisible() && l.parent == this.parent);
                        // match that is already displayed in another group
                        if (!target) target = matches.find(l => l.isVisible());
                        // matches in same group
                        if (!target) target = matches.find(l => l.parent == this.parent);
                        // first match in list
                        if (!target) target = matches[0];
                    }
                    // eslint-disable-next-line @typescript-eslint/no-this-alias -- target
                    if (!target) target = this;

                    target.openTabSettings = {...target.openTabSettings, openedTime: performance.now(), touched: false};

                    if (target !== this) {
                        if (target.view.getViewType() == "kanban") {
                            // workaround for a bug in kanban. See
                            //     https://github.com/jesse-r-s-hines/obsidian-open-tab-settings/issues/25
                            //     https://github.com/mgmeyers/obsidian-kanban/issues/1102
                            plugin.app.workspace.setActiveLeaf(target);
                            result = undefined;
                        } else {
                            const activeLeaf = plugin.app.workspace.getActiveViewOfType(View)?.leaf;
                            result = await oldMethod.call(target, file, {
                                ...openState,
                                active: !!openState?.active || activeLeaf == this,
                            }, ...args);
                        }
                    } else { // use default behavior
                        result = await oldMethod.call(target, file, openState, ...args);
                    }

                    // If the leaf is still empty, close it. This can happen if the file was de-duplicated while
                    // "openInNewTab" is enabled, or if you open a file "in default app" in a new tab.
                    if (isEmptyLeaf(this) && isMainLeaf(this) && this.parent.children.length > 1) {
                        // WorkspaceMobileDrawer is the "sidebar" on mobile, so isMainLeaf avoids it
                        const tabGroup = this.parent as unknown as TabGroup;
                        const wasCurrentTab = tabGroup.children[tabGroup.currentTab] === this;
                        const lastActiveTab = tabGroup.children
                            .filter(l => l !== this)
                            .reduce((max, l) => l.activeTime > max.activeTime ? l : max);
                        this.detach();
                        if (wasCurrentTab) {
                            tabGroup.selectTabIndex(tabGroup.children.findIndex(c => c === lastActiveTab));
                        }
                    }

                    delete this.openTabSettings?.openInfo;

                    return result;
                }
            },
        }));

        // Patch isModEvent to add override settings
        // We could have used isModEvent to implement openInNewTab instead of getLeaf, but there's quite a few places
        // that call getLeaf without isModEvent, such as the graph view.
        this.register(monkeyAround.around(Keymap, {
            isModEvent(oldMethod) {
                return function(this: Keymap, ...args) {
                    let result = oldMethod.call(this, ...args);
                    if (result == "tab") {
                        result = OVERRIDES[plugin.settings.modClickBehavior] as boolean|PaneType;
                    }
                    return result;
                }
            },
        }));
    }

    registerCommands() {
        const commands = [
            ["openInNewTab", t('settings.openInNewTab.name')],
            ["deduplicateTabs", t('settings.deduplicateTabs.name')],
        ] as const;
        for (const [setting, name] of commands) {
            this.addCommand({
                id: `toggle-${kebabCase(setting)}`, name: t('commands.toggle', { name }),
                callback: async () => {
                    await this.updateSettings({[setting]: !this.settings[setting]});
                    new Notice(`${name}: ` + t(`commands.${this.settings[setting] ? 'enabled' : 'disabled'}`), 2500);
                },
            });
            this.addCommand({
                id: `enable-${kebabCase(setting)}`, name: t('commands.enable', { name }),
                callback: async () => {
                    await this.updateSettings({[setting]: true});
                    new Notice(`${name}: ` + t(`commands.${this.settings[setting] ? 'enabled' : 'disabled'}`), 2500);
                },
            });
            this.addCommand({
                id: `disable-${kebabCase(setting)}`, name: t('commands.disable', { name }),
                callback: async () => {
                    await this.updateSettings({[setting]: false});
                    new Notice(`${name}: ` + t(`commands.${this.settings[setting] ? 'enabled' : 'disabled'}`), 2500);
                },
            });
        }
        this.addCommand({
            id: "cycle-tab-group-placement",
            name: t('commands.cycle', {name: t('settings.newTabTabGroupPlacement.name')}),
            callback: async () => {
                const values = Object.keys(NEW_TAB_TAB_GROUP_PLACEMENTS) as (keyof typeof NEW_TAB_TAB_GROUP_PLACEMENTS)[];
                const index = values.findIndex(v => v == this.settings.newTabTabGroupPlacement);
                const newValue = values[(index + 1) % values.length];
                await this.updateSettings({newTabTabGroupPlacement: newValue});
                new Notice(`${t('settings.newTabTabGroupPlacement.name')}: ${t(NEW_TAB_TAB_GROUP_PLACEMENTS[newValue])}`, 2500);
            },
        });
        // workspace:new-tab doesn't respect new tab placement options, so add some custom commands
        for (const p of ["afterPinned", "afterActive", "beginning"] as const) {
            this.addCommand({
                id: "new-tab-" + kebabCase(p),
                name: t(`commands.newTab.${p}`),
                callback: () => { this.createNewLeaf(true, {newTabPlacement: p, replaceEmptyTabs: false}); },
            })
        }
    }

    registerFileMenuOptions() {
        this.registerEvent(this.app.workspace.on("file-menu", (menu, file, _source, _leaf) => {
            if (file instanceof TFile) {
                if (this.settings.openInNewTab) {
                    menu.addItem((item) => {
                        item.setSection("open");
                        item.setIcon("file-minus")
                        item.setTitle(t('menu.openInSameTab'));
                        item.onClick(async () => {
                            await this.app.workspace.getLeaf(OVERRIDES.same).openFile(file);
                        });
                    });
                }
                if (this.settings.deduplicateTabs && this.findMatchingLeaves(file).length > 0) {
                    menu.addItem((item) => {
                        item.setSection("open");
                        item.setIcon("files")
                        item.setTitle(t('menu.openInDuplicateTab'));
                        item.onClick(async () => {
                            await this.app.workspace.getLeaf(OVERRIDES.allowDuplicate).openFile(file);
                        });
                    });
                }
                const activeLeaf = this.app.workspace.getMostRecentLeaf();
                if (activeLeaf && this.getAllTabGroups(activeLeaf.getRoot()).length > 1) {
                    menu.addItem((item) => {
                        item.setSection("open");
                        item.setIcon("lucide-split-square-horizontal")
                        item.setTitle(t('menu.openInOppositeTabGroup'));
                        item.onClick(async () => {
                            await this.app.workspace.getLeaf(OVERRIDES.opposite).openFile(file);
                        });
                    });
                }
            }
        }));
    }

    registerPreviewTabsEvents() {
        this.registerEvent(this.app.workspace.on("editor-change", (_editor, info) => {
            if (info instanceof MarkdownView) {
                this.setLeafIsPreview(info.leaf, false);
                // track that the user has edited this tab (used by reuseUnmodifiedTab)
                this.setLeafTouched(info.leaf, true);
            }
        }));
        this.registerEvent(this.app.workspace.on("layout-change", this.syncPreviewTabs));

        // handler so we can get the first click time of a dblclick event. Use window and capture: true to make sure
        // it runs first and doesn't get stopPropagate from another plugin
        let clickTimes: number[] = [];
        const windowClickHandler = (e: MouseEvent) => {
            clickTimes.push(e.timeStamp);
            if (clickTimes.length > 2) clickTimes.shift();
        }
        const windowDblClickHandler = (e: MouseEvent) => {
            const target = e.target as Element|null;
            if (!this.settings.previewTabs || !target?.instanceOf?.(Element)) return;

            const tabHeader = target.closest(".workspace-tab-header");
            if (tabHeader) {
                this.app.workspace.iterateAllLeaves(l => {
                    if (l.tabHeaderEl == tabHeader) {
                        this.setLeafIsPreview(l, false);
                    }
                })
                return;
            }

            // file explorer doesn't call openFile if file is already active, so to allow dblclick of active file to still work
            // handle it explicitly here
            const fileExplorerFile = target.closest('.nav-files-container .nav-file-title[data-path]')?.getAttr("data-path");
            if (fileExplorerFile) {
                const leaf = this.app.workspace.getMostRecentLeaf();
                if (leaf?.getViewState()?.state?.file == fileExplorerFile) {
                    this.setLeafIsPreview(leaf, false);
                }
                return;
            }

            // otherwise, try to detect if a file has opened within the dbclick

            const firstClick = clickTimes.length >= 2 && e.timeStamp - clickTimes[1] < 15 ? clickTimes[0] : undefined;
            // its possible for the "click" handler to get skipped if another `capture: true` click event calls
            // preventPropagation, which would give incorrect firstClick.
            if (firstClick) {
                const opened: WorkspaceLeaf[] = [];
                this.app.workspace.iterateAllLeaves(leaf => {
                    if (isMainLeaf(leaf) && (leaf.openTabSettings?.openedTime ?? 0) >= firstClick) {
                        opened.push(leaf);
                    }
                });
                if (opened.length == 1) {
                    this.setLeafIsPreview(opened[0], false);
                }
            }
        }

        for (const win of this.getAllWindows()) {
            win.addEventListener('click', windowClickHandler, {capture: true});
            win.addEventListener('dblclick', windowDblClickHandler);
        }
        this.registerEvent(this.app.workspace.on("window-open", (win) => {
            win.win.addEventListener('click', windowClickHandler, {capture: true});
            win.win.addEventListener('dblclick', windowDblClickHandler);
        }))

        // custom cleanup (can't use this.registerFoo on ephemeral dom elements as it memory leaks)
        this.register(() => {
            this.app.workspace.iterateAllLeaves(l => {
                this.setLeafIsPreview(l, false);
                delete l.openTabSettings;
            });
            for (const win of this.getAllWindows()) {
                win.removeEventListener('click', windowClickHandler, {capture: true});
                win.removeEventListener('dblclick', windowDblClickHandler);
            };
        })
    }

    async loadSettings() {
        const data = await this.loadData() as Record<string, unknown> ?? {};
        const originalData = JSON.stringify(data);
        for (const k of ['newTabPlacement', 'modClickBehavior']) { // backwards compatibility for before camelCase values
            if (k in data) data[k] = camelCase(data[k] as string);
        }
        // 2026-12-12:旧的「最小宽度」已换成「最大宽度」,不再保留最小值语义。
        delete data.tabMinWidth;
        this.settings = Object.assign({}, DEFAULT_SETTINGS, data);

        if (Object.keys(data).length == 0) {
            // when using this plugin, focusNewTab should default to false. Set it if this is the first time we've
            // loaded the plugin.
            this.app.vault.setConfig('focusNewTab', false);
        }
    
        if (JSON.stringify(this.settings) != originalData) {
            await this.updateSettings({});
        }
    }

    /** 标签页最大宽度应用:宽度按标题内容自适应,没有最小宽度(2026-12-12 用户)。 */
    applyTabWidth(): void {
        const max = Math.max(0, Math.round(Number(this.settings.tabMaxWidth ?? 0) || 0));
        document.body.classList.add('ots-tab-max-width-on');
        if (max > 0) document.body.style.setProperty('--ots-tab-max-width', `${max}px`);
        else document.body.style.removeProperty('--ots-tab-max-width');
        this.watchTabContainers();
        this.fitTabWidths();
    }

    /** 新建标签组/标签页时补挂 MutationObserver;同一个容器只挂一次。 */
    private watchTabContainers(): void {
        if (!this.tabWidthObserver) return;
        for (const container of document.querySelectorAll(MAIN_TAB_CONTAINER_SELECTOR)) {
            if (this.watchedTabContainers.has(container)) continue;
            this.watchedTabContainers.add(container);
            // 只盯标题/图标等内容增删，不盯 class：切换活动标签会改
            // is-active 类，若因此重测，活动标签的关闭按钮会把宽度重新算成
            // 另一套值，标签就随点击来回「抖动」（2026-12-16 用户）。
            this.tabWidthObserver.observe(container, {
                childList: true,
                subtree: true,
                characterData: true,
            });
        }
    }

    /** 标题/标签增删后合并到下一个任务再量,避免布局期间反复回流。 */
    private scheduleTabWidthFit(): void {
        if (this.tabWidthFrame) return;
        // 用 setTimeout 而不是 requestAnimationFrame:Obsidian 窗口在后台
        // 虚拟桌面/最小化时 rAF 会被暂停,新标签会一直没有宽度。
        this.tabWidthFrame = window.setTimeout(() => {
            this.tabWidthFrame = 0;
            this.watchTabContainers();
            this.fitTabWidths();
        }, 16);
    }

    /**
     * 删掉不属于任何叶的标签头。Obsidian 关标签时靠 width/opacity 动画的
     * 结束回调 detach 旧 header；窗口在后台虚拟桌面时动画可能不推进，回调
     * 永远不跑，header 就永久留在标签条上（点关闭「没反应」）。这里加一道
     * 与动画无关的兜底，布局变化后延迟清理一次。
     */
    private scheduleOrphanTabCleanup(): void {
        if (this.orphanTabCleanupTimer) return;
        this.orphanTabCleanupTimer = window.setTimeout(() => {
            this.orphanTabCleanupTimer = 0;
            this.cleanupOrphanTabHeaders();
        }, 350);
    }

    private cleanupOrphanTabHeaders(): void {
        const liveHeaders = this.collectLiveTabHeaders();
        for (const header of document.querySelectorAll<HTMLElement>(MAIN_TAB_HEADER_SELECTOR)) {
            if (!liveHeaders.has(header)) header.detach();
        }
    }

    /** 当前仍挂在 workspace 叶上的主区标签头。 */
    private collectLiveTabHeaders(): Set<HTMLElement> {
        const liveHeaders = new Set<HTMLElement>();
        this.app.workspace.iterateAllLeaves((leaf) => {
            const header = (leaf as unknown as { tabHeaderEl?: HTMLElement }).tabHeaderEl;
            if (header) liveHeaders.add(header);
        });
        return liveHeaders;
    }

    /**
     * 先让每条标签按内容自然展开,量出真实内容宽度,再按设置的最大值封顶。
     * Obsidian 的 tab header 自带 `container-type: inline-size`(内容不参与
     * 内在宽度),所以不能用纯 CSS 的 max-content;这里用一次同步测量。
     */
    private fitTabWidths(): void {
        const max = Math.max(0, Math.round(Number(this.settings.tabMaxWidth ?? 0) || 0));
        // 只处理仍挂在 workspace 叶上的 header。关标签时 Obsidian 会先把
        // 旧 header 换成克隆节点，再给克隆播 width→0 / opacity→0 动画，
        // 动画结束回调里才 detach。克隆不属于任何叶，若在这里 cancel 它的
        // 尺寸动画，结束回调永远不会执行，标签头就会一直留在 DOM 里——
        // 表现就是「点了关闭，标签关不掉」。
        const liveHeaders = this.collectLiveTabHeaders();
        for (const header of document.querySelectorAll<HTMLElement>(MAIN_TAB_HEADER_SELECTOR)) {
            if (!header.isConnected || !liveHeaders.has(header)) continue;
            const title = header.querySelector<HTMLElement>('.workspace-tab-header-inner-title');
            if (!title) continue;
            // Obsidian 打开/关闭标签时会用 Web Animations 播放 width 动画。
            // 窗口在后台虚拟桌面时动画停在 currentTime=0,会压过内联 width,
            // 让标签一直保持 8px。尺寸类动画先取消,再按内容量。
            for (const animation of header.getAnimations()) {
                const effect = animation.effect as KeyframeEffect | null;
                const keyframes = effect?.getKeyframes?.() ?? [];
                if (keyframes.some((k: Keyframe) => 'width' in k || 'height' in k)) animation.cancel();
            }
            // 活动标签才显示关闭按钮；测量时把它也算进去，这样激活/失活
            // 两种状态的宽度一致，不会一点击标签大小就跳一下。
            const close = header.querySelector<HTMLElement>('.workspace-tab-header-inner-close-button');
            const closeStyle = close?.getAttribute('style') ?? null;
            if (close && getComputedStyle(close).display === 'none') {
                close.style.display = 'flex';
                close.style.visibility = 'hidden';
            }
            header.style.flex = '0 0 auto';
            header.style.width = 'max-content';
            header.style.minWidth = 'max-content';
            header.style.maxWidth = 'none';
            // 只认布局盒子的宽度。不能带上 scrollWidth：Obsidian 的 tab header
            // 在 max-content 下仍有 20px 的滚动溢出，会把宽度多算出一个关闭
            // 按钮，既显胖，又让重新测量时出现 176↔174 的来回抖动。
            const natural = Math.ceil(header.getBoundingClientRect().width);
            if (close) {
                if (closeStyle === null) close.removeAttribute('style');
                else close.setAttribute('style', closeStyle);
            }
            const width = max > 0 ? Math.min(natural, max) : natural;
            header.style.width = `${width}px`;
            header.style.minWidth = '0';
            header.style.maxWidth = max > 0 ? `${max}px` : 'none';
            header.style.flex = '0 0 auto';
        }
    }

    async updateSettings(newSettings: Partial<OpenTabSettingsPluginSettings>) {
        const settings = {...this.settings, ...newSettings}

        if (settings.previewTabs == true && !settings.openInNewTab) {
            if (newSettings.previewTabs) throw Error(`Invalid settings: ${JSON.stringify(newSettings)}`)
            settings.previewTabs = false;
        }

        if (
            (settings.modClickBehavior == 'same' && !settings.openInNewTab) ||
            (settings.modClickBehavior == 'noPreview' && !settings.previewTabs) ||
            (settings.modClickBehavior == 'allowDuplicate' && !settings.deduplicateTabs) ||
            (settings.modClickBehavior == "placeAfterActive" && settings.newTabPlacement == "afterActive") ||
            (settings.modClickBehavior == "placeAtBeginning" && settings.newTabPlacement == "beginning") ||
            (settings.modClickBehavior == "placeAtEnd" && settings.newTabPlacement == "end")
        ) {
            if (newSettings.modClickBehavior) throw Error(`Invalid settings: ${JSON.stringify(newSettings)}`)
            settings.modClickBehavior = 'tab'
        }

        Object.assign(this.settings, settings);
        if (!this.settings.previewTabs) {
            this.app.workspace.iterateAllLeaves(l => this.setLeafIsPreview(l, false));
        }
        await this.saveData(this.settings);
        this.applyTabWidth();
    }

    private getAllWindows() {
        const windows = new Set([this.app.workspace.rootSplit?.win ?? window]);
        this.app.workspace.iterateAllLeaves(l => { windows.add(l.getContainer().win) });
        return [...windows];
    }

    private findMatchingLeaves(file: TFile) {
        const matches: WorkspaceLeaf[] = [];
        // 合并宿主内的非文件视图（浏览器 webview 等）走 openFile 链路时 file
        // 可能是 undefined——无文件即无匹配，别炸（2026-11-21 实机探针撞上）。
        if (!file) return matches;
        this.app.workspace.iterateAllLeaves(leaf => {
            // file is the same
            const isFileMatch = leaf.getViewState()?.state?.file == file.path;
            // we only want to switch to another leaf if its a basic file, not if its outgoing-links etc.
            const viewType = leaf.view.getViewType();
            const isTypeMatch = (
                this.app.viewRegistry.getTypeByExtension(file.extension) == viewType ||
                PLUGIN_VIEW_TYPES[file.extension]?.includes(viewType)
            );

            if (isMainLeaf(leaf) && isFileMatch && isTypeMatch) {
                matches.push(leaf);
            }
        });
        return matches;
    }

    /**
     * Gets all tab groups under the given root. Excludes the sidebars (only works for main area and floating windows)
     */
    private getAllTabGroups(root: WorkspaceItem): TabGroup[] {
        const tabGroups: Set<TabGroup> = new Set(); // sets are ordered
        this.app.workspace.iterateAllLeaves(leaf => {
            if (leaf.getRoot() == root) {
                tabGroups.add(leaf.parent as unknown as TabGroup);
            }
        });
        return [...tabGroups];
    }

    /** Mark/unmark a leaf as "edited by the user" (for reuseUnmodifiedTab). */
    private setLeafTouched(leaf: WorkspaceLeaf, touched: boolean) {
        if (leaf.openTabSettings?.touched === touched) return;
        leaf.openTabSettings = {...leaf.openTabSettings, touched};
    }

    /**
     * Whether the leaf holds user edits. Two signals: the touched flag (set via
     * the editor-change event, covers native MarkdownView) and TextFileView.dirty
     * (covers custom editors like the host block editor, whose edit paths funnel
     * into requestSave and clear once the debounced save lands).
     */
    private isLeafEdited(leaf: WorkspaceLeaf): boolean {
        if (leaf.openTabSettings?.touched) return true;
        const view = leaf.view;
        return view instanceof TextFileView && view.dirty === true;
    }

    private setLeafIsPreview(leaf: WorkspaceLeaf, isPreview: boolean) {
        if (leaf.openTabSettings?.isPreview === isPreview) return;

        leaf.openTabSettings = {...leaf.openTabSettings, isPreview};
        leaf.tabHeaderEl.toggleClass("open-tab-settings-is-preview", isPreview);
        if (isPreview) {
            if (!leaf.openTabSettings.eventCleanup) {
                // I've confirmed that the events automatically get cleaned up when the leaf is closed. However we can't
                // use this.registerEvent as that prevents leaf garbage collection. So instead add a cleanup function to
                // the leaf. We'll call that on plugin disable, and after unpreview of a leaf
                leaf.on("pinned-change", this.syncPreviewTabs);
                leaf.openTabSettings.eventCleanup = () => {
                    leaf.off('pinned-change', this.syncPreviewTabs);
                };
            }
            // one preview tab per tab group (this shouldn't trigger under normal circumstances, but with empty tabs
            // there's a few edge cases where createNewLeaf might end up creating 2 preview tabs in a group)
            (leaf.parent as unknown as TabGroup).children.filter(l => l !== leaf).forEach(l => this.setLeafIsPreview(l, false));
        } else if (leaf.openTabSettings.eventCleanup) {
            leaf.openTabSettings.eventCleanup();
            delete leaf.openTabSettings?.eventCleanup;
        }
    }

    /** Removes preview from any pinned tabs or non main tabs */
    private syncPreviewTabs = () => {
        this.app.workspace.iterateAllLeaves(l => {
            if (!isMainLeaf(l) || l.pinned) {
                this.setLeafIsPreview(l, false);
            }
        })
    }

    /**
     * Custom variant of the internal workspace.createLeafInTabGroup function that follows our new tab placement logic.
     * @param focus Whether to focus the new tab. If undefined focus based on focusNewTab config
     */
    private createNewLeaf(focus?: boolean, override: Partial<OpenTabSettingsPluginSettings & {replaceEmptyTabs: boolean}> = {}) {
        const workspace = this.app.workspace;
        focus = focus ?? this.app.vault.getConfig('focusNewTab') as boolean;
        const settings = {...this.settings, replaceEmptyTabs: true, ...override};

        // 只在主工作区/浮窗选叶（2026-12-10 用户报「有时会在左侧栏打开新标签页」）：
        // 无参 getMostRecentLeaf() 可能把侧栏叶算进来，随后 Platform.isPhone
        // 分支又强制 group=activeTabGroup，新标签就落进左侧栏。优先用当前
        // 主区叶（保留浮窗语义），侧栏焦点时退回 rootSplit。
        const focused = workspace.activeLeaf;
        const focusedMain = focused && isMainLeaf(focused) ? focused : null;
        const activeLeaf = focusedMain
            ?? workspace.getMostRecentLeaf(workspace.rootSplit)
            // 刚 reload/布局恢复中可能尚无焦点叶(2026-11-19:attach E2E 实测必抛
            // "No tab group found")——退化取布局树首叶。**注意:1.15.1 的
            // Workspace 已移除 getLeaves()**(原型 86 方法实测无此键,typings
            // 1.14.4 仍文档)——workspace.getLeaves() 在运行时是 undefined,
            // 必须走 rootSplit 树行走。
            ?? firstLayoutLeaf(workspace)
            // 主区确实一个叶都没有时退回旧行为，宁可位置不理想也别抛错。
            ?? workspace.getMostRecentLeaf();
        if (!activeLeaf) throw new Error("No tab group found.");
        const root = activeLeaf.getRoot();
        const activeTabGroup = activeLeaf.parent as unknown as TabGroup;
        let group: TabGroup|undefined;
        let index: number|undefined;

        if (settings.newTabTabGroupPlacement == "same" || Platform.isPhone) {
            group = activeTabGroup;
        } else {
            const tabGroups = this.getAllTabGroups(root);
            if (settings.newTabTabGroupPlacement == "opposite") {
                group = tabGroups.filter(g => g !== activeTabGroup).at(-1) ?? activeTabGroup;
            } else if (settings.newTabTabGroupPlacement == "first") {
                group = tabGroups.at(0) ?? activeTabGroup;
            } else  { // if (settings.newTabTabGroupPlacement == "last") {
                group = tabGroups.at(-1) ?? activeTabGroup;
            }
        }

        if (group == activeTabGroup) {
            if (settings.newTabPlacement == "afterPinned") {
                const lastPinnedIndex = group.children.findLastIndex(l => l.pinned);
                index = lastPinnedIndex >= 0 ? lastPinnedIndex + 1 : group.currentTab + 1;
            } else if (settings.newTabPlacement == "beginning") {
                index = 0;
            } else if (settings.newTabPlacement == "end") {
                index = group.children.length;
            } else { // if (settings.newTabPlacement == "afterActive") {
                index = group.currentTab + 1;
            }
        } else {
            if (settings.newTabPlacement == "beginning") {
                index = 0
            } else {
                index = group.children.length;
            }
        }

        let newLeaf: WorkspaceLeaf|undefined;

        // This is default Obsidian behavior, if active leaf is empty new tab replaces it instead of making a new one.
        if (settings.replaceEmptyTabs && isEmptyLeaf(activeLeaf) && activeLeaf.canNavigate()) {
            newLeaf = activeLeaf;
        }

        const leafToDisplace = group.children[Math.min(index, group.children.length - 1)];
        if (!newLeaf && settings.replaceEmptyTabs && isEmptyLeaf(leafToDisplace) && leafToDisplace.canNavigate()) {
            // we re-use empty tabs more aggressively than default Obsidian. If the tab at the new location is empty,
            // re-use it instead of creating a new one.
            newLeaf = leafToDisplace;
        }

        if (!newLeaf && settings.previewTabs) {
            // ignore index and use preview tab in group if there is one
            newLeaf = group.children.find(l => l.openTabSettings?.isPreview);
        }

        if (!newLeaf) {
            newLeaf = new (WorkspaceLeaf as new (app: App) => WorkspaceLeaf)(this.app);
            const currentTab = group.currentTab;
            // If new tab is inserted before the currently tab in a group, and we aren't setting the new tab active, we
            // need to update the selected tab so that group.currentTab index still points to the original active tab
            group.insertChild(index, newLeaf as unknown as WorkspaceItem);
            if (index <= currentTab && (group != activeTabGroup || !focus)) {
                group.selectTabIndex(currentTab + 1);
            } else {
                group.selectTabIndex(group.currentTab); // make sure to trigger an update.
            }
        }

        this.setLeafIsPreview(newLeaf, settings.previewTabs);
        if (focus) {
            workspace.setActiveLeaf(newLeaf);
        }

        return newLeaf;
    }

    /**
     * Custom implementation of getUnpinnedLeaf that implements our new tab placement behavior when making new tabs,
     * e.g. when the active tab is pinned.
     */
    private getUnpinnedLeaf(focus = true, override: Partial<OpenTabSettingsPluginSettings> = {}) {
        const workspace = this.app.workspace;
        const settings = {...this.settings, ...override};

        const activeLeaf = workspace.getActiveViewOfType(View)?.leaf;
        // 侧栏叶也是 View，且部分视图 canNavigate()=true（搜索、书签等）。
        // 不设防的话，焦点在左侧栏时普通点击会把文件直接开进侧栏叶，或把
        // 侧栏叶当成复用目标（2026-12-10 用户报「有时在左侧栏打开新标签页」）。
        const activeMainLeaf = activeLeaf && isMainLeaf(activeLeaf) ? activeLeaf : null;
        if (activeMainLeaf?.canNavigate()) {
            // reuseUnmodifiedTab: reuse the active tab only if it hasn't been edited; if it has
            // unsaved edits, open the file in a new tab instead of clobbering the current one.
            if (!settings.reuseUnmodifiedTab || !this.isLeafEdited(activeMainLeaf)) {
                return activeMainLeaf;
            }
            return this.createNewLeaf(focus, settings);
        }

        // 侧栏 div 的 iterateLeaves 里也可能有 canNavigate() 的叶；普通打开
        // 一律从主区找可复用叶，找不到再在主区新建。
        const container = activeMainLeaf?.getContainer() ?? workspace.rootSplit;

        let leaf: WorkspaceLeaf|null = null;
        workspace.iterateLeaves(container, (l) => {
          if (l.canNavigate()) {
            const group = l.parent as unknown as TabGroup;
            if (
                group &&
                (group.children[group.currentTab] === l || (group instanceof WorkspaceTabs && group.isStacked)) &&
                (!leaf || leaf.activeTime < l.activeTime)
            ) {
              // reuseUnmodifiedTab: never hand back a tab with unsaved edits —
              // same rule as the canNavigate branch above. Clicking the file
              // explorer moves focus to a sidebar leaf (canNavigate()=false),
              // which lands here; without this check the "most recent
              // navigable leaf" is exactly the tab the user is editing, and
              // openFile clobbers it in place. Skipped edited candidates fall
              // through to an unedited tab, or to createNewLeaf if none is left.
              if (settings.reuseUnmodifiedTab && this.isLeafEdited(l)) {
                return;
              }
              leaf = l;
            }
          }
        });

        if (!leaf) {
            leaf = this.createNewLeaf(focus, settings);
        } else if (focus) {
            workspace.setActiveLeaf(leaf);
        }

        return leaf;
    }
}
