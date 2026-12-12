import { FileView, TFile, WorkspaceLeaf, type ViewStateResult } from "obsidian";
import type TineOutlinePlugin from "./main";

export const VIEW_TYPE_TINE_OUTLINE = "tine-outline-editor-view";

interface TineViewState {
  file?: string;
  /** 这个标签页显示的是 Tine 的 Journals 日志流，而不是某一篇笔记。 */
  journals?: boolean;
}

/**
 * A tab in the workspace that shows a note in Tine.
 *
 * The editor itself belongs to `TineEditorHost` — one frame for the whole
 * workspace. This view only lends it a place to live: it takes the frame into
 * its own content element while it is in front, shows a "taken over" card when
 * another tab grabs it, and hands it back when it closes.
 */
export class TineOutlineView extends FileView {
  private readonly plugin: TineOutlinePlugin;
  private filePath = "";
  private journalsMode = false;
  private opened = false;
  private headerActionAdded = false;
  private message: HTMLElement | null = null;
  /** 完整 YAML 保存后的受控重建，期间不显示「编辑器在另一个标签页」。 */
  private reloading = false;

  constructor(leaf: WorkspaceLeaf, plugin: TineOutlinePlugin) {
    super(leaf);
    this.plugin = plugin;
    this.navigation = true;
    // The leaf is created before its state arrives, so there is a moment with
    // no file at all; that must be allowed rather than treated as an error.
    this.allowNoFile = true;
  }

  /** Path of the note on screen; `this.file` is kept in sync for Obsidian. */
  get path(): string {
    return this.filePath;
  }

  /** 稳定标识：Journals 标签页没有文件路径，单用一个键区分它。 */
  get identityKey(): string {
    return this.journalsMode ? "@journals" : this.filePath;
  }

  get isJournals(): boolean {
    return this.journalsMode;
  }

  getViewType(): string {
    return VIEW_TYPE_TINE_OUTLINE;
  }

  getDisplayText(): string {
    if (this.journalsMode) return "Tine Journals（日志流）";
    if (!this.filePath) return "Tine 大纲编辑器";
    return this.filePath.split("/").pop()?.replace(/\.(md|markdown)$/i, "") ?? "Tine 大纲编辑器";
  }

  getIcon(): string {
    return this.journalsMode ? "calendar" : "list-tree";
  }

  getState(): Record<string, unknown> {
    return this.journalsMode
      ? ({ journals: true } satisfies TineViewState)
      : ({ file: this.filePath } satisfies TineViewState);
  }

