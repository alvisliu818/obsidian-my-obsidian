import { FileView, TFile, WorkspaceLeaf, type ViewStateResult } from "obsidian";
import * as path from "node:path";
import { existsSync } from "node:fs";
import type TineOutlinePlugin from "./main";
import { TineBridge } from "./bridge";
import { ensureStaticServer, serverToken } from "./server";

export const VIEW_TYPE_TINE_OUTLINE = "tine-outline-editor-view";

interface TineViewState {
  file?: string;
}

export class TineOutlineView extends FileView {
  private readonly plugin: TineOutlinePlugin;
  private filePath = "";
  private iframe: HTMLIFrameElement | null = null;
  private bridge: TineBridge | null = null;
  private session = "";
  private loadError: HTMLElement | null = null;
  private opened = false;
  private headerActionAdded = false;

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
    // Never block Obsidian's state/layout pass on the iframe boot: the tab
    // title and history entry must settle before the editor finishes loading.
    if (changed) {
      void this.mountEditor().then(() => {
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
    if (this.filePath) await this.mountEditor();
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

  async onClose(): Promise<void> {
    this.opened = false;
    this.plugin.forget(this);
    this.bridge?.dispose();
    this.bridge = null;
    this.iframe?.remove();
    this.iframe = null;
    this.session = "";
  }

  /** The vault's file list changed: the iframe's `[[...]]` index is stale. */
  notifyLinksChanged(): void {
    this.bridge?.notifyLinksChanged();
  }

  /** Keep the path correct when Obsidian renames the open file. */
  handleRename(oldPath: string, newPath: string): void {
    if (this.filePath !== oldPath) return;
    this.filePath = newPath;
    const file = this.app.vault.getAbstractFileByPath(newPath);
    this.file = file instanceof TFile ? file : null;
    if (this.opened) void this.mountEditor();
    this.app.workspace.requestSaveLayout();
  }

  private assetRoot(): string | null {
    const manifestDir = this.plugin.manifest.dir;
    if (!manifestDir) return null;
    // Obsidian's manifest.dir is vault-relative; existsSync would resolve it
    // against the app's process CWD instead of the vault.
    const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "";
    const absoluteManifestDir = path.isAbsolute(manifestDir)
      ? manifestDir
      : path.join(base, manifestDir);
    const candidates = [
      path.join(absoluteManifestDir, "tine-outline-editor", "web-dist"),
      path.join(absoluteManifestDir, "web-dist"),
    ];
    for (const candidate of candidates) {
      const indexPath = path.join(candidate, "index.html");
      if (existsSync(indexPath)) return candidate;
    }
    return null;
  }

  private async mountEditor(): Promise<void> {
    if (!this.filePath) return;
    const file = this.app.vault.getAbstractFileByPath(this.filePath);
    if (!(file instanceof TFile) || !/\.(md|markdown)$/i.test(file.path)) {
      this.showMessage(`无法用 Tine 打开：${this.filePath} 不是 Markdown 文件`);
      return;
    }
    if (!file.path) return;

    this.bridge?.dispose();
    this.bridge = null;
    this.iframe?.remove();
    this.iframe = null;

    const root = this.assetRoot();
    if (!root) {
      this.showMessage(
        "Tine 前端尚未构建或部署。请在本插件目录下运行模块构建（modules/tine-outline-editor）并重新部署。"
      );
      return;
    }

    let port = 0;
    try {
      port = await ensureStaticServer(root);
    } catch (error) {
      this.showMessage(`本地 Tine 服务启动失败：${String(error)}`);
      return;
    }

    this.session = crypto.randomUUID();
    const origin = `http://127.0.0.1:${port}`;
    const name = file.basename;
    const src = new URL(`${origin}/index.html`);
    src.searchParams.set("session", this.session);
    src.searchParams.set("token", serverToken());
    src.searchParams.set("path", file.path);
    src.searchParams.set("name", name);

    const frame = document.createElement("iframe");
    frame.className = "tine-outline-frame";
    frame.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:var(--background-primary);";
    this.contentEl.style.position = "relative";
    this.contentEl.style.overflow = "hidden";
    this.contentEl.style.padding = "0";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads");
    frame.setAttribute("allow", "clipboard-read; clipboard-write");
    frame.src = src.toString();
    this.iframe = frame;
    this.contentEl.appendChild(frame);

    this.bridge = new TineBridge({
      app: this.app,
      session: this.session,
      token: serverToken(),
      origin,
      frame,
      onError: (message) => console.error("Tine outline host:", message),
      syncProperties: () => this.plugin.settings.syncProperties !== false,
      links: {
        index: () => this.plugin.treeLinks.dto(),
        open: (name, newTab) =>
          this.plugin.treeLinks.open(name, {
            newTab,
            leaf: this.leaf,
            sourcePath: this.filePath,
          }),
        invalidate: () => this.plugin.treeLinks.invalidate(),
      },
    });

    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 15_000);
      frame.addEventListener(
        "load",
        () => {
          window.clearTimeout(timer);
          this.loadError?.remove();
          this.loadError = null;
          resolve();
        },
        { once: true }
      );
    });
  }

  private showMessage(message: string): void {
    this.contentEl.empty();
    this.contentEl.addClass("tine-outline-root");
    const box = this.contentEl.createDiv({ cls: "tine-outline-message" });
    box.createEl("p", { text: message });
    this.loadError = box;
  }
}
