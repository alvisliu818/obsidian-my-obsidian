/**
 * 新标签页（启动台）——接管 Obsidian 主区标签条的「+」，打开一个自定义页：
 * 搜索（库内文件 + 已挂载的库外文件）、固定、最近打开、收藏。
 *
 * 数据层完全复用虚拟树已有的 recentOpen / favorites；「固定」是与 favorites
 * 同形状的另一组条目（newTabPinned），在树行右键菜单里切换。页面不依赖任何
 * 框架，事件全部委托到本视图自己的 DOM，关闭时逐个摘掉。
 *
 * 2026-12-01 参考思源版 start-tab 完善：顶部增加新建笔记/刷新入口，分区内
 * 支持名称/类型/时间排序，右键菜单补齐新标签页打开、分栏、复制路径和
 * 固定/收藏切换；搜索建议里加入「新建笔记」「在 Obsidian 中搜索」和
 * （可配置的）「网页搜索」兜底项。
 */

import {
  ItemView,
  Menu,
  Notice,
  setIcon,
  prepareFuzzySearch,
  TFile,
  type App,
  type TAbstractFile,
  type WorkspaceLeaf,
  type WorkspaceTabs,
} from 'obsidian';
import type VirtualTreePlugin from '../main';
import {
  isDirectory,
  exists,
  joinAbs,
  scanExternal,
} from '../features/extFs';
import type { MountNode } from '../features/mountFilter';
import {
  isFavorited,
  removeFavorite,
  toggleFavorite,
  type FavoriteEntry,
} from '../features/favorites';
import {
  baseNameOf,
  extOfPath,
  resolveMountForAbs,
  type RecentOpenEntry,
} from './recentOpen';
import {
  isMergedMount,
  mergedSourcePaths,
  mountDisplayName,
  VAULT_ROOT_MOUNT_ID,
} from '../types';
import { mergedAbsForRel, pickMergedEntries, type MergeLayerGroup } from '../features/mergedMount';
import { vaultJoinPath } from '../features/vaultFs';
import { openExternalUrl } from '../features/linkMount';
import { iconForEntry } from '../features/iconTheme';
import { buildWebSearchUrl } from './newTabSearch';
import { createVaultNoteWithTemplate } from '../../../shared/newNoteTemplate';

export const VIEW_TYPE_NEW_TAB = 'vt-new-tab';

/** 跨 reload 存活的劫持句柄：模块 disable/enable 后不能留下两份监听。 */
const HIJACK_STATE_KEY = '__vtNewTabHijackState__';

/** 固定 / 最近打开 / 收藏三个分区；顺序串里未知项忽略、缺失项补末尾。 */
const SECTION_KEYS = ['pinned', 'recent', 'favorites'] as const;
type SectionKey = (typeof SECTION_KEYS)[number];

/** 最近打开只放最近的 20 条；全量仍在 recentOpen 里，供侧栏面板使用。 */
const RECENT_LIMIT = 20;
const SUGGEST_LIMIT = 30;

interface HijackState {
  handler?: (e: MouseEvent) => void;
}

interface LaunchEntry {
  kind: 'vault' | 'ext';
  /** 库内相对路径；库外绝对路径。 */
  path: string;
  name: string;
  sub: string;
  isDir: boolean;
  /** 收藏/固定条目来源的挂载 id（库外打开失败时用于提示）。 */
  mountId?: string;
  /** 挂载内相对路径；有它时固定/收藏去重不依赖路径反推。 */
  rel?: string;
  /** 条目加入/打开时间，用于「时间倒序」排序。 */
  ts?: number;
}

interface IndexedEntry extends LaunchEntry {
  searchText: string;
}

/** 搜索建议：真实条目 + 兜底动作（新建笔记 / 库内全文搜索 / 网页搜索）。 */
type Suggestion =
  | { kind: 'entry'; entry: LaunchEntry }
  | { kind: 'create'; query: string }
  | { kind: 'search'; query: string }
  | { kind: 'web'; query: string };

