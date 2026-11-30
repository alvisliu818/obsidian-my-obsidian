/**
 * 「未引用文件」标签页面板（find-unlinked-files 模块）。
 *
 * 两个数据源共用一套列表：
 *   - 库内文件夹：metadataCache.resolvedLinks + frontmatterLinks + Canvas；
 *   - 库外文件夹：整个虚拟文档树的库外链接索引（unreferencedExternal.ts），
 *     按设置里的范围（当前/父/祖父/整棵树）筛引用来源。
 *
 * 交互：折叠行只列名称/路径/体积；点行展开预览（库内走 Obsidian 资源，
 * 库外文本直接读盘、其它格式给「用系统程序打开」）；复选框多选、三态全选、
 * 删除前确认；库内删除走 fileManager.trashFile，库外走系统回收站。
 */
import {
  App,
  ItemView,
  Modal,
  Notice,
  TFile,
  WorkspaceLeaf,
  setIcon,
  type ViewStateResult,
} from 'obsidian';
import type FindOrphanedFilesPlugin from './main';
import {
  folderDisplayName,
  formatBytes,
  iconForExtension,
  normalizeFolderPath,
  previewKindOf,
  type UnreferencedEntry,
} from './unreferencedCore';
import {
  openExternalPath,
  readExternalPreview,
  trashExternalFiles,
  type ExternalPanelState,
  type ExternalScanStats,
} from './unreferencedExternal';
import { readTextPreview } from './unreferencedScan';

export const VIEW_TYPE_UNREFERENCED_FILES = 'find-unlinked-files-panel';

interface PanelEntry extends UnreferencedEntry {
  /** 库内文件；库外条目为 null。 */
  file: TFile | null;
}

interface PanelState {
  folder?: string;
  external?: ExternalPanelState;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isExternalState(value: unknown): value is ExternalPanelState {
  if (!value || typeof value !== 'object') return false;
  const o = value as Partial<ExternalPanelState>;
  if (typeof o.folderAbs !== 'string' || !o.folderAbs) return false;
  return o.mode === 'folder' || o.mode === 'parent' || o.mode === 'grandparent' || o.mode === 'all';
}

export class UnreferencedFilesView extends ItemView {
  private folder = '';
  private external: ExternalPanelState | null = null;
  private entries: PanelEntry[] = [];
  private readonly selected = new Set<string>();
  private expanded = new Set<string>();
  private readonly textCache = new Map<string, { text: string; truncated: boolean }>();
  private scanSeq = 0;
  /** 列表分批渲染的令牌：重扫/关面板时作废在飞的批次。 */
  private renderToken = 0;
  private scanning = false;
  private scanError: string | null = null;
  private stats: ExternalScanStats | null = null;
  private listEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private folderEl!: HTMLElement;
  private scopeEl!: HTMLElement;
  private masterEl!: HTMLInputElement;
  private deleteEl!: HTMLButtonElement;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: FindOrphanedFilesPlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_UNREFERENCED_FILES;
  }

  getDisplayText(): string {
    if (this.external) return `未引用 · ${this.external.label || folderDisplayName(this.external.folderAbs)}`;
    return this.folder ? `未引用 · ${folderDisplayName(this.folder)}` : '未引用文件';
  }

