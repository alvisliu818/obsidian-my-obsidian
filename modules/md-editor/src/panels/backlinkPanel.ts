/**
 * References side panels (native sidebar panes, 2026-11-21 用户「跟原生一样的
 * 侧边面板」): one class, two fixed-mode instances —
 *   linked   → logseq-backlink-panel  「Linked references」([[wiki links]] 反链)
 *   unlinked → logseq-unlinked-mentions-panel「Unlinked references」(纯文本提及)
 * 内容跟随当前活动文件;点条目跳转到引用块/文件。(原单面板双 tab 版被拆开,
 * 用户要的是两个独立面板,与原生 Backlinks 面板同款停靠方式。)
 */

import { ItemView, type WorkspaceLeaf } from 'obsidian';
import type LogseqEditorPlugin from '../main';
import { plainText } from '../features/query';

export const VIEW_TYPE_BACKLINK_PANEL = 'logseq-backlink-panel';
export const VIEW_TYPE_UNLINKED_PANEL = 'logseq-unlinked-mentions-panel';

export class BacklinkPanelView extends ItemView {
  plugin: LogseqEditorPlugin;
  private listEl!: HTMLElement;
  private disposer: (() => void) | null = null;
  /** 'linked' = [[wiki links]]; 'unlinked' = plain-text mentions — 固定模式,一叶一面板。 */
  private mode: 'linked' | 'unlinked';

  constructor(leaf: WorkspaceLeaf, plugin: LogseqEditorPlugin, mode: 'linked' | 'unlinked' = 'linked') {
    super(leaf);
    this.plugin = plugin;
    this.mode = mode;
  }

  getViewType(): string {
    return this.mode === 'linked' ? VIEW_TYPE_BACKLINK_PANEL : VIEW_TYPE_UNLINKED_PANEL;
  }
  getDisplayText(): string {
    return this.mode === 'linked' ? 'Linked references' : 'Unlinked references';
  }
  getIcon(): string {
    return this.mode === 'linked' ? 'link' : 'unlink';
  }

