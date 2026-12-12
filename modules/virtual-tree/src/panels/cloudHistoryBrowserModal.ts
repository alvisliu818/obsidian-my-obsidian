/**
 * OneDrive 文件夹/总历史浏览面板。
 *
 * OneDrive Graph 只提供「单个文件」的版本列表，没有文件夹级或驱动器级的
 * 全局版本接口。所以这里先用 children 递归列出文件（只取元数据），点某个
 * 文件的「版本历史」再进入既有的 CloudHistoryModal，按需请求 versions。
 *
 * 入口：
 *  - 虚拟文档树右键 OneDrive 文件夹 →「OneDrive 文件夹历史…」；
 *  - 命令「打开 OneDrive 总历史」→ 根目录。
 */
import { App, Modal } from 'obsidian';
import { odListHistoryFiles, type OneDriveHistoryFile } from '../features/onedriveApi';
import { CloudHistoryModal } from './cloudHistoryModal';

function fmtTime(iso: string): string {
  if (!iso) return '时间未知';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtSize(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export class CloudHistoryBrowserModal extends Modal {
  private files: OneDriveHistoryFile[] = [];
  private truncated = false;
  private keyword = '';
  private loading = false;
  private listEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly rootPath: string,
    private readonly total: boolean,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('lgp-cloud-browser-modal');
    this.titleEl.setText(this.total ? 'OneDrive 总历史' : 'OneDrive 文件夹历史');
    const { contentEl } = this;
    contentEl.addClass('lgp-cloud-browser');
    contentEl.addClass('lgp-cloud-history');
    const name = this.rootPath.replace(/\/+$/, '').split('/').pop() || '/';
    contentEl.createEl('h3', {
      text: this.total ? 'OneDrive 总历史' : `OneDrive 文件夹历史 · ${name}`,
    });
    contentEl.createDiv({ cls: 'lgp-cloud-history-path', text: this.rootPath });
    contentEl.createDiv({
      cls: 'lgp-cloud-history-muted',
      text: this.total
        ? 'OneDrive 没有驱动器级版本列表；这里按修改时间列出文件，点「版本历史」查看该文件的 Graph 版本。'
        : 'OneDrive 没有文件夹级版本接口；这里列出文件夹内文件，点「版本历史」查看单个文件的版本。',
    });

    const toolbar = contentEl.createDiv({ cls: 'lgp-cloud-browser-toolbar' });
    const search = toolbar.createEl('input', {
      type: 'text',
      placeholder: '筛选文件路径…',
      cls: 'lgp-cloud-browser-search',
    });
    search.addEventListener('input', () => {
      this.keyword = search.value.trim().toLowerCase();
      this.renderList();
    });
    const refresh = toolbar.createEl('button', { text: '刷新' });
    refresh.addEventListener('click', () => void this.load());

    this.statusEl = contentEl.createDiv({ cls: 'lgp-cloud-browser-status' });
    this.listEl = contentEl.createDiv({ cls: 'lgp-cloud-browser-list' });
    void this.load();
  }

  onClose(): void {
    this.contentEl.empty();
    this.listEl = null;
    this.statusEl = null;
  }

  private async load(): Promise<void> {
    if (this.loading || !this.listEl || !this.statusEl) return;
    this.loading = true;
    this.files = [];
    this.truncated = false;
    this.listEl.empty();
    this.statusEl.setText('正在读取 OneDrive 文件列表…');
    try {
      const result = await odListHistoryFiles(this.rootPath, {
        maxFiles: 1200,
        maxDepth: 12,
      });
      this.files = result.files;
      this.truncated = result.truncated;
      this.renderList();
    } catch (e) {
      this.statusEl.empty();
      this.statusEl.createDiv({
        cls: 'lgp-cloud-history-error',
        text: String(e).slice(0, 300),
      });
      const retry = this.statusEl.createEl('button', { text: '重试' });
      retry.addEventListener('click', () => void this.load());
    } finally {
      this.loading = false;
    }
  }

  private renderList(): void {
    if (!this.listEl || !this.statusEl) return;
    const keyword = this.keyword;
    const visible = keyword
      ? this.files.filter((file) =>
          file.path.toLowerCase().includes(keyword)
          || file.name.toLowerCase().includes(keyword))
      : this.files;

    this.statusEl.empty();
    this.statusEl.setText(
      `共 ${visible.length} 个文件`
      + (visible.length !== this.files.length ? `（已筛选，总 ${this.files.length}）` : '')
      + (this.truncated ? '；列表已触顶，仅显示前 1200 个文件' : ''),
    );
    this.listEl.empty();
    if (visible.length === 0) {
      this.listEl.createDiv({
        cls: 'lgp-cloud-history-muted',
        text: this.files.length === 0 ? '没有找到文件。' : '没有匹配的文件。',
      });
      return;
    }

    for (const file of visible) {
      const row = this.listEl.createDiv({ cls: 'lgp-cloud-browser-row' });
      const main = row.createDiv({ cls: 'lgp-cloud-browser-main' });
      main.createDiv({ cls: 'lgp-cloud-browser-name', text: file.name });
      main.createDiv({
        cls: 'lgp-cloud-browser-path',
        text: file.path,
        attr: { title: file.path },
      });
      const meta = row.createDiv({ cls: 'lgp-cloud-browser-meta' });
      meta.createSpan({ text: fmtTime(file.modified) });
      if (file.size > 0) meta.createSpan({ text: fmtSize(file.size) });
      const btn = row.createEl('button', {
        text: '版本历史',
        cls: 'lgp-cloud-browser-btn',
      });
      btn.addEventListener('click', () =>
        new CloudHistoryModal(this.app, file.path).open(),
      );
    }
  }
}
