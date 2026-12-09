import { FileView, TFile, WorkspaceLeaf, type ViewStateResult } from "obsidian";
import type TineOutlinePlugin from "./main";

export const VIEW_TYPE_TINE_OUTLINE = "tine-outline-editor-view";

interface TineViewState {
  file?: string;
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
  private opened = false;
  private headerActionAdded = false;
  private message: HTMLElement | null = null;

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

  getViewType(): string {
    return VIEW_TYPE_TINE_OUTLINE;
  }

  getDisplayText(): string {
    if (!this.filePath) return "Tine 大纲编辑器";
    return this.filePath.split("/").pop()?.replace(/\.(md|markdown)$/i, "") ?? "Tine 大纲编辑器";
  }

  getIcon(): string {
    return "list-tree";
  }

  getState(): Record<string, unknown> {
    return { file: this.filePath } satisfies TineViewState;
  }

  async setState(state: TineViewState, result: ViewStateResult): Promise<void> {
    const previous = this.filePath;
    // An empty state object arrives while the leaf is still being created;
    // never let it wipe a path that is already mounted.
    this.filePath =
      typeof state?.file === "string" && state.file ? state.file : previous;
    // Keep the base class's `file` current so `workspace.getActiveFile()` and
    // link/history handling see the note while Tine is in front.
    const file = this.filePath ? this.app.vault.getAbstractFileByPath(this.filePath) : null;
    this.file = file instanceof TFile ? file : null;
    const changed = this.opened && previous !== this.filePath;
    if (changed) this.plugin.rememberLastTinePath(this.filePath);
    // Never block Obsidian's state/layout pass on the iframe boot: the tab
    // title and history entry must settle before the editor finishes loading.
    if (changed) {
      void this.showCurrent().then(() => {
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
    if (this.filePath) await this.showCurrent();
  }

  async onClose(): Promise<void> {
    this.opened = false;
    this.plugin.forget(this);
    this.plugin.editor.release(this);
  }

  /** Take the shared editor into this tab and show this note. */
  async claimEditor(): Promise<void> {
    if (!this.opened || !this.filePath) return;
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
    this.contentEl.empty();
    this.contentEl.addClass("tine-outline-root");
    const box = this.contentEl.createDiv({ cls: "tine-outline-message" });
    box.createEl("p", { text: "Tine 编辑器正在另一个标签页里（全局只有一个实例）。" });
    const button = box.createEl("button", { text: "在这个标签页打开" });
    button.addEventListener("click", () => void this.claimEditor());
    this.message = box;
  }

  /** Keep the path correct when Obsidian renames the open file. */
  handleRename(oldPath: string, newPath: string): void {
    if (this.filePath !== oldPath) return;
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

  private async showCurrent(): Promise<void> {
    if (!this.filePath) return;
    const file = this.app.vault.getAbstractFileByPath(this.filePath);
    if (!(file instanceof TFile)) {
      this.showMessage(`无法用 Tine 打开：${this.filePath} 不是 Markdown 文件`);
      return;
    }
    this.clearMessage();
    this.contentEl.style.position = "relative";
    this.contentEl.style.overflow = "hidden";
    this.contentEl.style.padding = "0";
    const shown = await this.plugin.editor.show(this.contentEl, this, file);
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
