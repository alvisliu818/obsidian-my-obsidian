/**
 * 新标签页（启动台）——接管 Obsidian 主区标签条的「+」，打开一个自定义页：
 * 搜索（库内文件 + 已挂载的库外文件）、固定、最近打开、收藏。
 *
 * 数据层完全复用虚拟树已有的 recentOpen / favorites；「固定」是与 favorites
 * 同形状的另一组条目（newTabPinned），在树行右键菜单里切换。页面不依赖任何
 * 框架，事件全部委托到本视图自己的 DOM，关闭时逐个摘掉。
 */

import {
  ItemView,
  Menu,
  Notice,
  setIcon,
  prepareFuzzySearch,
  type App,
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
  mountDisplayName,
  VAULT_ROOT_MOUNT_ID,
} from '../types';
import { vaultJoinPath } from '../features/vaultFs';

export const VIEW_TYPE_NEW_TAB = 'vt-new-tab';

/** 跨 reload 存活的劫持句柄：模块 disable/enable 后不能留下两份监听。 */
const HIJACK_STATE_KEY = '__vtNewTabHijackState__';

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
}

interface IndexedEntry extends LaunchEntry {
  searchText: string;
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

/** 打开启动台。command / 启动走单例复用；点「+」走 newTab（复用宿主建出的空叶）。 */
export async function openNewTab(
  plugin: VirtualTreePlugin,
  opts?: { newTab?: boolean; group?: WorkspaceTabs | null },
): Promise<void> {
  const { workspace } = plugin.app;
  if (!opts?.newTab) {
    const existing = workspace.getLeavesOfType(VIEW_TYPE_NEW_TAB)[0];
    if (existing) {
      workspace.revealLeaf(existing);
      return;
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
  if (!leaf) leaf = workspace.getLeaf('tab');
  await leaf.setViewState({ type: VIEW_TYPE_NEW_TAB, active: true });
  workspace.revealLeaf(leaf);
}

/**
 * 捕获阶段拦主区标签条的「+」：与思源版本同一哲学（不新增按钮，直接接管宿主
 * 入口）。侧栏的标签条同样带 .workspace-tab-header-new-tab，必须排除。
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
    if (!container || container.closest('.mod-left-split, .mod-right-split')) return;
    e.preventDefault();
    e.stopPropagation();
    const group = tabGroupOf(plugin.app, container);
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
  private suggestions: LaunchEntry[] = [];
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
      attr: { placeholder: '搜索文件或笔记（↑↓ 选择，回车打开）' },
    });
    this.searchEl.addEventListener('input', this.onSearchInput);
    this.searchEl.addEventListener('keydown', this.onSearchKeyDown);
    const pinBtn = bar.createEl('button', { cls: 'vt-newtab__btn', text: '固定当前文件' });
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
    const enabled: Record<string, boolean> = {
      pinned: s.newTabShowPinned !== false,
      recent: s.newTabShowRecent !== false,
      favorites: s.newTabShowFavorites !== false,
    };
    const builders: Record<string, () => void> = {
      pinned: () => this.renderPinned(),
      recent: () => this.renderRecent(),
      favorites: () => this.renderFavorites(),
    };
    const order = (s.newTabSectionOrder || 'pinned,recent,favorites')
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .filter((x) => !!builders[x]);
    let count = 0;
    for (const key of order) {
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
      };
    }
    const mount = mounts.find((m) => m.id === fav.mountId);
    if (!mount) return null;
    if (mount.kind === 'vault') {
      const path = vaultJoinPath(mount, fav.rel);
      return { kind: 'vault', path, name: fav.name, sub: path, isDir: fav.isDir };
    }
    return {
      kind: 'ext',
      path: joinAbs(mount.path, fav.rel),
      name: fav.name,
      sub: `${mountDisplayName(mount)} / ${fav.rel}`,
      isDir: fav.isDir,
      mountId: mount.id,
    };
  }

  private recentToEntry(rec: RecentOpenEntry): LaunchEntry {
    const name = baseNameOf(rec.path);
    return {
      kind: rec.kind,
      path: rec.path,
      name,
      sub: rec.kind === 'vault' ? rec.path : rec.path,
      isDir: false,
    };
  }

  private renderPinned(): void {
    const entries = (this.plugin.settings.newTabPinned ?? [])
      .map((f) => this.favoriteToEntry(f))
      .filter((e): e is LaunchEntry => !!e);
    this.renderSection('pinned', '固定', 'pin', entries, true);
  }

  private renderRecent(): void {
    const entries = (this.plugin.settings.recentOpen ?? []).map((r) => this.recentToEntry(r));
    this.renderSection('recent', '最近打开', 'history', entries, false);
  }

  private renderFavorites(): void {
    const entries = (this.plugin.settings.favorites ?? [])
      .map((f) => this.favoriteToEntry(f))
      .filter((e): e is LaunchEntry => !!e);
    this.renderSection('favorites', '收藏', 'star', entries, true);
  }

  private renderSection(
    key: string,
    title: string,
    iconName: string,
    entries: LaunchEntry[],
    removable: boolean,
  ): void {
    const sec = this.bodyEl.createDiv({ cls: 'vt-newtab__section' });
    sec.dataset.section = key;
    const head = sec.createDiv({ cls: 'vt-newtab__section-head' });
    const iconEl = head.createSpan({ cls: 'vt-newtab__section-icon' });
    setIcon(iconEl, iconName);
    head.createSpan({ cls: 'vt-newtab__section-title', text: title });
    head.createSpan({ cls: 'vt-newtab__count', text: String(entries.length) });

    const list = sec.createDiv({
      cls: key === 'pinned' ? 'vt-newtab__grid' : 'vt-newtab__list',
    });
    if (!entries.length) {
      list.createDiv({
        cls: 'vt-newtab__empty',
        text: key === 'recent' ? '暂无最近打开的文件' : `暂无${title}的文件`,
      });
      return;
    }
    for (const entry of entries) {
      const row = list.createDiv({ cls: 'vt-newtab__item' });
      row.setAttribute('title', entry.sub);
      row.dataset.path = entry.path;
      const fileIcon = row.createSpan({ cls: 'vt-newtab__item-icon' });
      setIcon(fileIcon, entry.isDir ? 'folder' : extOfPath(entry.path) === 'md' ? 'file-text' : 'file');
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
        if (!removable) return;
        ev.preventDefault();
        const menu = new Menu();
        menu.addItem((item) =>
          item
            .setTitle(`从${title}中移除`)
            .setIcon('x')
            .onClick(() => this.removeEntry(key, entry)),
        );
        menu.showAtMouseEvent(ev);
      });
    }
  }

  private removeEntry(key: string, entry: LaunchEntry): void {
    const mounts = this.plugin.settings.externalMounts ?? [];
    const hit = resolveMountForAbs(mounts, entry.path);
    const mountId = entry.mountId ?? hit?.mount.id ?? VAULT_ROOT_MOUNT_ID;
    const rel =
      mountId === VAULT_ROOT_MOUNT_ID
        ? entry.path
        : hit?.rel ?? baseNameOf(entry.path);
    const settingKey = key === 'pinned' ? 'newTabPinned' : 'favorites';
    const holder = this.plugin.settings as unknown as Record<string, FavoriteEntry[] | undefined>;
    const list = holder[settingKey] ?? [];
    holder[settingKey] = removeFavorite(list, mountId, rel);
    void this.plugin.saveSettings().then(() => this.plugin.refreshNewTabViews());
  }

  private async openEntry(entry: LaunchEntry): Promise<void> {
    if (entry.kind === 'vault') {
      await this.app.workspace.openLinkText(entry.path, '');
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
      rel: hit.rel || baseNameOf(entry.path),
      abs: entry.path,
      isDir: entry.isDir,
      children: [],
    };
    await this.plugin.openExternalEntry(hit.mount, node);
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
    if (!abs) return null;
    const mount = resolveMountForAbs(
      (this.plugin.settings.externalMounts ?? []).filter((m) => m.enabled),
      abs,
    );
    if (!mount) return null;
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
    for (const file of this.app.vault.getFiles()) {
      out.push(this.indexed({
        kind: 'vault',
        path: file.path,
        name: file.basename,
        sub: file.path,
        isDir: false,
      }));
    }
    for (const mount of this.plugin.settings.externalMounts ?? []) {
      if (!mount.enabled || mount.kind === 'vault' || mount.kind === 'remote') continue;
      if (!exists(mount.path) || !isDirectory(mount.path)) continue;
      let scanned;
      try {
        scanned = scanExternal(mount.path, {
          shouldEnterDir: () => true,
          keepFile: () => true,
          limit: 1500,
          depth: 4,
        });
      } catch (e) {
        console.warn('[virtual-tree] new-tab scan failed', mount.path, e);
        continue;
      }
      for (const entry of scanned.entries) {
        if (entry.isDir) continue;
        out.push(this.indexed({
          kind: 'ext',
          path: entry.abs,
          name: entry.name,
          sub: `${mountDisplayName(mount)} / ${entry.rel}`,
          isDir: false,
          mountId: mount.id,
        }));
      }
    }
    this.index = out;
    this.hintEl.textContent = `已索引 ${out.length} 个条目`;
  }

  private indexed(entry: LaunchEntry): IndexedEntry {
    return { ...entry, searchText: `${entry.name} ${entry.path}`.toLowerCase() };
  }

  private onSearchInput = (): void => {
    if (this.inputTimer) window.clearTimeout(this.inputTimer);
    this.inputTimer = window.setTimeout(() => {
      this.inputTimer = 0;
      this.renderSuggestions();
    }, 120);
  };

  private renderSuggestions(): void {
    const q = this.searchEl.value.trim();
    if (!q) {
      this.suggestions = [];
      this.suggestEl.empty();
      this.suggestEl.style.display = 'none';
      return;
    }
    this.ensureIndex();
    const fuzzy = prepareFuzzySearch(q.toLowerCase());
    const lower = q.toLowerCase();
    const hits: Array<{ entry: LaunchEntry; score: number }> = [];
    for (const item of this.index ?? []) {
      const match = fuzzy(item.name.toLowerCase()) ?? fuzzy(item.searchText);
      if (match) {
        hits.push({ entry: item, score: match.score });
      } else if (item.searchText.includes(lower)) {
        hits.push({ entry: item, score: 1000 + item.searchText.indexOf(lower) });
      }
    }
    hits.sort((a, b) => a.score - b.score || a.entry.name.localeCompare(b.entry.name));
    this.suggestions = hits.slice(0, 12).map((h) => h.entry);
    this.activeSuggestion = 0;
    this.suggestEl.empty();
    this.suggestEl.style.display = this.suggestions.length ? 'block' : 'none';
    this.suggestions.forEach((entry, i) => {
      const row = this.suggestEl.createDiv({ cls: 'vt-newtab__suggest-item' });
      row.dataset.i = String(i);
      row.createSpan({ cls: 'vt-newtab__suggest-name', text: entry.name });
      row.createSpan({ cls: 'vt-newtab__suggest-path', text: entry.sub });
      row.addEventListener('click', () => void this.chooseSuggestion(i));
    });
    this.paintActiveSuggestion();
  }

  private paintActiveSuggestion(): void {
    const items = this.suggestEl.querySelectorAll('.vt-newtab__suggest-item');
    items.forEach((el, i) => el.toggleClass('is-active', i === this.activeSuggestion));
  }

  private async chooseSuggestion(index: number): Promise<void> {
    const entry = this.suggestions[index];
    if (!entry) return;
    this.searchEl.value = '';
    this.suggestions = [];
    this.suggestEl.empty();
    this.suggestEl.style.display = 'none';
    await this.openEntry(entry);
  }

  private onSearchKeyDown = (ev: KeyboardEvent): void => {
    const items = this.suggestions;
    if (!items.length) return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const delta = ev.key === 'ArrowDown' ? 1 : -1;
      this.activeSuggestion = (this.activeSuggestion + delta + items.length) % items.length;
      this.paintActiveSuggestion();
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      void this.chooseSuggestion(this.activeSuggestion);
      return;
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.searchEl.value = '';
      this.suggestions = [];
      this.suggestEl.empty();
      this.suggestEl.style.display = 'none';
    }
  };
}
