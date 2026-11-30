/**
 * 「未引用文件」标签页面板（find-unlinked-files 模块）。
 *
 * 入口：虚拟文档树的文件夹右键菜单（mountPanel 经 hostModule 调本模块的
 * `openUnreferencedFilesPanel`）。面板在主区新标签页打开，也可以被状态
 * 恢复；`getState` 里带着文件夹路径，重启后仍是同一个目录。
 *
 * 交互：
 *   - 折叠态只列文件名/路径/体积；点行展开就地读取并预览内容
 *     （文本/图片/音频/视频；PDF、Office 等给「在 Obsidian 中打开」）；
 *   - 行首复选框多选，工具栏全选（三态），删除前弹确认；
 *   - 删除走 `fileManager.trashFile`，与 Obsidian 的「删除文件」设置一致
 *     （回收站或永久删除），删除后自动重扫。
 *
 * 扫描口径见 unreferencedScan.ts：resolvedLinks + frontmatterLinks +
 * Canvas 自解析；忽略规则复用模块设置（isFileAnOrphan）。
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
} from './unreferencedCore';
import { readTextPreview } from './unreferencedScan';

export const VIEW_TYPE_UNREFERENCED_FILES = 'find-unlinked-files-panel';

interface PanelState {
  folder?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class UnreferencedFilesView extends ItemView {
  private folder = '';
  private entries: TFile[] = [];
  private readonly selected = new Set<string>();
  private expanded = new Set<string>();
  private readonly textCache = new Map<string, { text: string; truncated: boolean }>();
  private scanSeq = 0;
  /** 列表分批渲染的令牌：重扫/关面板时作废在飞的批次。 */
  private renderToken = 0;
  private scanning = false;
  private scanError: string | null = null;
  private listEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private folderEl!: HTMLElement;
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
    return this.folder ? `未引用 · ${folderDisplayName(this.folder)}` : '未引用文件';
  }

  getIcon(): string {
    return 'unlink';
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), folder: this.folder };
  }

  override async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const next = (state ?? {}) as PanelState;
    this.folder = normalizeFolderPath(typeof next.folder === 'string' ? next.folder : '');
    await super.setState(state, result);
    if (this.listEl) await this.refresh();
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('fur-panel');
    this.buildChrome();
    this.listEl = this.contentEl.createDiv({ cls: 'fur-list' });
    // 文件在别处被改写时清掉预览缓存，下次展开读新内容。
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        this.textCache.delete(file.path);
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
      attr: { type: 'button', 'aria-label': '重新扫描', title: '重新扫描' },
    });
    setIcon(rescan, 'refresh-cw');
    rescan.addEventListener('click', () => {
      void this.refresh();
    });

    const folderRow = header.createDiv({ cls: 'fur-folder-row' });
    this.folderEl = folderRow.createSpan({ cls: 'fur-folder' });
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
    this.folderEl.setText(`文件夹：${this.folder || '库根'}`);
    this.folderEl.setAttr('title', this.folder || '/');
  }

  /* ------------------------------------------------------------------ */
  /* 扫描与列表                                                          */
  /* ------------------------------------------------------------------ */

  async refresh(): Promise<void> {
    const seq = (this.scanSeq += 1);
    this.entries = [];
    this.selected.clear();
    this.scanning = true;
    this.scanError = null;
    this.renderFolderLabel();
    this.renderList();
    this.updateToolbar();
    try {
      const files = await this.plugin.scanUnreferencedFiles(this.folder);
      if (seq !== this.scanSeq) return;
      this.entries = files;
      // 只保留仍存在的展开态，避免重扫后展开的是已删文件。
      this.expanded = new Set(
        [...this.expanded].filter((path) => this.app.vault.getAbstractFileByPath(path) instanceof TFile),
      );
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
      this.listEl.createDiv({ cls: 'fur-empty fur-scanning', text: '正在扫描库内链接…' });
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
      empty.createDiv({ text: '这个文件夹里没有被任何笔记引用的文件。' });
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

  private renderEntry(file: TFile): void {
    const row = this.listEl.createDiv({ cls: 'fur-item' });
    row.dataset.path = file.path;

    const head = row.createDiv({ cls: 'fur-item-head' });
    head.setAttr('title', file.path);

    const check = head.createEl('input', { type: 'checkbox', cls: 'fur-check' });
    check.checked = this.selected.has(file.path);
    check.addEventListener('click', (event) => event.stopPropagation());
    check.addEventListener('change', () => {
      if (check.checked) this.selected.add(file.path);
      else this.selected.delete(file.path);
      this.updateToolbar();
    });

    const chevron = head.createSpan({ cls: 'fur-chevron' });
    setIcon(chevron, this.expanded.has(file.path) ? 'chevron-down' : 'chevron-right');

    const fileIcon = head.createSpan({ cls: 'fur-icon' });
    setIcon(fileIcon, iconForExtension(file.extension));

    head.createSpan({ cls: 'fur-name', text: file.basename });
    head.createSpan({ cls: 'fur-ext', text: file.extension ? `.${file.extension}` : '' });
    head.createSpan({ cls: 'fur-meta', text: formatBytes(file.stat.size) });

    head.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input')) return;
      this.toggleEntry(file, row, chevron);
    });

    if (this.expanded.has(file.path)) this.mountPreview(file, row);
  }

  private toggleEntry(file: TFile, row: HTMLElement, chevron: HTMLElement): void {
    const existing = row.querySelector<HTMLElement>('.fur-preview');
    if (existing) {
      existing.remove();
      this.expanded.delete(file.path);
      setIcon(chevron, 'chevron-right');
      return;
    }
    this.expanded.add(file.path);
    setIcon(chevron, 'chevron-down');
    this.mountPreview(file, row);
  }

  private mountPreview(file: TFile, row: HTMLElement): void {
    const host = row.createDiv({ cls: 'fur-preview' });
    const bar = host.createDiv({ cls: 'fur-preview-bar' });
    bar.createSpan({ cls: 'fur-preview-path', text: file.path });
    const openBtn = bar.createEl('button', {
      cls: 'fur-preview-open',
      text: '在 Obsidian 中打开',
      attr: { type: 'button' },
    });
    openBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void this.openFile(file);
    });
    const body = host.createDiv({ cls: 'fur-preview-body' });
    void this.fillPreview(file, body);
  }

  private async openFile(file: TFile): Promise<void> {
    try {
      const leaf = this.app.workspace.getLeaf('tab');
      await leaf.openFile(file);
      this.app.workspace.revealLeaf(leaf);
    } catch (error) {
      new Notice(`打开失败：${errorText(error)}`);
    }
  }

  private async fillPreview(file: TFile, body: HTMLElement): Promise<void> {
    const kind = previewKindOf(file.extension);
    try {
      if (kind === 'image') {
        const img = body.createEl('img', { cls: 'fur-preview-image' });
        img.src = this.app.vault.getResourcePath(file);
        img.alt = file.name;
        body.createDiv({
          cls: 'fur-preview-note',
          text: `${formatBytes(file.stat.size)} · 图片预览`,
        });
        return;
      }
      if (kind === 'audio' || kind === 'video') {
        const media = body.createEl(kind, { cls: `fur-preview-${kind}` });
        media.controls = true;
        media.src = this.app.vault.getResourcePath(file);
        body.createDiv({
          cls: 'fur-preview-note',
          text: `${formatBytes(file.stat.size)} · ${kind === 'audio' ? '音频' : '视频'}预览`,
        });
        return;
      }
      if (kind === 'text') {
        const cached = this.textCache.get(file.path);
        const preview = cached ?? (await readTextPreview(this.app, file));
        if (!cached) this.textCache.set(file.path, preview);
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
        text: `${formatBytes(file.stat.size)} · 该格式不支持内联预览，点上方按钮打开。`,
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
      for (const file of this.entries) this.selected.add(file.path);
    } else {
      this.selected.clear();
    }
    this.syncCheckboxes();
    this.updateToolbar();
  }

  private syncCheckboxes(): void {
    if (!this.listEl) return;
    for (const row of Array.from(this.listEl.querySelectorAll<HTMLElement>('.fur-item'))) {
      const path = row.dataset.path;
      const check = row.querySelector<HTMLInputElement>('input.fur-check');
      if (path && check) check.checked = this.selected.has(path);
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
      this.statusEl.setText('正在扫描库内链接…');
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
    const totalSize = this.entries.reduce((sum, file) => sum + file.stat.size, 0);
    const base = `共 ${total} 个未引用文件 · ${formatBytes(totalSize)}`;
    this.statusEl.setText(selected > 0 ? `${base} · 已选 ${selected}` : base);
  }

  private selectedFiles(): TFile[] {
    const files: TFile[] = [];
    for (const path of this.selected) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) files.push(file);
    }
    return files;
  }

  private confirmDelete(): void {
    const files = this.selectedFiles();
    if (files.length === 0) {
      new Notice('请先勾选要删除的文件');
      return;
    }
    new UnreferencedDeleteModal(this.app, files, () => this.deleteFiles(files)).open();
  }

  private async deleteFiles(files: TFile[]): Promise<void> {
    if (this.statusEl) this.statusEl.setText(`正在删除 ${files.length} 个文件…`);
    let removed = 0;
    const failed: string[] = [];
    for (const file of files) {
      try {
        // 与 Obsidian 的「删除文件」设置一致：回收站或永久删除由系统决定。
        await this.app.fileManager.trashFile(file);
        this.textCache.delete(file.path);
        removed += 1;
      } catch (error) {
        failed.push(`${file.path}（${errorText(error)}）`);
      }
    }
    this.selected.clear();
    await this.refresh();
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
    private readonly files: TFile[],
    private readonly onConfirm: () => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, titleEl } = this;
    titleEl.setText(`删除 ${this.files.length} 个未引用文件？`);
    contentEl.createEl('p', {
      text: '这些文件没有任何笔记引用（统计口径：Obsidian 链接、frontmatter 与 Canvas；HTML/CSS 里的引用不计入）。删除会按 Obsidian 的「删除文件」设置移入回收站或永久删除，此操作不可撤销。',
    });
    const list = contentEl.createEl('ul', { cls: 'fur-confirm-list' });
    for (const file of this.files.slice(0, 15)) {
      list.createEl('li', { text: file.path });
    }
    if (this.files.length > 15) {
      contentEl.createEl('p', {
        cls: 'fur-confirm-more',
        text: `…以及另外 ${this.files.length - 15} 个文件`,
      });
    }
    const buttons = contentEl.createDiv({ cls: 'fur-confirm-buttons' });
    const cancel = buttons.createEl('button', { text: '取消', attr: { type: 'button' } });
    cancel.addEventListener('click', () => this.close());
    const confirm = buttons.createEl('button', {
      cls: 'mod-warning',
      text: `删除 ${this.files.length} 个文件`,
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