/** 顺序串解析：未知项忽略、重复项只留第一次、缺失项按默认顺序补末尾。 */
function resolveSectionOrder(raw?: string): SectionKey[] {
  const out: SectionKey[] = [];
  for (const part of String(raw || '').split(/[,，\s]+/)) {
    const key = part.trim().toLowerCase() as SectionKey;
    if (SECTION_KEYS.includes(key) && !out.includes(key)) out.push(key);
  }
  for (const key of SECTION_KEYS) {
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/*
 * ------------------------------------------------------------------
 * 打开 / 劫持
 * ------------------------------------------------------------------
 */

/** 把「+」所在的标签条映射回 Obsidian 的 WorkspaceTabs，从而在**所点的那一组**里建叶。 */
function tabGroupOf(app: App, container: HTMLElement | null): WorkspaceTabs | null {
  if (!container) return null;
  let group: WorkspaceTabs | null = null;
  app.workspace.iterateAllLeaves((leaf) => {
    if (group) return;
    const header = (leaf as WorkspaceLeaf & { tabHeaderEl?: HTMLElement }).tabHeaderEl;
    if (header?.closest('.workspace-tab-header-container') === container) {
      group = leaf.parent as WorkspaceTabs;
    }
  });
  return group;
}

/** 主区最近标签组：无参 getLeaf('tab') 在移动端可能落到抽屉/侧栏的组里，
 *  启动台必须固定回主区（2026-12-10 用户报「有时会在左侧栏打开新标签页」）。 */
function mainAreaTabGroup(app: App): WorkspaceTabs | null {
  try {
    const ws = app.workspace;
    const leaf = ws.getMostRecentLeaf?.(ws.rootSplit) ?? null;
    const group = leaf?.parent as WorkspaceTabs | null;
    return group && Array.isArray(group.children) ? group : null;
  } catch {
    return null;
  }
}

/** 打开启动台。command / 启动走单例复用；点「+」走 newTab（复用宿主建出的空叶）。 */
export async function openNewTab(
  plugin: VirtualTreePlugin,
  opts?: { newTab?: boolean; group?: WorkspaceTabs | null },
): Promise<void> {
  const { workspace } = plugin.app;
  if (!opts?.newTab) {
    // 只复用主区的启动台；侧栏里残留的旧叶直接清掉，避免它一直挂在
    // 左侧栏（历史版本 getLeaf('tab') 在抽屉里建过叶）。
    const existing = workspace
      .getLeavesOfType(VIEW_TYPE_NEW_TAB)
      .find((l) => l.getRoot?.() === workspace.rootSplit);
    if (existing) {
      workspace.revealLeaf(existing);
      return;
    }
    for (const stray of workspace.getLeavesOfType(VIEW_TYPE_NEW_TAB)) {
      if (stray.getRoot?.() !== workspace.rootSplit) stray.detach();
    }
  }
  let leaf: WorkspaceLeaf | null = null;
  if (opts?.group) {
    try {
      // 1.15 实测存在，签名 createLeafInTabGroup(tabs)；原生「+」就走这条路。
      leaf = (workspace as unknown as {
        createLeafInTabGroup: (group: WorkspaceTabs) => WorkspaceLeaf;
      }).createLeafInTabGroup(opts.group);
    } catch (e) {
      console.warn('[virtual-tree] createLeafInTabGroup failed', e);
    }
  }
  if (!leaf) {
    // 没指定组（命令面板 / 启动自动打开）时固定主区，不跟 activeLeaf 走。
    const group = mainAreaTabGroup(plugin.app);
    if (group) {
      try {
        leaf = (workspace as unknown as {
          createLeafInTabGroup: (group: WorkspaceTabs) => WorkspaceLeaf;
        }).createLeafInTabGroup(group);
      } catch (e) {
        console.warn('[virtual-tree] createLeafInTabGroup(main) failed', e);
      }
    }
  }
  if (!leaf) leaf = workspace.getLeaf('tab');
  await leaf.setViewState({ type: VIEW_TYPE_NEW_TAB, active: true });
  workspace.revealLeaf(leaf);
}

/** 清掉侧栏里残留的宿主空标签（type=empty）。历史布局/原生「+」可能在
 *  左侧栏留下一个「新标签页」，它没有导航能力，只会让用户以为开错了地方。
 *  只清理同组还有其他叶子的情况，避免把整个侧栏组拆没。 */
export function closeStrayEmptySidebarTabs(app: App): number {
  let closed = 0;
  for (const leaf of app.workspace.getLeavesOfType('empty')) {
    const root = leaf.getRoot?.() as { containerEl?: HTMLElement } | undefined;
    const cls = root?.containerEl?.classList;
    const inSidebar = !!cls && (
      cls.contains('mod-left-split') ||
      cls.contains('mod-right-split') ||
      (cls.contains('workspace-drawer') && (cls.contains('mod-left') || cls.contains('mod-right')))
    );
    if (!inSidebar) continue;
    const siblings = (leaf.parent as unknown as { children?: unknown[] } | null)?.children;
    if (!Array.isArray(siblings) || siblings.length <= 1) continue;
    leaf.detach();
    closed++;
  }
  return closed;
}

/**
 * 捕获阶段拦标签条的「+」：与思源版本同一哲学（不新增按钮，直接接管宿主
 * 入口）。侧栏（桌面 .mod-left-split/.mod-right-split、移动端 .workspace-drawer）
 * 的「+」不再原地建一个空标签，而是把启动台开到主区——侧栏里的「新标签页」
 * 没有任何用途，还容易误触（2026-12-10 用户报「有时会在左侧栏打开新标签页」）。
 * 带修饰键/中键放行，保留原生多开行为。
 */
export function installNewTabHijack(plugin: VirtualTreePlugin, isEnabled: () => boolean): () => void {
  const state = ((document as unknown as Record<string, HijackState>)[HIJACK_STATE_KEY] ??= {});
  if (state.handler) document.removeEventListener('click', state.handler, true);
  const handler = (e: MouseEvent): void => {
    if (!isEnabled() || e.defaultPrevented || e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    const btn = target?.closest?.('.workspace-tab-header-new-tab') as HTMLElement | null;
    if (!btn) return;
    const container = btn.closest('.workspace-tab-header-container') as HTMLElement | null;
    if (!container) return;
    e.preventDefault();
    e.stopPropagation();
    const sidebar = container.closest('.mod-left-split, .mod-right-split, .workspace-drawer');
    // 侧栏「+」不给 group，让 openNewTab 固定选主区组。
    const group = sidebar ? null : tabGroupOf(plugin.app, container);
    void openNewTab(plugin, { newTab: true, group });
  };
  state.handler = handler;
  document.addEventListener('click', handler, true);
  return () => {
    document.removeEventListener('click', handler, true);
    if (state.handler === handler) state.handler = undefined;
  };
}

/*
 * ------------------------------------------------------------------
 * 视图
 * ------------------------------------------------------------------
 */

export class NewTabView extends ItemView {
  private searchEl!: HTMLInputElement;
  private suggestEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private hintEl!: HTMLElement;
  private index: IndexedEntry[] | null = null;
  private suggestions: Suggestion[] = [];
  private activeSuggestion = 0;
  private inputTimer = 0;

  constructor(leaf: WorkspaceLeaf, private plugin: VirtualTreePlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_NEW_TAB;
  }

  getDisplayText(): string {
    return '新标签页';
  }

  getIcon(): string {
    return 'plus';
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('vt-newtab-view');
    const root = this.contentEl.createDiv({ cls: 'vt-newtab' });
    const hero = root.createDiv({ cls: 'vt-newtab__hero' });
    hero.createDiv({ cls: 'vt-newtab__title', text: '新标签页' });
    hero.createDiv({ cls: 'vt-newtab__subtitle', text: '搜索 · 固定 · 最近打开 · 收藏' });

    const bar = root.createDiv({ cls: 'vt-newtab__bar' });
    const box = bar.createDiv({ cls: 'vt-newtab__search' });
    const icon = box.createSpan({ cls: 'vt-newtab__search-icon' });
    setIcon(icon, 'search');
    this.searchEl = box.createEl('input', {
      cls: 'vt-newtab__input',
      type: 'text',
      attr: { placeholder: '搜索文件或笔记（↑↓ 选择，回车打开；Ctrl+Enter 搜索网页）' },
    });
    this.searchEl.addEventListener('input', this.onSearchInput);
    this.searchEl.addEventListener('keydown', this.onSearchKeyDown);

    const actions = bar.createDiv({ cls: 'vt-newtab__actions' });
    const newBtn = actions.createEl('button', {
      cls: 'vt-newtab__btn vt-newtab__btn--primary vt-newtab__btn--icon',
      attr: { title: '新建笔记', 'aria-label': '新建笔记' },
    });
    const newIcon = newBtn.createSpan({ cls: 'vt-newtab__btn-icon' });
    setIcon(newIcon, 'plus');
    newBtn.addEventListener('click', () => this.newNote());

    const webBtn = actions.createEl('button', {
      cls: 'vt-newtab__btn vt-newtab__btn--icon',
      attr: {
        title: '用搜索框关键词搜索网页；留空则打开搜索首页',
        'aria-label': '网页搜索',
      },
    });
    const webIcon = webBtn.createSpan({ cls: 'vt-newtab__btn-icon' });
    setIcon(webIcon, 'globe');
    webBtn.addEventListener('click', () => this.searchWebFromInput());

    const refreshBtn = actions.createEl('button', {
      cls: 'vt-newtab__btn vt-newtab__btn--icon',
      attr: { title: '刷新列表与索引', 'aria-label': '刷新列表与索引' },
    });
    setIcon(refreshBtn, 'refresh-cw');
    refreshBtn.addEventListener('click', () => this.refreshAll());

    const pinBtn = actions.createEl('button', {
      cls: 'vt-newtab__btn vt-newtab__btn--icon',
      attr: { title: '固定当前文件', 'aria-label': '固定当前文件' },
    });
    setIcon(pinBtn, 'pin');
    pinBtn.addEventListener('click', () => this.pinCurrentFile());

    this.suggestEl = root.createDiv({ cls: 'vt-newtab__suggest' });
    this.suggestEl.style.display = 'none';
    this.hintEl = root.createDiv({ cls: 'vt-newtab__hint' });
    this.bodyEl = root.createDiv({ cls: 'vt-newtab__body' });
    this.render();
  }

  async onClose(): Promise<void> {
    if (this.inputTimer) window.clearTimeout(this.inputTimer);
    this.inputTimer = 0;
    this.contentEl.empty();
  }

  /** 供插件侧在收藏/固定/最近打开变化后调用。正在输入的搜索框不被重绘打断。 */
  render(): void {
    if (!this.bodyEl) return;
    this.bodyEl.empty();
    const s = this.plugin.settings;
    const enabled: Record<SectionKey, boolean> = {
      pinned: s.newTabShowPinned !== false,
      recent: s.newTabShowRecent !== false,
      favorites: s.newTabShowFavorites !== false,
    };
    const builders: Record<SectionKey, () => void> = {
      pinned: () => this.renderPinned(),
      recent: () => this.renderRecent(),
      favorites: () => this.renderFavorites(),
    };
    let count = 0;
    for (const key of resolveSectionOrder(s.newTabSectionOrder)) {
      if (!enabled[key]) continue;
      builders[key]();
      count++;
    }
    if (!count) {
      this.bodyEl.createDiv({
        cls: 'vt-newtab__empty',
        text: '所有分区都已隐藏，可在虚拟树设置里重新开启',
      });
    }
    this.hintEl.textContent = this.index ? `已索引 ${this.index.length} 个条目` : '';
  }

  // ------------------------------ 分区 ------------------------------

  private favoriteToEntry(fav: FavoriteEntry): LaunchEntry | null {
    const mounts = this.plugin.settings.externalMounts ?? [];
    if (fav.mountId === VAULT_ROOT_MOUNT_ID) {
      return {
        kind: 'vault',
        path: fav.rel,
        name: fav.name,
        sub: fav.rel,
        isDir: fav.isDir,
        mountId: fav.mountId,
        rel: fav.rel,
        ts: fav.ts,
      };
    }
    const mount = mounts.find((m) => m.id === fav.mountId);
    if (!mount) return null;
    if (mount.kind === 'vault') {
      const path = vaultJoinPath(mount, fav.rel);
      return {
        kind: 'vault',
        path,
        name: fav.name,
        sub: path,
        isDir: fav.isDir,
        mountId: mount.id,
        rel: fav.rel,
        ts: fav.ts,
      };
    }
    return {
      kind: 'ext',
      path:
        mergedAbsForRel(mount, fav.rel, fav.isDir ? 'dir' : 'file') ??
        joinAbs(mount.path, fav.rel),
      name: fav.name,
      sub: `${mountDisplayName(mount)} / ${fav.rel}`,
      isDir: fav.isDir,
      mountId: mount.id,
      rel: fav.rel,
      ts: fav.ts,
    };
  }

  private recentToEntry(rec: RecentOpenEntry): LaunchEntry {
    const name = baseNameOf(rec.path);
    let sub = rec.path;
    const mount = resolveMountForAbs(
      (this.plugin.settings.externalMounts ?? []).filter((m) => m.enabled),
      rec.path,
    );
    if (rec.kind === 'ext' && mount) {
      sub = `${mountDisplayName(mount.mount)} / ${mount.rel}`;
    }
    return {
      kind: rec.kind,
      path: rec.path,
      name,
      sub,
      isDir: false,
      mountId: mount?.mount.id,
      rel: mount?.rel,
      ts: rec.at,
    };
  }

  private renderPinned(): void {
    const entries = (this.plugin.settings.newTabPinned ?? [])
      .map((f) => this.favoriteToEntry(f))
      .filter((e): e is LaunchEntry => !!e);
    this.renderSection('pinned', '固定', 'pin', entries, true);
  }

  private renderRecent(): void {
    const entries = (this.plugin.settings.recentOpen ?? [])
      .slice(0, RECENT_LIMIT)
      .map((r) => this.recentToEntry(r));
    this.renderSection('recent', '最近打开', 'history', entries, false);
  }

  private renderFavorites(): void {
    const entries = (this.plugin.settings.favorites ?? [])
      .map((f) => this.favoriteToEntry(f))
      .filter((e): e is LaunchEntry => !!e);
    this.renderSection('favorites', '收藏', 'star', entries, true);
  }

  private sortEntries(entries: LaunchEntry[], mode: string | undefined): LaunchEntry[] {
    if (mode === 'name') {
      return entries.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    }
    if (mode === 'type') {
      return entries.slice().sort(
        (a, b) =>
          extOfPath(a.path).localeCompare(extOfPath(b.path)) ||
          a.name.localeCompare(b.name, 'zh-CN'),
      );
    }
    return entries
      .slice()
      .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0) || a.name.localeCompare(b.name, 'zh-CN'));
  }

  /**
   * 新标签页条目图标复用虚拟树的 iconForEntry：优先命中扩展市场/社区图标
   * 主题，没有主题时回退到与树相同的 📄/📁，避免两处图标风格不一致。
   */
  private entryIcon(entry: LaunchEntry): HTMLElement {
    return iconForEntry(this.plugin.app, {
      name: entry.name,
      isDir: entry.isDir,
      mountPath: '',
      rel: entry.kind === 'vault' ? entry.path : entry.rel || entry.path,
      collapsed: true,
      fallback: entry.isDir ? '📁' : '📄',
    });
  }

  private renderSection(
    key: SectionKey,
    title: string,
    iconName: string,
    entries: LaunchEntry[],
    removable: boolean,
  ): void {
    const sorted = this.sortEntries(entries, this.plugin.settings.newTabItemSort);
    const sec = this.bodyEl.createDiv({ cls: 'vt-newtab__section' });
    sec.dataset.section = key;
    const head = sec.createDiv({ cls: 'vt-newtab__section-head' });
    const iconEl = head.createSpan({ cls: 'vt-newtab__section-icon' });
    setIcon(iconEl, iconName);
    head.createSpan({ cls: 'vt-newtab__section-title', text: title });
    head.createSpan({ cls: 'vt-newtab__count', text: String(sorted.length) });

    const list = sec.createDiv({
      cls: key === 'pinned' ? 'vt-newtab__grid' : 'vt-newtab__list',
    });
    if (!sorted.length) {
      list.createDiv({
        cls: 'vt-newtab__empty',
        text:
          key === 'recent'
            ? '暂无最近打开的文件'
            : key === 'pinned'
              ? '还没有固定内容，可在虚拟树右键「固定到新标签页」'
              : '还没有收藏，可在虚拟树右键「收藏」',
      });
      return;
    }
    for (const entry of sorted) {
      const row = list.createDiv({ cls: 'vt-newtab__item' });
      row.setAttribute('title', entry.sub);
      row.dataset.path = entry.path;
      const fileIcon = row.createSpan({ cls: 'vt-newtab__item-icon' });
      fileIcon.appendChild(this.entryIcon(entry));
      const text = row.createDiv({ cls: 'vt-newtab__item-text' });
      text.createDiv({ cls: 'vt-newtab__item-name', text: entry.name });
      text.createDiv({ cls: 'vt-newtab__item-sub', text: entry.sub });
      row.addEventListener('click', () => void this.openEntry(entry));
      if (removable) {
        const remove = row.createSpan({ cls: 'vt-newtab__item-remove', attr: { title: '移除' } });
        setIcon(remove, 'x');
        remove.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.removeEntry(key, entry);
        });
      }
      row.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        this.showEntryMenu(ev, key, entry);
      });
    }
  }

  private favoriteOf(entry: LaunchEntry): FavoriteEntry | null {
    if (entry.kind === 'vault') {
      if (entry.mountId && entry.rel) {
        return {
          mountId: entry.mountId,
          rel: entry.rel,
          name: entry.name,
          isDir: entry.isDir,
          ts: entry.ts ?? Date.now(),
        };
      }
      return {
        mountId: VAULT_ROOT_MOUNT_ID,
        rel: entry.path,
        name: entry.name,
        isDir: entry.isDir,
        ts: entry.ts ?? Date.now(),
      };
    }
    if (entry.mountId && entry.rel) {
      return {
        mountId: entry.mountId,
        rel: entry.rel,
        name: entry.name,
        isDir: entry.isDir,
        ts: entry.ts ?? Date.now(),
      };
    }
    const hit = resolveMountForAbs(
      (this.plugin.settings.externalMounts ?? []).filter((m) => m.enabled),
      entry.path,
    );
    if (hit) {
      return {
        mountId: hit.mount.id,
        rel: hit.rel,
        name: entry.name,
        isDir: entry.isDir,
        ts: entry.ts ?? Date.now(),
      };
    }
    return null;
  }

  private removeEntry(key: SectionKey, entry: LaunchEntry): void {
    if (key === 'recent') {
      this.removeRecentEntry(entry);
      return;
    }
    const fav = this.favoriteOf(entry);
    if (!fav) return;
    const list = key === 'pinned' ? this.plugin.settings.newTabPinned ?? [] : this.plugin.settings.favorites ?? [];
    if (key === 'pinned') this.plugin.settings.newTabPinned = removeFavorite(list, fav.mountId, fav.rel);
    else this.plugin.settings.favorites = removeFavorite(list, fav.mountId, fav.rel);
    void this.plugin.saveSettings().then(() => this.plugin.refreshNewTabViews());
  }

  private async toggleGroup(group: 'pinned' | 'favorites', entry: LaunchEntry, fav: FavoriteEntry): Promise<void> {
    const list = group === 'pinned'
      ? this.plugin.settings.newTabPinned ?? []
      : this.plugin.settings.favorites ?? [];
    const result = toggleFavorite(list, fav);
    if (group === 'pinned') this.plugin.settings.newTabPinned = result.list;
    else this.plugin.settings.favorites = result.list;
    await this.plugin.saveSettings();
    this.plugin.refreshNewTabViews();
    new Notice(
      group === 'pinned'
        ? result.added
          ? `已固定「${entry.name}」到新标签页`
          : `已取消固定「${entry.name}」`
        : result.added
          ? `已收藏「${entry.name}」`
          : `已取消收藏「${entry.name}」`,
    );
  }

  private removeRecentEntry(entry: LaunchEntry): void {
    this.plugin.settings.recentOpen = (this.plugin.settings.recentOpen ?? []).filter(
      (rec) => !(rec.kind === entry.kind && rec.path === entry.path),
    );
    void this.plugin.saveSettings().then(() => this.plugin.refreshNewTabViews());
    new Notice(`已从最近打开中移除「${entry.name}」`);
  }

  private async openEntry(
    entry: LaunchEntry,
    opts?: { newLeaf?: boolean; split?: boolean },
  ): Promise<void> {
    if (entry.isDir) {
      if (entry.kind === 'vault') this.revealVaultEntry(entry);
      else new Notice('文件夹请在虚拟树面板中打开');
      return;
    }
    if (entry.kind === 'vault') {
      if (opts?.split) {
        const file = this.app.vault.getAbstractFileByPath(entry.path);
        if (file instanceof TFile) {
          const leaf = this.app.workspace.getLeaf('split');
          await leaf.openFile(file);
          this.app.workspace.setActiveLeaf(leaf, { focus: true });
          return;
        }
      }
      await this.app.workspace.openLinkText(entry.path, '', opts?.newLeaf === true);
      return;
    }
    const mounts = (this.plugin.settings.externalMounts ?? []).filter((m) => m.enabled);
    const hit = resolveMountForAbs(mounts, entry.path);
    if (!hit) {
      new Notice('该文件不在任何已启用挂载内');
      return;
    }
    const node: MountNode = {
      name: entry.name,
      rel: entry.rel ?? hit.rel ?? baseNameOf(entry.path),
      abs: entry.path,
      isDir: entry.isDir,
      children: [],
    };
    await this.plugin.openExternalEntry(hit.mount, node, {
      paneMode: opts?.split ? 'split' : opts?.newLeaf ? 'tab' : undefined,
    });
  }

  private revealVaultEntry(entry: LaunchEntry): void {
    const file = this.app.vault.getAbstractFileByPath(entry.path) as TAbstractFile | null;
    if (!file) {
      new Notice('文件不存在');
      return;
    }
    const leaf = this.app.workspace.getLeavesOfType('file-explorer')[0];
    if (!leaf) {
      new Notice('文件列表未打开');
      return;
    }
    this.app.workspace.revealLeaf(leaf);
    const view = leaf.view as unknown as { revealInFolder?: (f: TAbstractFile) => void };
    if (typeof view.revealInFolder === 'function') view.revealInFolder(file);
    else new Notice('当前文件列表不支持定位');
  }

  private copyText(text: string): void {
    void navigator.clipboard
      .writeText(text)
      .then(() => new Notice('路径已复制'))
      .catch(() => new Notice('复制路径失败'));
  }

  private showEntryMenu(ev: MouseEvent, key: SectionKey, entry: LaunchEntry): void {
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle('打开')
        .setIcon('file')
        .onClick(() => void this.openEntry(entry)),
    );
    if (!entry.isDir) {
      menu.addItem((item) =>
        item
          .setTitle('在新标签页打开')
          .setIcon('external-link')
          .onClick(() => void this.openEntry(entry, { newLeaf: true })),
      );
      menu.addItem((item) =>
        item
          .setTitle('在右侧打开')
          .setIcon('panel-right')
          .onClick(() => void this.openEntry(entry, { split: true })),
      );
    } else if (entry.kind === 'vault') {
      menu.addItem((item) =>
        item
          .setTitle('在文件列表中定位')
          .setIcon('folder')
          .onClick(() => this.revealVaultEntry(entry)),
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle('复制路径')
        .setIcon('copy')
        .onClick(() => this.copyText(entry.path)),
    );
    if (entry.kind === 'vault' && !entry.isDir) {
      menu.addItem((item) =>
        item
          .setTitle('在文件列表中定位')
          .setIcon('folder')
          .onClick(() => this.revealVaultEntry(entry)),
      );
    }

    const fav = this.favoriteOf(entry);
    if (fav) {
      menu.addSeparator();
      const pinned = isFavorited(this.plugin.settings.newTabPinned ?? [], fav.mountId, fav.rel);
      menu.addItem((item) =>
        item
          .setTitle(pinned ? '取消固定到新标签页' : '固定到新标签页')
          .setIcon('pin')
          .onClick(() => void this.toggleGroup('pinned', entry, fav)),
      );
      const favorited = isFavorited(this.plugin.settings.favorites ?? [], fav.mountId, fav.rel);
      menu.addItem((item) =>
        item
          .setTitle(favorited ? '取消收藏' : '收藏')
          .setIcon('star')
          .onClick(() => void this.toggleGroup('favorites', entry, fav)),
      );
    }

    if (key === 'recent') {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle('从最近打开中移除')
          .setIcon('x')
          .onClick(() => this.removeRecentEntry(entry)),
      );
    }
    menu.showAtMouseEvent(ev);
  }

  /** 顶部按钮：新建笔记并套用同一个 Templater 模板。 */
  private newNote(): void {
    void createVaultNoteWithTemplate(this.app, {
      templatePath: this.plugin.settings.mountNewNoteTemplate,
      newLeaf: 'tab',
      activate: true,
    }).catch((e) => new Notice(`新建笔记失败：${(e as Error)?.message ?? '未知错误'}`));
  }

  /** 搜索建议里的「新建笔记」：按关键词创建，重名由 Obsidian 的文件管理器处理。 */
  private async createNoteFromQuery(query: string): Promise<void> {
    const safe = query
      .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    const name = safe || '未命名';
    try {
      const file = await createVaultNoteWithTemplate(this.app, {
        folder: this.app.vault.getRoot(),
        baseName: name,
        templatePath: this.plugin.settings.mountNewNoteTemplate,
        open: false,
      });
      const leaf = this.app.workspace.getLeaf('tab');
      await leaf.openFile(file);
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
    } catch (e) {
      new Notice(`新建笔记失败：${(e as Error)?.message ?? '未知错误'}`);
    }
  }

  /** 搜索建议里的「在库内搜索」：打开原生搜索视图并带入关键词。 */
  private async openGlobalSearch(query: string): Promise<void> {
    try {
      const leaf = this.app.workspace.getLeaf('tab');
      await leaf.setViewState({
        type: 'search',
        state: {
          query,
          matchingCase: false,
          explainSearch: false,
          collapseAll: false,
          extraContext: false,
          sortOrder: 'alphabetical',
        },
      });
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
    } catch (e) {
      new Notice(`打开搜索失败：${(e as Error)?.message ?? '未知错误'}`);
    }
  }

  /** 刷新按钮：清空索引并重画，搜索框有内容时立即重新出建议。 */
  private refreshAll(): void {
    this.index = null;
    this.render();
    this.hintEl.textContent = '正在重建索引…';
    window.setTimeout(() => {
      this.ensureIndex();
      if (this.searchEl?.value.trim()) this.renderSuggestions();
    }, 0);
  }

  // ------------------------------ 固定当前文件 ------------------------------

  private pinCandidate(): { entry: FavoriteEntry; label: string } | null {
    const file = this.app.workspace.getActiveFile();
    if (file) {
      return {
        entry: {
          mountId: VAULT_ROOT_MOUNT_ID,
          rel: file.path,
          name: file.basename,
          isDir: false,
          ts: Date.now(),
        },
        label: file.basename,
      };
    }
    const view = (this.app.workspace.activeLeaf?.view ?? {}) as { abs?: unknown };
    const abs = typeof view.abs === 'string' ? view.abs : '';
    if (abs) {
      const mount = resolveMountForAbs(
        (this.plugin.settings.externalMounts ?? []).filter((m) => m.enabled),
        abs,
      );
      if (mount) {
        return {
          entry: {
            mountId: mount.mount.id,
            rel: mount.rel || baseNameOf(abs),
            name: baseNameOf(abs),
            isDir: false,
            ts: Date.now(),
          },
          label: baseNameOf(abs),
        };
      }
    }
    // 新标签页本身没有 activeFile；回退到最近打开，让顶部「固定」按钮
    // 在刚切到启动台时仍然可用（固定的是上一个真正打开的文件）。
    const recent = (this.plugin.settings.recentOpen ?? [])[0];
    if (recent?.kind === 'vault') {
      const file = this.app.vault.getAbstractFileByPath(recent.path);
      if (file instanceof TFile) {
        return {
          entry: {
            mountId: VAULT_ROOT_MOUNT_ID,
            rel: recent.path,
            name: file.basename,
            isDir: false,
            ts: Date.now(),
          },
          label: file.basename,
        };
      }
    } else if (recent?.kind === 'ext') {
      const mount = resolveMountForAbs(
        (this.plugin.settings.externalMounts ?? []).filter((m) => m.enabled),
        recent.path,
      );
      if (mount) {
        return {
          entry: {
            mountId: mount.mount.id,
            rel: mount.rel,
            name: baseNameOf(recent.path),
            isDir: false,
            ts: Date.now(),
          },
          label: baseNameOf(recent.path),
        };
      }
    }
    return null;
  }

  private pinCurrentFile(): void {
    const candidate = this.pinCandidate();
    if (!candidate) {
      new Notice('当前没有可固定的文件');
      return;
    }
    const list = this.plugin.settings.newTabPinned ?? [];
    if (isFavorited(list, candidate.entry.mountId, candidate.entry.rel)) {
      new Notice('该文件已经固定在新标签页');
      return;
    }
    this.plugin.settings.newTabPinned = toggleFavorite(list, candidate.entry).list;
    void this.plugin.saveSettings().then(() => this.plugin.refreshNewTabViews());
    new Notice(`已固定「${candidate.label}」到新标签页`);
  }

  // ------------------------------ 搜索 ------------------------------

  private ensureIndex(): void {
    if (this.index) return;
    const out: IndexedEntry[] = [];
    const seen = new Set<string>();
    const add = (entry: LaunchEntry): void => {
      if (entry.isDir) return;
      const key = `${entry.kind}\u0000${entry.path}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(this.indexed(entry));
    };

    for (const file of this.app.vault.getFiles()) {
      add({
        kind: 'vault',
        path: file.path,
        name: file.basename,
        sub: file.path,
        isDir: false,
      });
    }
    for (const mount of this.plugin.settings.externalMounts ?? []) {
      if (!mount.enabled || mount.kind === 'vault' || mount.kind === 'remote') continue;
      const roots = isMergedMount(mount) ? mergedSourcePaths(mount) : [mount.path];
      const groups: MergeLayerGroup[] = [];
      for (const root of roots) {
        if (!exists(root) || !isDirectory(root)) continue;
        let scanned;
        try {
          scanned = scanExternal(root, {
            shouldEnterDir: () => true,
            keepFile: () => true,
            limit: 1500,
            depth: 4,
          });
        } catch (e) {
          console.warn('[virtual-tree] new-tab scan failed', root, e);
          continue;
        }
        groups.push({ root, entries: scanned.entries });
        if (!isMergedMount(mount)) {
          for (const entry of scanned.entries) {
            if (entry.isDir) continue;
            add({
              kind: 'ext',
              path: entry.abs,
              name: entry.name,
              sub: `${mountDisplayName(mount)} / ${entry.rel}`,
              isDir: false,
              mountId: mount.id,
              rel: entry.rel,
            });
          }
        }
      }
      if (!isMergedMount(mount)) continue;
      // 目录优先 + 同名文件先到先得必须与树完全同口径；先收集所有来源再拍平，
      // 否则「A 是文件、B 是目录」时会把真正可见的 B 目录跳过。
      for (const entry of pickMergedEntries(groups)) {
        if (entry.isDir) continue;
        add({
          kind: 'ext',
          path: entry.abs,
          name: entry.name,
          sub: `${mountDisplayName(mount)} / ${entry.rel}`,
          isDir: false,
          mountId: mount.id,
          rel: entry.rel,
        });
      }
    }
    // 固定/收藏/最近里可能有索引扫描范围外的文件（外部挂载深层、模板、附件），
    // 先补进来，搜索才和页面上的条目一致。
    for (const entry of [
      ...(this.plugin.settings.newTabPinned ?? []).map((f) => this.favoriteToEntry(f)),
      ...(this.plugin.settings.favorites ?? []).map((f) => this.favoriteToEntry(f)),
      ...(this.plugin.settings.recentOpen ?? []).map((r) => this.recentToEntry(r)),
    ]) {
      if (entry) add(entry);
    }
    this.index = out;
    this.hintEl.textContent = `已索引 ${out.length} 个条目`;
  }

  private indexed(entry: LaunchEntry): IndexedEntry {
    return {
      ...entry,
      searchText: `${entry.name} ${entry.path} ${entry.sub}`.toLowerCase(),
    };
  }

  private onSearchInput = (): void => {
    if (this.inputTimer) window.clearTimeout(this.inputTimer);
    this.inputTimer = window.setTimeout(() => {
      this.inputTimer = 0;
      this.renderSuggestions();
    }, 120);
  };

  private hideSuggestions(): void {
    this.suggestions = [];
    this.suggestEl.empty();
    this.suggestEl.style.display = 'none';
    this.activeSuggestion = 0;
  }

  private renderSuggestions(): void {
    const q = this.searchEl.value.trim();
    if (!q) {
      this.hideSuggestions();
      return;
    }
    this.ensureIndex();
    const fuzzy = prepareFuzzySearch(q.toLowerCase());
    const lower = q.toLowerCase();
    const hits: Array<{ entry: LaunchEntry; score: number }> = [];
    for (const item of this.index ?? []) {
      const match = fuzzy(item.name.toLowerCase()) ?? fuzzy(item.searchText);
      if (!match) continue;
      const name = item.name.toLowerCase();
      const score =
        name === lower ? -1000 : name.startsWith(lower) ? match.score - 200 : match.score;
      hits.push({ entry: item, score });
    }
    hits.sort((a, b) => a.score - b.score || a.entry.name.localeCompare(b.entry.name));
    const entries = hits.slice(0, SUGGEST_LIMIT).map<Suggestion>((hit) => ({
      kind: 'entry',
      entry: hit.entry,
    }));
    // 与思源版一致：本地无命中也能继续动作，不出现“空白下拉”。
    const actions: Suggestion[] = [
      { kind: 'search', query: q },
      { kind: 'create', query: q },
    ];
    if (this.plugin.settings.newTabWebSearchUrl?.trim()) actions.push({ kind: 'web', query: q });
    this.suggestions = [...entries, ...actions];
    this.activeSuggestion = 0;
    this.suggestEl.empty();
    this.suggestEl.style.display = 'block';
    this.suggestions.forEach((suggestion, i) => {
      const row = this.suggestEl.createDiv({ cls: 'vt-newtab__suggest-item' });
      row.dataset.i = String(i);
      const iconEl = row.createSpan({ cls: 'vt-newtab__suggest-icon' });
      if (suggestion.kind === 'entry') {
        iconEl.appendChild(this.entryIcon(suggestion.entry));
        row.createSpan({ cls: 'vt-newtab__suggest-name', text: suggestion.entry.name });
        row.createSpan({ cls: 'vt-newtab__suggest-path', text: suggestion.entry.sub });
      } else if (suggestion.kind === 'create') {
        row.addClass('is-action');
        setIcon(iconEl, 'file-plus');
        row.createSpan({ cls: 'vt-newtab__suggest-name', text: `新建笔记「${suggestion.query}」` });
        row.createSpan({ cls: 'vt-newtab__suggest-path', text: '在库根创建' });
      } else if (suggestion.kind === 'search') {
        row.addClass('is-action');
        setIcon(iconEl, 'search');
        row.createSpan({ cls: 'vt-newtab__suggest-name', text: `在 Obsidian 中搜索「${suggestion.query}」` });
        row.createSpan({ cls: 'vt-newtab__suggest-path', text: '全文搜索' });
      } else {
        row.addClass('is-action');
        setIcon(iconEl, 'globe');
        row.createSpan({ cls: 'vt-newtab__suggest-name', text: `网页搜索「${suggestion.query}」` });
        row.createSpan({ cls: 'vt-newtab__suggest-path', text: '系统浏览器' });
      }
      row.addEventListener('click', () => void this.chooseSuggestion(i));
    });
    this.paintActiveSuggestion();
  }

  private paintActiveSuggestion(): void {
    const items = this.suggestEl.querySelectorAll('.vt-newtab__suggest-item');
    items.forEach((el, i) => el.toggleClass('is-active', i === this.activeSuggestion));
  }

  private async chooseSuggestion(index: number): Promise<void> {
    const suggestion = this.suggestions[index];
    if (!suggestion) return;
    const query = suggestion.kind === 'entry' ? '' : suggestion.query;
    this.searchEl.value = '';
    this.hideSuggestions();
    if (suggestion.kind === 'entry') {
      await this.openEntry(suggestion.entry);
    } else if (suggestion.kind === 'create') {
      await this.createNoteFromQuery(query);
    } else if (suggestion.kind === 'search') {
      await this.openGlobalSearch(query);
    } else {
      this.openWebSearch(query);
    }
  }

  /** 顶部「网页搜索」按钮 / Ctrl+Enter：取搜索框当前关键词。 */
  private searchWebFromInput(): void {
    this.openWebSearch(this.searchEl?.value.trim() ?? '');
  }

  /** 搜索建议与顶部按钮共用的「网页搜索」：使用设置里的 URL 模板。 */
  private openWebSearch(query: string): void {
    const url = buildWebSearchUrl(this.plugin.settings.newTabWebSearchUrl, query);
    if (!url) {
      new Notice('未配置网页搜索地址，请在虚拟树设置中填写');
      return;
    }
    openExternalUrl(this.app, url);
  }

  private onSearchKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.searchEl.value = '';
      this.hideSuggestions();
      return;
    }
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      this.searchWebFromInput();
      return;
    }
    const items = this.suggestions;
    if (!items.length) return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const delta = ev.key === 'ArrowDown' ? 1 : -1;
      this.activeSuggestion = Math.max(0, Math.min(items.length - 1, this.activeSuggestion + delta));
      this.paintActiveSuggestion();
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      void this.chooseSuggestion(this.activeSuggestion);
    }
  };
}
