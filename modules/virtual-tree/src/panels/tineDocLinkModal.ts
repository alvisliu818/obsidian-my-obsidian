/**
 * 「新建 Tine 文档链接…」弹窗（参考 siyuan-virtual-tree 的
 * `promptDocLinkChoice` / `createSiyuanDocLinkFile`）：
 *
 *   - 新建文档页签：输入名称，在「新建笔记的位置」建一篇 Tine 文档；
 *   - 选择已有文档页签：按标题/库内路径搜索并选中一篇已有 Markdown 文档；
 *   - 两种模式都只在右键目录里生成一个 `.tinelink` 链接文件。
 *
 * 真正的建文档/写链接在 mountPanel 里做；这里只负责选择与弹窗交互。
 */

import { Modal, type App, TFile } from 'obsidian';

export type TineDocLinkChoice =
  | { kind: 'new'; name: string }
  | { kind: 'existing'; file: TFile; title: string };

export interface TineDocLinkModalOptions {
  /** 「新建文档」页签里显示的创建位置。 */
  createLocationLabel: string;
  /** 根据标题算出将生成的 .tinelink 文件名（调用方负责重名加序号）。 */
  previewLinkName: (title: string) => string;
  onChoose: (choice: TineDocLinkChoice) => void;
}

const INVALID_NAME_CHARS = /[\\/:*?"<>|]/g;

/** 文档标题 → 安全的文件名主名（不含 .md / .tinelink）。 */
export function sanitizeTineDocName(title: string): string {
  let s = String(title ?? '')
    .replace(/\.(md|markdown)$/i, '')
    .replace(INVALID_NAME_CHARS, '_')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim();
  s = s.replace(/[. ]+$/g, '');
  if (!s) s = '未命名文档';
  if (s.length > 80) s = s.slice(0, 80).trim();
  return s || '未命名文档';
}

/** 链接文件名：`标题.tinelink`；重名 → `标题 (2).tinelink`（与思源默认一致）。 */
export function nextTineLinkFileName(title: string, isTaken: (fileName: string) => boolean): string {
  const base = sanitizeTineDocName(title);
  let candidate = `${base}.tinelink`;
  let n = 2;
  while (isTaken(candidate)) {
    candidate = `${base} (${n++}).tinelink`;
    if (n > 1000) break;
  }
  return candidate;
}

/** 可链接的已有文档：按关键词匹配标题或库内路径，最近修改的在前。 */
export function listTineDocCandidates(app: App, keyword: string, limit = 200): TFile[] {
  const q = String(keyword ?? '').trim().toLowerCase();
  const files = app.vault.getMarkdownFiles().filter((file) => {
    if (!q) return true;
    return file.basename.toLowerCase().includes(q) || file.path.toLowerCase().includes(q);
  });
  files.sort((a, b) => {
    const ma = Number(a.stat?.mtime ?? 0);
    const mb = Number(b.stat?.mtime ?? 0);
    return mb - ma || a.basename.localeCompare(b.basename, 'zh');
  });
  return files.slice(0, limit);
}

export class TineDocLinkModal extends Modal {
  private readonly opts: TineDocLinkModalOptions;
  private done = false;
  private mode: 'new' | 'existing' = 'new';
  private chosen: TFile | null = null;
  private nameInput!: HTMLInputElement;
  private searchInput!: HTMLInputElement;
  private listEl!: HTMLElement;
  private fileEl!: HTMLElement;
  private errEl!: HTMLElement;
  private pickedEl!: HTMLElement;
  private tabNew!: HTMLButtonElement;
  private tabExisting!: HTMLButtonElement;
  private newPane!: HTMLElement;
  private existingPane!: HTMLElement;
  private searchTimer = 0;
  private candidates: TFile[] = [];

  constructor(app: App, opts: TineDocLinkModalOptions) {
    super(app);
    this.opts = opts;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.style.maxWidth = '560px';
    contentEl.createEl('h3', { text: '新建 Tine 文档链接' });

    const tabs = contentEl.createDiv();
    tabs.style.cssText = 'display:flex;gap:6px;border-bottom:1px solid var(--background-modifier-border);margin-bottom:12px;';
    this.tabNew = tabs.createEl('button', { type: 'button', text: '新建文档' });
    this.tabExisting = tabs.createEl('button', { type: 'button', text: '选择已有文档' });
    for (const tab of [this.tabNew, this.tabExisting]) {
      tab.style.cssText = [
        'background:transparent',
        'border:none',
        'border-bottom:2px solid transparent',
        'border-radius:0',
        'padding:6px 10px',
        'cursor:pointer',
        'color:var(--text-muted)',
        'box-shadow:none',
      ].join(';');
    }
    this.tabNew.style.color = 'var(--text-normal)';
    this.tabNew.style.fontWeight = '600';
    this.tabNew.style.borderBottomColor = 'var(--interactive-accent)';
    this.tabNew.addEventListener('click', () => this.setMode('new'));
    this.tabExisting.addEventListener('click', () => this.setMode('existing'));

    // ---- 新建文档页签 ----
    this.newPane = contentEl.createDiv();
    const nameLabel = this.newPane.createDiv({ text: '文档名称' });
    nameLabel.style.cssText = 'margin-bottom:6px;';
    this.nameInput = this.newPane.createEl('input', {
      type: 'text',
      cls: 'vt-tinedoclink-input',
      attr: { placeholder: '未命名文档', spellcheck: 'false' },
    });
    this.nameInput.style.cssText = 'width:100%;padding:6px 8px;';
    const whereEl = this.newPane.createDiv();
    whereEl.style.cssText = 'margin-top:8px;font-size:12px;opacity:.7;';
    whereEl.setText(`创建到：${this.opts.createLocationLabel}`);
    const hintEl = this.newPane.createDiv({
      text: '落点可在 设置 → 外部挂载 → 新建笔记的位置 里改。',
    });
    hintEl.style.cssText = 'margin-top:6px;font-size:12px;opacity:.55;';
    this.nameInput.addEventListener('input', () => this.syncPreview());
    this.nameInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        this.submit();
      }
    });

    // ---- 选择已有文档页签 ----
    this.existingPane = contentEl.createDiv();
    this.existingPane.style.display = 'none';
    this.pickedEl = this.existingPane.createDiv({ text: '尚未选择文档' });
    this.pickedEl.style.cssText = 'font-size:12px;color:var(--text-muted);margin-bottom:8px;';
    this.searchInput = this.existingPane.createEl('input', {
      type: 'text',
      cls: 'vt-tinedoclink-search',
      attr: { placeholder: '搜索文档标题或库内路径…', spellcheck: 'false' },
    });
    this.searchInput.style.cssText = 'width:100%;padding:6px 8px;';
    this.listEl = this.existingPane.createDiv();
    this.listEl.style.cssText = [
      'margin-top:8px',
      'max-height:240px',
      'overflow-y:auto',
      'border:1px solid var(--background-modifier-border)',
      'border-radius:6px',
      'min-height:80px',
    ].join(';');
    const existingHint = this.existingPane.createDiv({
      text: '只生成 .tinelink 链接文件，不会新建或修改这篇文档的内容。',
    });
    existingHint.style.cssText = 'margin-top:6px;font-size:12px;opacity:.55;';
    this.searchInput.addEventListener('input', () => {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => this.loadCandidates(), 120);
    });
    this.searchInput.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      if (this.chosen) this.finish({ kind: 'existing', file: this.chosen, title: this.chosen.basename });
      else if (this.candidates.length === 1) {
        this.finish({ kind: 'existing', file: this.candidates[0], title: this.candidates[0].basename });
      }
    });

    this.errEl = contentEl.createDiv();
    this.errEl.style.cssText = 'min-height:18px;margin-top:8px;font-size:12px;color:var(--text-error);';

    this.fileEl = contentEl.createDiv();
    this.fileEl.style.cssText = 'margin-top:4px;font-size:12px;opacity:.55;';

    const row = contentEl.createDiv({ cls: 'lgp-name-prompt-row' });
    row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:10px;';
    const cancelBtn = row.createEl('button', { type: 'button', text: '取消' });
    cancelBtn.addEventListener('click', () => this.close());
    const okBtn = row.createEl('button', { type: 'button', cls: 'mod-cta', text: '创建链接' });
    okBtn.addEventListener('click', () => this.submit());

    this.loadCandidates();
    this.syncPreview();
    window.setTimeout(() => this.nameInput?.focus(), 0);
  }

  onClose(): void {
    window.clearTimeout(this.searchTimer);
    this.contentEl.empty();
  }

  private setMode(next: 'new' | 'existing'): void {
    this.mode = next;
    const isNew = next === 'new';
    for (const [tab, active] of [
      [this.tabNew, isNew],
      [this.tabExisting, !isNew],
    ] as const) {
      tab.style.color = active ? 'var(--text-normal)' : 'var(--text-muted)';
      tab.style.fontWeight = active ? '600' : '400';
      tab.style.borderBottomColor = active ? 'var(--interactive-accent)' : 'transparent';
    }
    this.newPane.style.display = isNew ? '' : 'none';
    this.existingPane.style.display = isNew ? 'none' : '';
    this.errEl.textContent = '';
    this.syncPreview();
    if (isNew) window.setTimeout(() => this.nameInput?.focus(), 0);
    else window.setTimeout(() => this.searchInput?.focus(), 0);
  }

  private syncPreview(): void {
    const title = this.mode === 'new'
      ? (this.nameInput?.value.trim() || '未命名文档')
      : (this.chosen?.basename || '未命名文档');
    this.fileEl.setText(`将生成：${this.opts.previewLinkName(title)}`);
    if (this.mode === 'existing') {
      this.pickedEl.setText(
        this.chosen ? `已选：${this.chosen.basename}（${this.chosen.path}）` : '尚未选择文档',
      );
    }
  }

  private loadCandidates(): void {
    if (!this.listEl) return;
    const got = listTineDocCandidates(this.app, this.searchInput?.value ?? '');
    this.candidates = got;
    if (this.chosen && !got.some((f) => f.path === this.chosen?.path)) this.chosen = null;
    this.renderCandidates();
    this.syncPreview();
  }

  private renderCandidates(): void {
    const listEl = this.listEl;
    listEl.empty();
    if (!this.candidates.length) {
      const empty = listEl.createDiv({
        text: this.searchInput.value.trim() ? '没有匹配的文档。' : '当前没有可链接的 Markdown 文档。',
      });
      empty.style.cssText = 'padding:12px;font-size:12px;color:var(--text-muted);';
      return;
    }
    for (const file of this.candidates) {
      const row = listEl.createDiv();
      row.style.cssText = 'padding:6px 8px;cursor:pointer;border-bottom:1px solid var(--background-modifier-border);';
      const title = row.createDiv({ text: file.basename });
      title.style.cssText = 'font-size:13px;color:var(--text-normal);';
      const path = row.createDiv({ text: file.path });
      path.style.cssText = 'font-size:11px;color:var(--text-muted);';
      if (this.chosen?.path === file.path) row.style.background = 'var(--background-modifier-hover)';
      row.addEventListener('click', () => {
        this.chosen = file;
        this.errEl.textContent = '';
        for (const child of Array.from(listEl.children) as HTMLElement[]) {
          child.style.background = '';
        }
        row.style.background = 'var(--background-modifier-hover)';
        this.syncPreview();
      });
      row.addEventListener('dblclick', () => {
        this.finish({ kind: 'existing', file, title: file.basename });
      });
    }
  }

  private submit(): void {
    if (this.mode === 'new') {
      const name = this.nameInput.value.trim();
      if (!name) {
        this.errEl.setText('请填写文档名称');
        this.nameInput.focus();
        return;
      }
      this.finish({ kind: 'new', name });
      return;
    }
    if (!this.chosen) {
      this.errEl.setText('请先选择一篇已有文档');
      return;
    }
    this.finish({ kind: 'existing', file: this.chosen, title: this.chosen.basename });
  }

  private finish(choice: TineDocLinkChoice): void {
    if (this.done) return;
    this.done = true;
    this.close();
    this.opts.onChoose(choice);
  }
}