  async setState(state: TineViewState, result: ViewStateResult): Promise<void> {
    const previous = this.filePath;
    const wasJournals = this.journalsMode;
    if (state?.journals === true) {
      this.journalsMode = true;
      this.filePath = "";
      this.file = null;
    } else {
      this.journalsMode = false;
      // An empty state object arrives while the leaf is still being created;
      // never let it wipe a path that is already mounted. Restored tabs can
      // carry an absolute `file:` URL; store the vault path instead so links
      // and `getActiveFile()` keep working.
      const raw = typeof state?.file === "string" && state.file ? state.file : previous;
      this.filePath = raw ? this.plugin.normalizeInputPath(raw) : raw;
      // Keep the base class's `file` current so `workspace.getActiveFile()` and
      // link/history handling see the note while Tine is in front.
      const file = this.filePath ? this.app.vault.getAbstractFileByPath(this.filePath) : null;
      this.file = file instanceof TFile ? file : null;
    }
    const changed = this.opened && (wasJournals !== this.journalsMode || previous !== this.filePath);
    if (changed && !this.journalsMode && this.filePath) {
      this.plugin.rememberLastTinePath(this.filePath);
    }
    // Never block Obsidian's state/layout pass on the iframe boot: the tab
    // title and history entry must settle before the editor finishes loading.
    if (changed) {
      void this.showRoute().then(() => {
        (this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
        this.app.workspace.requestSaveLayout();
      });
    }
    await super.setState(state, result);
  }

  async onOpen(): Promise<void> {
    this.opened = true;
    this.contentEl.empty();
    this.contentEl.addClass("tine-outline-root");
    this.ensureHeaderAction();
    // setState is applied right after onOpen, so stay blank until then.
    if (this.journalsMode) await this.showJournals();
    else if (this.filePath) await this.showCurrent();
  }

  async onClose(): Promise<void> {
    this.opened = false;
    this.plugin.forget(this);
    this.plugin.editor.release(this);
  }

  /** Take the shared editor into this tab and show this note or Journals. */
  async claimEditor(): Promise<void> {
    if (!this.opened) return;
    if (this.journalsMode) {
      await this.showJournals();
      return;
    }
    if (!this.filePath) return;
    await this.showCurrent();
  }

  /** The editor already belongs to this tab: only re-place the overlay. */
  revealEditor(): void {
    if (!this.opened) return;
    this.plugin.editor.reveal(this, this.contentEl);
  }

  /** Another tab took the one editor; say so instead of leaving a blank page. */
  lostEditor(): void {
    if (!this.opened) return;
    if (this.reloading) return;
    this.contentEl.empty();
    this.contentEl.addClass("tine-outline-root");
    const box = this.contentEl.createDiv({ cls: "tine-outline-message" });
    box.createEl("p", { text: "Tine 编辑器正在另一个标签页里（全局只有一个实例）。" });
    const button = box.createEl("button", { text: "在这个标签页打开" });
    button.addEventListener("click", () => void this.claimEditor());
    this.message = box;
  }

  /**
   * 宿主侧改了磁盘上的 frontmatter（完整 YAML 编辑器）后，PageHost 里的
   * 页面缓冲还是旧的；把当前页重新推一遍，避免下一次属性保存把旧头写回去。
   */
  async reloadFromDisk(): Promise<void> {
    if (!this.opened || this.journalsMode || !this.filePath) return;
    // 只刷新眼前这个 Tine 标签页；后台标签页等它自己激活时再走正常 open。
    if (this.app.workspace.activeLeaf !== this.leaf) return;
    // 先丢内核里的旧页面，再重建 iframe：前端 document 里可能还有 active
    // edit，只推新文本会让下一次属性保存命中旧身份。
    const file = this.file;
    await this.plugin.editor.discard(this.filePath);
    if (file && (await this.plugin.editor.reloadPage(file))) return;
    this.reloading = true;
    this.plugin.editor.destroy();
    // 同一个 leaf 上 setViewState 对相同 type/state 是 no-op，旧视图会没有
    // iframe；关闭再开一个新标签页才能保证拿到全新 document。
    this.leaf.detach();
    if (file) await this.plugin.openFile(file, true);
  }

  /** 完整 YAML 编辑器读盘前，先把 Tine 还没落盘的正文写出去。 */
  async flushToDisk(): Promise<boolean> {
    if (!this.opened || this.journalsMode || !this.filePath) return true;
    if (this.app.workspace.activeLeaf !== this.leaf) return true;
    return this.plugin.editor.flush(this.filePath);
  }

  /** Keep the path correct when Obsidian renames the open file. */
  handleRename(oldPath: string, newPath: string): void {
    if (this.journalsMode || this.filePath !== oldPath) return;
    this.filePath = newPath;
    const file = this.app.vault.getAbstractFileByPath(newPath);
    this.file = file instanceof TFile ? file : null;
    this.plugin.rememberLastTinePath(newPath);
    // The graph still holds the old path, so this lands on the cold-mount
    // fallback and reopens the note under its new name.
    if (this.opened && this.plugin.editor.current === this) void this.showCurrent();
    this.app.workspace.requestSaveLayout();
  }

  /** The shared editor just landed here: drop any placeholder card. */
  takeEditor(): void {
    this.clearMessage();
  }

  notifyLinksChanged(): void {
    this.plugin.editor.notifyLinksChanged();
  }

  private async showRoute(): Promise<void> {
    if (this.journalsMode) await this.showJournals();
    else if (this.filePath) await this.showCurrent();
  }

  private prepareContent(): void {
    this.clearMessage();
    this.contentEl.style.position = "relative";
    this.contentEl.style.overflow = "hidden";
    this.contentEl.style.padding = "0";
  }

  private async showCurrent(): Promise<void> {
    if (this.journalsMode || !this.filePath) return;
    const file = this.app.vault.getAbstractFileByPath(this.filePath);
    if (!(file instanceof TFile)) {
      this.showMessage(`无法用 Tine 打开：${this.filePath} 不是 Markdown 文件`);
      return;
    }
    this.prepareContent();
    const shown = await this.plugin.editor.show(this.contentEl, this, file);
    if (!shown.ok) {
      this.showMessage(shown.message);
      return;
    }
    this.app.workspace.requestSaveLayout();
  }

  /** Journals 日志流：Tine 自己的连续日记 feed，不绑定某一篇笔记。 */
  private async showJournals(): Promise<void> {
    this.prepareContent();
    const shown = await this.plugin.editor.showJournals(this.contentEl, this);
    if (!shown.ok) {
      this.showMessage(shown.message);
      return;
    }
    this.app.workspace.requestSaveLayout();
  }

  /** Header button: hand the note back to its normal editor. */
  private ensureHeaderAction(): void {
    if (this.headerActionAdded) return;
    this.headerActionAdded = true;
    this.addAction("file-text", "用 Obsidian 编辑器打开", () => void this.openAsMarkdown());
  }

  private async openAsMarkdown(): Promise<void> {
    if (!this.filePath) return;
    const path = this.filePath;
    this.plugin.bypassOnce(this.leaf);
    await this.leaf.setViewState({ type: "markdown", state: { file: path } });
  }

  private clearMessage(): void {
    this.message?.remove();
    this.message = null;
    if (this.contentEl.querySelector(".tine-outline-message")) this.contentEl.empty();
  }

  private showMessage(message: string): void {
    this.contentEl.empty();
    this.contentEl.addClass("tine-outline-root");
    const box = this.contentEl.createDiv({ cls: "tine-outline-message" });
    box.createEl("p", { text: message });
    this.message = box;
  }
}
