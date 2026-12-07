/**
 * Tine outline editor module for the merged Obsidian plugin.
 *
 * Deliberately not an extension handler: it never claims `.md`, never
 * replaces MD Editor, and opens only from its command, ribbon icon or file
 * context menu. Each view is an isolated iframe running the upstream Tine
 * Solid app.
 */
import { Menu, Notice, Plugin, TFile } from "obsidian";
import { TineOutlineView, VIEW_TYPE_TINE_OUTLINE } from "./view";
import { stopStaticServer } from "./server";

const MARKDOWN = /\.(md|markdown)$/i;

export default class TineOutlinePlugin extends Plugin {
  private readonly views = new Set<TineOutlineView>();

  async onload(): Promise<void> {
    this.registerView(VIEW_TYPE_TINE_OUTLINE, (leaf) => {
      const view = new TineOutlineView(leaf, this);
      this.views.add(view);
      return view;
    });

    this.addRibbonIcon("list-tree", "用 Tine 大纲编辑器打开当前文件", () => {
      void this.openActive();
    });

    this.addCommand({
      id: "open-current-in-tine-outline",
      name: "用 Tine 大纲编辑器打开当前文件",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !MARKDOWN.test(file.path)) return false;
        if (!checking) void this.openFile(file);
        return true;
      },
    });

    this.addCommand({
      id: "open-in-tine-outline",
      name: "在新标签页用 Tine 大纲编辑器打开…",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !MARKDOWN.test(file.path)) return false;
        if (!checking) void this.openFile(file, true);
        return true;
      },
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu: Menu, file) => {
        if (!(file instanceof TFile) || !MARKDOWN.test(file.path)) return;
        menu.addItem((item) =>
          item
            .setTitle("用 Tine 大纲编辑器打开")
            .setIcon("list-tree")
            .setSection("open")
            .onClick(() => void this.openFile(file))
        );
      })
    );

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (!(file instanceof TFile)) return;
        for (const view of this.views) view.handleRename(oldPath, file.path);
      })
    );
  }

  onunload(): void {
    this.views.clear();
    void stopStaticServer();
  }

  forget(view: TineOutlineView): void {
    this.views.delete(view);
  }

  private async openActive(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file || !MARKDOWN.test(file.path)) {
      new Notice("当前文件不是 Markdown 文件");
      return;
    }
    await this.openFile(file);
  }

  private async openFile(file: TFile, forceNew = false): Promise<void> {
    if (!MARKDOWN.test(file.path)) {
      new Notice("Tine 大纲编辑器只支持 Markdown 文件");
      return;
    }
    if (!forceNew) {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_TINE_OUTLINE)) {
        const state = leaf.view.getState() as { file?: string };
        if (state.file === file.path) {
          await this.app.workspace.revealLeaf(leaf);
          return;
        }
      }
    }
    const leaf = this.app.workspace.getLeaf(forceNew ? "tab" : false);
    await leaf.setViewState({
      type: VIEW_TYPE_TINE_OUTLINE,
      state: { file: file.path },
      active: true,
    });
    await this.app.workspace.revealLeaf(leaf);
  }
}
