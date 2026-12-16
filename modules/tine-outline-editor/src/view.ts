import { FileView, Notice, TFile, WorkspaceLeaf, type ViewStateResult } from "obsidian";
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
  /** 用户已经把标签页关掉；异步重载不能再把它拉回来。 */
  private closing = false;
  /** 这个标签页是去重逻辑自己关的；onClose 不要再连带关闭同路径的保留标签页。 */
  private dedupeClosing = false;
  /** 防止 active-leaf-change 与属性侧栏点击叠加触发两次磁盘版本检查。 */
  private checkingStale = false;
  /** 文件 modify 事件的短防抖：原生属性面板可能连续写多次。 */
  private staleTimer: number | null = null;
  /** 保存按钮（标脏时加圆点类）；save-control 的保存/脏状态探针也认这个视图。 */
  private saveActionEl: HTMLElement | null = null;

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

  // ---------------------------------------------------- save-control 探针

  /** save-control 的 handle：库内文件按 vault 目标归档（含写盘版本）。 */
  get vaultFile(): TFile | null {
    return this.file instanceof TFile ? this.file : null;
  }

  /** asExternalSaveHandle 要求的非空绝对路径（仅用于探针识别/日志）。 */
  get abs(): string {
    if (!this.filePath) return "";
    const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "";
    const rel = this.filePath.replace(/\\/g, "/");
    return base ? `${base.replace(/\\/g, "/").replace(/\/+$/, "")}/${rel}` : rel;
  }

  /** 当前 Tine 编辑器里是否有未落盘的编辑（实时；含同实例其它页缓冲）。 */
  isDirty(): boolean {
    return !this.journalsMode && this.plugin.editor.hasAnyDirty();
  }

  /** Ctrl+S / 保存按钮 / 保存并关闭：立刻把 Tine 的未落盘编辑写出去。 */
  async save(): Promise<void> {
    if (this.journalsMode || !this.filePath) return;
    await this.plugin.editor.saveAll();
    this.refreshSaveState();
  }

  /** save-control 下发自动落盘节奏（关=只标脏，Ctrl+S 才写）。 */
  configureAutoSave(opts: { enabled: boolean; delayMs: number }): void {
    this.plugin.editor.configureSaveControl(opts);
  }

  /** 「不保存并关闭 / 不保存并退出」：丢弃 PageHost 里的未落盘缓冲。 */
  discardPendingChanges(): void {
    void this.plugin.editor.discardDirty();
    this.refreshSaveState();
  }

  /** 刷新保存按钮的未保存圆点/提示与内容区脏类。 */
  refreshSaveState(): void {
    const dirty = this.isDirty();
    if (this.saveActionEl) {
      this.saveActionEl.toggleClass("tine-outline-save-dirty", dirty);
      this.saveActionEl.setAttribute(
        "aria-label",
        dirty ? "保存（有未保存更改）Ctrl+S" : "保存 Ctrl+S",
      );
    }
    this.contentEl.toggleClass("tine-outline-dirty", dirty);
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
      // carry an absolute `file:` URL or a Tine graph-relative `pages/…` path;
      // store the real vault path instead so links and `getActiveFile()` work.
      const raw = typeof state?.file === "string" && state.file ? state.file : previous;
      this.filePath = raw ? this.plugin.normalizeTinePath(raw) : raw;
      // Keep the base class's `file` current so `workspace.getActiveFile()` and
      // link/history handling see the note while Tine is in front.
      const file = this.filePath ? this.app.vault.getAbstractFileByPath(this.filePath) : null;
      this.file = file instanceof TFile ? file : null;
    }
    const changed = this.opened && (wasJournals !== this.journalsMode || previous !== this.filePath);
    if (changed && !this.journalsMode && this.filePath) {
      this.plugin.rememberLastTinePath(this.filePath);
      // 由 Tine 打开的「笔记属性」侧栏跟随当前页，不留在上一篇。
      this.plugin.followPropertiesPanel(this.filePath);
      // 这篇笔记登记的块链接文件被删/搬走时提醒一次（每批失效只提醒一次）。
      void this.plugin.notifyMissingBlockLinks(this.filePath);
    }
    // Never block Obsidian's state/layout pass on the iframe boot: the tab
    // title and history entry must settle before the editor finishes loading.
    if (changed) {
      void this.showRoute().then(() => {
        (this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
        this.app.workspace.requestSaveLayout();
        this.refreshSaveState();
      });
      // 原地跳转（Tine 链接、块链接文件）要进 Obsidian 的导航历史，
      // 否则标签页头部 ← 后退会回到更早的错误页面。首次挂载不记历史。
      if ((previous || wasJournals) && !result.history) result.history = true;
    }
    await super.setState(state, result);
  }

  async onOpen(): Promise<void> {
    this.opened = true;
    this.closing = false;
    this.contentEl.empty();
    this.contentEl.addClass("tine-outline-root");
    this.ensureHeaderAction();
    this.refreshSaveState();
    // setState is applied right after onOpen, so stay blank until then.
    if (this.journalsMode) await this.showJournals();
    else if (this.filePath) await this.showCurrent();
  }

  /** 去重逻辑关闭前调用：不要把这次关闭当成用户「关掉整篇笔记」。 */
  markDedupeClose(): void {
    this.dedupeClosing = true;
  }

  async onClose(): Promise<void> {
    this.closing = true;
    this.opened = false;
    this.reloading = false;
    if (this.staleTimer !== null) {
      window.clearTimeout(this.staleTimer);
      this.staleTimer = null;
    }
    this.plugin.forget(this);
    this.plugin.editor.release(this);
    this.plugin.scheduleTineHeaderCleanup(this);
    // 用户手动关标签页时，先记下关闭状态：同路径的异步打开/路由在短时间内
    // 不能再把它拉回来；同路径的其他重复标签页也一起关掉。
    if (!this.dedupeClosing) {
      this.plugin.noteTineClosed(this);
      if (this.filePath) this.plugin.editor.markClosed(this.filePath);
      this.plugin.closeRemainingTineLeaves(this);
    }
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
    // A hidden/background tab losing the shared frame should stay blank; only
    // tell the user when the tab in front really cannot get the editor.
    if (this.app.workspace.activeLeaf !== this.leaf) {
      this.message = null;
      return;
    }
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
    if (!this.opened || this.closing || this.journalsMode || !this.filePath) return;
    // 只刷新眼前这个 Tine 标签页；后台标签页等它自己激活时再走正常 open。
    if (this.app.workspace.activeLeaf !== this.leaf) return;
    const file = this.file;
    if (file) {
      // 外部可能刚改过 frontmatter。先把磁盘新头接管为合并基线，再 flush
      // Tine 的正文；否则 PageHost 会拿内存里的旧头把外部改动盖回去。
      await this.plugin.editor.adoptDiskFrontmatter(this.filePath);
      if (!this.opened || this.closing) return;
      if (!(await this.plugin.editor.flush(this.filePath))) {
        console.warn(`Tine outline: refusing to reload ${this.filePath}; pending edits did not flush`);
        return;
      }
      if (!this.opened || this.closing) return;
    }
    // 先丢内核里的旧页面，再重建 iframe：前端 document 里可能还有 active
    // edit，只推新文本会让下一次属性保存命中旧身份。
    await this.plugin.editor.discard(this.filePath);
    if (!this.opened || this.closing) return;
    if (file && (await this.plugin.editor.reloadPage(file))) return;
    if (!this.opened || this.closing) return;
    // 不要 detach 再开新标签页：那样用户点关闭时，重载还会把标签页重新
    // 拉回来（看起来「关不掉」），并发重载也会留下重复标签页。直接在原
    // 标签页里丢掉旧 iframe 再挂一个新的。
    this.reloading = true;
    try {
      this.plugin.editor.destroy();
      this.contentEl.empty();
      await this.showCurrent();
    } finally {
      this.reloading = false;
    }
  }

  /** 完整 YAML 编辑器读盘前，先把 Tine 还没落盘的正文写出去。 */
  async flushToDisk(): Promise<boolean> {
    if (!this.opened || this.journalsMode || !this.filePath) return true;
    if (this.app.workspace.activeLeaf !== this.leaf) return true;
    return this.plugin.editor.flush(this.filePath);
  }

  /**
   * 回到 Tine 时核一次磁盘版本：Obsidian 原生属性面板、其他程序或同步工具
   * 可能刚改过 frontmatter。磁盘版本比 PageHost 新就软重载当前页；没变则
   * 什么都不做，避免每次切标签页都重置滚动位置/编辑状态。
   */
  async reloadIfChanged(): Promise<void> {
    if (this.closing || this.checkingStale || this.reloading) return;
    if (!this.opened || this.journalsMode || !this.filePath) return;
    if (this.app.workspace.activeLeaf !== this.leaf) return;
    // Tine 自己的保存也会触发 vault.modify；那不是“外部改动”。
    if (this.plugin.editor.isOwnWrite(this.filePath)) return;
    this.checkingStale = true;
    try {
      if (!(await this.plugin.editor.isStale(this.filePath))) return;
      await this.reloadFromDisk();
    } catch (error) {
      console.warn("Tine outline: stale page check failed", error);
    } finally {
      this.checkingStale = false;
    }
  }

  /** modify 事件后稍等再核版本：属性面板可能在 blur 后异步写完。 */
  scheduleReloadIfChanged(delay = 250): void {
    if (this.closing) return;
    if (this.staleTimer !== null) window.clearTimeout(this.staleTimer);
    this.staleTimer = window.setTimeout(() => {
      this.staleTimer = null;
      void this.reloadIfChanged();
    }, delay);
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
    // setState 的异步 showRoute 可能落在用户已关闭标签页之后；此时不能再
    // 把 iframe 挂回一个已经 detach 的容器，否则会留下「复活」的标签页。
    if (this.closing || !this.opened) return;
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
    if (this.closing || !this.opened) return;
    const file = this.app.vault.getAbstractFileByPath(this.filePath);
    if (!(file instanceof TFile)) {
      this.showMessage(`无法用 Tine 打开：${this.filePath} 不是 Markdown 文件`);
      return;
    }
    this.prepareContent();
    const shown = await this.plugin.editor.show(this.contentEl, this, file);
    if (!shown.ok && this.opened && !this.closing) {
      this.showMessage(shown.message);
      return;
    }
  }

  /** Journals 日志流：Tine 自己的连续日记 feed，不绑定某一篇笔记。 */
  private async showJournals(): Promise<void> {
    this.prepareContent();
    const shown = await this.plugin.editor.showJournals(this.contentEl, this);
    if (!shown.ok) {
      this.showMessage(shown.message);
      return;
    }
  }

  /** Header button: hand the note back to its normal editor. */
  private ensureHeaderAction(): void {
    if (this.headerActionAdded) return;
    this.headerActionAdded = true;
    this.saveActionEl = this.addAction("save", "保存 Ctrl+S", () => void this.save());
    this.addAction("file-text", "用 Obsidian 编辑器打开", () => void this.openAsMarkdown());
    this.addAction("info", "在侧栏打开笔记属性", () => void this.openPropertiesPanel());
  }

  private async openPropertiesPanel(): Promise<void> {
    if (!this.filePath) return;
    await this.plugin.openPropertiesPanel(this.filePath);
  }

  private async openAsMarkdown(): Promise<void> {
    if (!this.filePath) return;
    const path = this.filePath;
    // 手动保存模式下切回原生编辑器前先把 Tine 的未落盘编辑写出去，
    // 否则原生编辑器读到的还是旧磁盘内容。
    if (this.isDirty() && !(await this.plugin.editor.saveAll())) {
      new Notice("Tine 保存未完成，无法安全切换编辑器；请处理冲突后再试。");
      return;
    }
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