  getIcon(): string {
    return 'unlink';
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), folder: this.folder, external: this.external };
  }

  override async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const next = (state ?? {}) as PanelState;
    this.external = isExternalState(next.external) ? next.external : null;
    this.folder = this.external ? '' : normalizeFolderPath(typeof next.folder === 'string' ? next.folder : '');
    await super.setState(state, result);
    if (this.listEl) await this.refresh();
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('fur-panel');
    this.buildChrome();
    this.listEl = this.contentEl.createDiv({ cls: 'fur-list' });
    // 库内文件在别处被改写时清掉预览缓存，下次展开读新内容。
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        this.textCache.delete(`vault:${file.path}`);
      }),
    );
    await this.refresh();
  }

  async onClose(): Promise<void> {
    // 让仍在飞的扫描结果失效，避免往已销毁的 DOM 里写。
    this.scanSeq += 1;
    this.renderToken += 1;
    this.textCache.clear();
    this.contentEl.empty();
  }

  /* ------------------------------------------------------------------ */
  /* 界面骨架                                                            */
  /* ------------------------------------------------------------------ */

  private buildChrome(): void {
    const header = this.contentEl.createDiv({ cls: 'fur-header' });
    const titleRow = header.createDiv({ cls: 'fur-title-row' });
    const titleIcon = titleRow.createSpan({ cls: 'fur-title-icon' });
    setIcon(titleIcon, 'unlink');
    titleRow.createSpan({ cls: 'fur-title', text: '未引用文件' });

    const rescan = titleRow.createEl('button', {
      cls: 'fur-icon-btn',
      attr: { type: 'button', 'aria-label': '重新扫描', title: '重新扫描（库外会重建链接索引）' },
    });
    setIcon(rescan, 'refresh-cw');
    rescan.addEventListener('click', () => {
      void this.refresh(true);
    });

    const folderRow = header.createDiv({ cls: 'fur-folder-row' });
    this.folderEl = folderRow.createSpan({ cls: 'fur-folder' });
    this.scopeEl = header.createDiv({ cls: 'fur-scope' });
    this.statusEl = header.createDiv({ cls: 'fur-status' });

    const toolbar = this.contentEl.createDiv({ cls: 'fur-toolbar' });
    const selectAll = toolbar.createEl('label', { cls: 'fur-select-all' });
    this.masterEl = selectAll.createEl('input', { type: 'checkbox' });
    selectAll.createSpan({ text: '全选' });
    this.masterEl.addEventListener('change', () => {
      this.setAllSelected(this.masterEl.checked);
    });
    toolbar.createDiv({ cls: 'fur-toolbar-spacer' });
    this.deleteEl = toolbar.createEl('button', {
      cls: 'mod-warning fur-delete',
      text: '删除选中',
      attr: { type: 'button' },
    });
    this.deleteEl.addEventListener('click', () => {
      this.confirmDelete();
    });
  }

  private renderFolderLabel(): void {
    if (!this.folderEl) return;
    if (this.external) {
      this.folderEl.setText(`文件夹：${this.external.folderAbs}`);
      this.folderEl.setAttr('title', this.external.folderAbs);
    } else {
      this.folderEl.setText(`文件夹：${this.folder || '库根'}`);
      this.folderEl.setAttr('title', this.folder || '/');
    }
    if (!this.scopeEl) return;
    if (this.external) {
      this.scopeEl.setText(
        this.external.scopeAbs
          ? `范围：${this.external.scopeLabel} · ${this.external.scopeAbs}`
          : `范围：${this.external.scopeLabel}`,
      );
      this.scopeEl.setAttr('title', this.external.scopeAbs ?? '整个虚拟文档树');
      this.scopeEl.removeClass('fur-hidden');
    } else {
      this.scopeEl.setText('');
      this.scopeEl.addClass('fur-hidden');
    }
  }

  /* ------------------------------------------------------------------ */
  /* 扫描与列表                                                          */
  /* ------------------------------------------------------------------ */

  async refresh(force = false): Promise<void> {
    const seq = (this.scanSeq += 1);
    this.entries = [];
    this.selected.clear();
    this.stats = null;
    this.scanning = true;
    this.scanError = null;
    this.renderFolderLabel();
    this.renderList();
    this.updateToolbar();
    try {
      if (this.external) {
        const result = await this.plugin.scanExternalUnreferenced(this.external, force);
        if (seq !== this.scanSeq) return;
        this.entries = result.entries.map((entry) => ({ ...entry, file: null }));
        this.stats = result.stats;
      } else {
        const files = await this.plugin.scanUnreferencedFiles(this.folder);
        if (seq !== this.scanSeq) return;
        this.entries = files.map((file) => ({
          key: file.path,
          displayPath: file.path,
          name: file.basename,
          extension: file.extension,
          size: file.stat.size,
          mtime: file.stat.mtime,
          file,
        }));
      }
      if (seq !== this.scanSeq) return;
      // 只保留仍存在的展开态，避免重扫后展开的是已删文件。
      const alive = new Set(this.entries.map((entry) => entry.key));
      this.expanded = new Set([...this.expanded].filter((key) => alive.has(key)));
    } catch (error) {
      if (seq !== this.scanSeq) return;
      this.scanError = errorText(error);
    }
    if (seq !== this.scanSeq) return;
    this.scanning = false;
    this.renderList();
    this.updateToolbar();
  }

  private renderList(): void {
    if (!this.listEl) return;
    const token = (this.renderToken += 1);
    this.listEl.empty();

    if (this.scanning) {
      this.listEl.createDiv({
        cls: 'fur-empty fur-scanning',
        text: this.external ? '正在读取库外链接索引…' : '正在扫描库内链接…',
      });
      return;
    }
    if (this.scanError) {
      this.listEl.createDiv({ cls: 'fur-empty fur-error', text: `扫描失败：${this.scanError}` });
      return;
    }
    if (this.entries.length === 0) {
      const empty = this.listEl.createDiv({ cls: 'fur-empty' });
      const icon = empty.createSpan({ cls: 'fur-empty-icon' });
      setIcon(icon, 'check-circle');
      empty.createDiv({
        text: this.external
          ? '这个文件夹里没有被虚拟文档树中任何文件引用的文件。'
          : '这个文件夹里没有被任何笔记引用的文件。',
      });
      return;
    }

    // 大目录（库根可能有上万条）一次性建 DOM 会卡死渲染进程，按 200 条
    // 一批用 0ms 定时器切片；重扫会让旧令牌失效，批次自动停。
    let index = 0;
    const renderChunk = () => {
      if (token !== this.renderToken) return;
      const end = Math.min(index + 200, this.entries.length);
      for (; index < end; index += 1) this.renderEntry(this.entries[index]);
      if (index < this.entries.length) window.setTimeout(renderChunk, 0);
    };
    renderChunk();
  }

  private renderEntry(entry: PanelEntry): void {
    const row = this.listEl.createDiv({ cls: 'fur-item' });
    row.dataset.path = entry.key;

    const head = row.createDiv({ cls: 'fur-item-head' });
    head.setAttr('title', entry.displayPath);

    const check = head.createEl('input', { type: 'checkbox', cls: 'fur-check' });
    check.checked = this.selected.has(entry.key);
    check.addEventListener('click', (event) => event.stopPropagation());
    check.addEventListener('change', () => {
      if (check.checked) this.selected.add(entry.key);
      else this.selected.delete(entry.key);
      this.updateToolbar();
    });

    const chevron = head.createSpan({ cls: 'fur-chevron' });
    setIcon(chevron, this.expanded.has(entry.key) ? 'chevron-down' : 'chevron-right');

    const fileIcon = head.createSpan({ cls: 'fur-icon' });
    setIcon(fileIcon, iconForExtension(entry.extension));

    head.createSpan({ cls: 'fur-name', text: entry.name });
    head.createSpan({ cls: 'fur-ext', text: entry.extension ? `.${entry.extension}` : '' });
    head.createSpan({ cls: 'fur-meta', text: formatBytes(entry.size) });

    head.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input')) return;
      this.toggleEntry(entry, row, chevron);
    });

    if (this.expanded.has(entry.key)) this.mountPreview(entry, row);
  }

  private toggleEntry(entry: PanelEntry, row: HTMLElement, chevron: HTMLElement): void {
    const existing = row.querySelector<HTMLElement>('.fur-preview');
    if (existing) {
      existing.remove();
      this.expanded.delete(entry.key);
      setIcon(chevron, 'chevron-right');
      return;
    }
    this.expanded.add(entry.key);
    setIcon(chevron, 'chevron-down');
    this.mountPreview(entry, row);
  }

  private mountPreview(entry: PanelEntry, row: HTMLElement): void {
    const host = row.createDiv({ cls: 'fur-preview' });
    const bar = host.createDiv({ cls: 'fur-preview-bar' });
    bar.createSpan({ cls: 'fur-preview-path', text: entry.displayPath });
    const openBtn = bar.createEl('button', {
      cls: 'fur-preview-open',
      text: entry.file ? '在 Obsidian 中打开' : '用系统程序打开',
      attr: { type: 'button' },
    });
    openBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void this.openEntry(entry);
    });
    const body = host.createDiv({ cls: 'fur-preview-body' });
    void this.fillPreview(entry, body);
  }

  private async openEntry(entry: PanelEntry): Promise<void> {
    try {
      if (entry.file) {
        const leaf = this.app.workspace.getLeaf('tab');
        await leaf.openFile(entry.file);
        this.app.workspace.revealLeaf(leaf);
      } else {
        await openExternalPath(entry.displayPath);
      }
    } catch (error) {
      new Notice(`打开失败：${errorText(error)}`);
    }
  }

  private async fillPreview(entry: PanelEntry, body: HTMLElement): Promise<void> {
    const kind = previewKindOf(entry.extension);
    try {
      const file = entry.file;
      if (kind === 'image' || kind === 'audio' || kind === 'video') {
        if (!file) {
          body.createDiv({
            cls: 'fur-preview-note',
            text: `${formatBytes(entry.size)} · 库外${kind === 'image' ? '图片' : kind === 'audio' ? '音频' : '视频'}暂不支持内联预览，点上方按钮用系统程序打开。`,
          });
          return;
        }
        if (kind === 'image') {
          const img = body.createEl('img', { cls: 'fur-preview-image' });
          img.src = this.app.vault.getResourcePath(file);
          img.alt = file.name;
        } else {
          const media = body.createEl(kind, { cls: `fur-preview-${kind}` });
          media.src = this.app.vault.getResourcePath(file);
          media.controls = true;
        }
        body.createDiv({
          cls: 'fur-preview-note',
          text: `${formatBytes(entry.size)} · ${kind === 'image' ? '图片' : kind === 'audio' ? '音频' : '视频'}预览`,
        });
        return;
      }
      if (kind === 'text') {
        const cacheKey = `${file ? 'vault' : 'ext'}:${entry.displayPath}`;
        const cached = this.textCache.get(cacheKey);
        const preview = cached
          ?? (file
            ? await readTextPreview(this.app, file)
            : readExternalPreview(entry.displayPath));
        if (!cached) this.textCache.set(cacheKey, preview);
        if (!body.isConnected) return;
        const pre = body.createEl('pre', { cls: 'fur-preview-text' });
        pre.setText(preview.text.length ? preview.text : '（空文件）');
        if (preview.truncated) {
          body.createDiv({ cls: 'fur-preview-note', text: '预览已截断（超过 200,000 字符）。' });
        }
        return;
      }
      body.createDiv({
        cls: 'fur-preview-note',
        text: `${formatBytes(entry.size)} · 该格式不支持内联预览，点上方按钮打开。`,
      });
    } catch (error) {
      if (!body.isConnected) return;
      body.createDiv({ cls: 'fur-preview-note fur-error', text: `读取失败：${errorText(error)}` });
    }
  }

  /* ------------------------------------------------------------------ */
  /* 选择与删除                                                          */
  /* ------------------------------------------------------------------ */

  private setAllSelected(checked: boolean): void {
    if (checked) {
      for (const entry of this.entries) this.selected.add(entry.key);
    } else {
      this.selected.clear();
    }
    this.syncCheckboxes();
    this.updateToolbar();
  }

  private syncCheckboxes(): void {
    if (!this.listEl) return;
    for (const row of Array.from(this.listEl.querySelectorAll<HTMLElement>('.fur-item'))) {
      const key = row.dataset.path;
      const check = row.querySelector<HTMLInputElement>('input.fur-check');
      if (key && check) check.checked = this.selected.has(key);
    }
  }

  private updateToolbar(): void {
    if (!this.masterEl || !this.deleteEl || !this.statusEl) return;
    const total = this.entries.length;
    const selected = this.selected.size;
    this.masterEl.disabled = total === 0 || this.scanning;
    this.masterEl.checked = total > 0 && selected === total;
    this.masterEl.indeterminate = selected > 0 && selected < total;
    this.deleteEl.disabled = selected === 0 || this.scanning;
    this.deleteEl.setText(selected > 0 ? `删除选中（${selected}）` : '删除选中');

    if (this.scanning) {
      this.statusEl.setText(this.external ? '正在读取库外链接索引…' : '正在扫描库内链接…');
      return;
    }
    if (this.scanError) {
      this.statusEl.setText('扫描失败');
      return;
    }
    if (total === 0) {
      this.statusEl.setText('没有未引用文件');
      return;
    }
    const totalSize = this.entries.reduce((sum, entry) => sum + entry.size, 0);
    let base = `共 ${total} 个未引用文件 · ${formatBytes(totalSize)}`;
    if (this.external) {
      base += ` · 全树索引 ${this.stats?.indexSources ?? 0} 个源`;
      if (this.stats?.truncated) base += '（索引已截断）';
    }
    this.statusEl.setText(selected > 0 ? `${base} · 已选 ${selected}` : base);
  }

  private selectedEntries(): PanelEntry[] {
    const selected = new Set(this.selected);
    return this.entries.filter((entry) => selected.has(entry.key));
  }

  private confirmDelete(): void {
    const entries = this.selectedEntries();
    if (entries.length === 0) {
      new Notice('请先勾选要删除的文件');
      return;
    }
    new UnreferencedDeleteModal(
      this.app,
      entries,
      this.external !== null,
      () => this.deleteFiles(entries),
    ).open();
  }

  private async deleteFiles(entries: PanelEntry[]): Promise<void> {
    if (this.statusEl) this.statusEl.setText(`正在删除 ${entries.length} 个文件…`);
    let removed = 0;
    const failed: string[] = [];
    if (this.external) {
      const result = await trashExternalFiles(this.app, entries);
      removed = result.removed;
      failed.push(...result.failed);
      for (const entry of entries) this.textCache.delete(`ext:${entry.displayPath}`);
    } else {
      for (const entry of entries) {
        const file = entry.file;
        if (!file) continue;
        try {
          // 与 Obsidian 的「删除文件」设置一致：回收站或永久删除由系统决定。
          await this.app.fileManager.trashFile(file);
          this.textCache.delete(`vault:${entry.key}`);
          removed += 1;
        } catch (error) {
          failed.push(`${entry.displayPath}（${errorText(error)}）`);
        }
      }
    }
    this.selected.clear();
    await this.refresh(true);
    if (failed.length > 0) {
      const head = failed.slice(0, 3).join('；');
      new Notice(`已删除 ${removed} 个，${failed.length} 个失败：${head}`);
    } else if (removed > 0) {
      new Notice(`已删除 ${removed} 个未引用文件`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 删除确认                                                            */
/* ------------------------------------------------------------------ */

class UnreferencedDeleteModal extends Modal {
  constructor(
    app: App,
    private readonly entries: UnreferencedEntry[],
    private readonly external: boolean,
    private readonly onConfirm: () => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, titleEl } = this;
    titleEl.setText(`删除 ${this.entries.length} 个未引用文件？`);
    contentEl.createEl('p', {
      text: this.external
        ? '这些文件在所选范围内没有被任何虚拟文档树文件引用（统计口径：库内 Obsidian 链接与库外 Markdown/Canvas/org 链接；HTML/CSS 里的引用不计入）。删除按虚拟树的「删除方式」设置移入插件回收站（可在回收站恢复）或系统回收站。'
        : '这些文件没有任何笔记引用（统计口径：Obsidian 链接、frontmatter 与 Canvas；HTML/CSS 里的引用不计入）。删除会按 Obsidian 的「删除文件」设置移入回收站或永久删除，此操作不可撤销。',
    });
    const list = contentEl.createEl('ul', { cls: 'fur-confirm-list' });
    for (const entry of this.entries.slice(0, 15)) {
      list.createEl('li', { text: entry.displayPath });
    }
    if (this.entries.length > 15) {
      contentEl.createEl('p', {
        cls: 'fur-confirm-more',
        text: `…以及另外 ${this.entries.length - 15} 个文件`,
      });
    }
    const buttons = contentEl.createDiv({ cls: 'fur-confirm-buttons' });
    const cancel = buttons.createEl('button', { text: '取消', attr: { type: 'button' } });
    cancel.addEventListener('click', () => this.close());
    const confirm = buttons.createEl('button', {
      cls: 'mod-warning',
      text: `删除 ${this.entries.length} 个文件`,
      attr: { type: 'button' },
    });
    confirm.addEventListener('click', () => {
      this.close();
      void this.onConfirm();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