  onload(): void {
    this.disposer = this.plugin.blockIndex?.onRebuild(() => void this.renderList()) ?? null;
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => void this.renderList()));
  }

  onunload(): void {
    this.disposer?.();
    this.disposer = null;
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('logseq-panel');
    this.listEl = this.contentEl.createEl('div', { cls: 'logseq-panel-list' });
    void this.renderList();
  }

  async onClose(): Promise<void> {
    this.disposer?.();
    this.disposer = null;
  }

  // ------------------------------------------------------------------

  /** Plain-text mentions: blocks whose text contains the file's title but no [[link]]. */
  private renderUnlinked(list: HTMLElement, file: import('obsidian').TFile): void {
    const idx = this.plugin.blockIndex;
    if (!idx) return;
    const title = file.basename.toLowerCase();
    if (title.length < 2) {
      list.createEl('div', { cls: 'logseq-panel-empty', text: 'File name too short for mention search.' });
      return;
    }
    const hits = idx
      .allBlocks()
      .filter(
        (b) =>
          b.path !== file.path &&
          b.links.every((l) => !l.toLowerCase().includes(title)) &&
          b.text.toLowerCase().includes(title),
      )
      .slice(0, 300);
    if (hits.length === 0) {
      list.createEl('div', { cls: 'logseq-panel-empty', text: 'No unlinked mentions.' });
      return;
    }
    const groups = new Map<string, typeof hits>();
    for (const e of hits) {
      const arr = groups.get(e.path) ?? [];
      arr.push(e);
      groups.set(e.path, arr);
    }
    for (const [path, items] of groups) {
      const g = list.createEl('div', { cls: 'logseq-panel-group' });
      const h = g.createEl('div', { cls: 'logseq-panel-group-title', text: path });
      h.addEventListener('click', () => this.plugin.app.workspace.openLinkText(path, '', false));
      for (const e of items) {
        const item = g.createEl('div', { cls: 'logseq-panel-item' });
        if (e.marker) {
          const mk = item.createEl('span', { cls: 'block-marker ' + e.marker.toLowerCase() });
          mk.setAttribute('aria-label', e.marker);
        }
        item.createEl('span', { cls: 'logseq-panel-item-text' }).setText(plainText(e.text) || '(empty)');
        item.addEventListener('click', () => {
          if (e.blockId) void this.plugin.openBlockRef(e.blockId);
          else void this.plugin.app.workspace.openLinkText(e.path, '', false);
        });
      }
    }
  }

  /**
   * 宿主 metadataCache 的文件级反链里，块索引没有覆盖到的来源。
   * Canvas / 图片 / 附件这类非 Markdown 源也能靠它出现在面板里。
   */
  private metadataBacklinkPaths(file: import('obsidian').TFile, seen: Set<string>): string[] {
    try {
      const map = this.app.metadataCache.getBacklinksForFile(file);
      return [...map.keys()]
        .filter((p) => p.toLowerCase() !== file.path.toLowerCase())
        .filter((p) => !seen.has(p.toLowerCase()))
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  }

  private async renderList(): Promise<void> {
    const list = this.listEl ?? this.contentEl.querySelector('.logseq-panel-list');
    if (!list) return;
    list.empty();

    const idx = this.plugin.blockIndex;
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      list.createEl('div', { cls: 'logseq-panel-empty', text: 'No active file.' });
      return;
    }

    if (this.mode === 'unlinked') {
      this.renderUnlinked(list, file);
      return;
    }

    // 内存模式直接查；daemon 模式的 facade.backlinksTo 恒空，必须走异步
    // 客户端（内核 SQL 已实现 backlinksTo）。否则 Markdown 图片/引用式/
    // HTML 这些只有块索引认识、metadataCache 不认识的链接永远不显示。
    const path = file.path;
    let entries = idx?.backlinksTo(path) ?? [];
    if (entries.length === 0 && this.plugin.daemonIndex) {
      try {
        entries = await this.plugin.daemonIndex.backlinksTo(path);
      } catch {
        entries = [];
      }
      // 查询期间用户已切走：丢弃这次结果，避免把旧文件的引用画到新文件上。
      if (this.app.workspace.getActiveFile()?.path !== path) return;
      list.empty();
    }
    // daemon 模式的块级反链 SQL 还没接线（syncIndex.backlinksTo 恒空），
    // 图片/附件/Canvas 这类非 Markdown 源也不会进块索引。宿主 metadataCache
    // 的文件级反链作为补充：与块级结果按来源路径去重后追加。
    const seen = new Set(entries.map((e) => e.sourcePath.toLowerCase()));
    const missing = this.metadataBacklinkPaths(file, seen);
    if (entries.length === 0 && missing.length === 0) {
      list.createEl('div', { cls: 'logseq-panel-empty', text: 'No backlinks to this file.' });
      return;
    }

    const groups = new Map<string, typeof entries>();
    for (const e of entries) {
      const arr = groups.get(e.sourcePath) ?? [];
      arr.push(e);
      groups.set(e.sourcePath, arr);
    }
    for (const [path, items] of groups) {
      const g = list.createEl('div', { cls: 'logseq-panel-group' });
      const h = g.createEl('div', { cls: 'logseq-panel-group-title', text: path });
      h.addEventListener('click', () => this.plugin.app.workspace.openLinkText(path, '', false));
      for (const e of items) {
        const item = g.createEl('div', { cls: 'logseq-panel-item' });
        if (e.marker) {
          const mk = item.createEl('span', { cls: 'block-marker ' + e.marker.toLowerCase() });
          mk.setAttribute('aria-label', e.marker);
        }
        item.createEl('span', { cls: 'logseq-panel-item-text' }).setText(plainText(e.text) || '(empty)');
        item.addEventListener('click', () => {
          if (e.blockId) void this.plugin.openBlockRef(e.blockId);
          else void this.plugin.app.workspace.openLinkText(e.sourcePath, '', false);
        });
      }
    }

    if (missing.length > 0) {
      list.createEl('div', {
        cls: 'logseq-panel-empty',
        text: `文件级引用（${missing.length}）`,
      });
      for (const path of missing) {
        const item = list.createEl('div', { cls: 'logseq-panel-item' });
        item.createEl('span', { cls: 'logseq-panel-item-text', text: path });
        item.addEventListener('click', () => {
          void this.plugin.app.workspace.openLinkText(path, '', false);
        });
      }
    }
  }
}
