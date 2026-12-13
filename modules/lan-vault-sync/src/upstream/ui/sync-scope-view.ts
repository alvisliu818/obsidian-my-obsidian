/**
 * The document tree of what LAN Sync takes part with.
 *
 * Folders start closed, so a vault with thousands of notes still opens
 * quickly. The counts come from the same rules the sync engine uses: the
 * folder scope in settings, ignored paths, the send size limit, and the
 * external roots.
 */

import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import { SYNC_SCOPE_VIEW_TYPE } from "../constants";
import type { SyncScopeFileNode, SyncScopeFolderNode, SyncScopeNode, SyncScopeTree } from "../types";
import { t, formatTime } from "../i18n";

export class SyncScopeView extends ItemView {
  private tree: SyncScopeTree | null = null;
  private loading = false;
  private error: string | null = null;
  private expanded = new Set<string>();
  private search = "";
  private searchTimer: number | null = null;
  private sequence = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly loadTree: () => Promise<SyncScopeTree>,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return SYNC_SCOPE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("scope.title");
  }

  getIcon(): string {
    return "folder-tree";
  }

  async onOpen(): Promise<void> {
    await this.refresh();
  }

  async refresh(): Promise<void> {
    const run = ++this.sequence;
    this.loading = true;
    this.error = null;
    this.render();
    try {
      const tree = await this.loadTree();
      if (run !== this.sequence) return;
      this.tree = tree;
      // A folder scope opens the folder itself; the whole vault stays
      // collapsed so a large tree does not draw every note.
      if (tree.scope !== null && tree.scope !== "" && tree.roots.length === 1) {
        this.expanded.add(tree.roots[0].path);
      }
    } catch (error) {
      if (run !== this.sequence) return;
      this.error = String(error);
    } finally {
      if (run === this.sequence) {
        this.loading = false;
        this.render();
      }
    }
  }

  private render(): void {
    const container = this.containerEl.children[1] as HTMLElement | undefined;
    if (!container) return;
    container.empty();
    container.addClass("sync-scope-container");

    const head = container.createDiv({ cls: "sync-scope-header" });
    head.createEl("h4", { text: t("scope.title") });
    const refresh = head.createEl("button", { text: t("scope.refresh"), cls: "sync-scope-refresh" });
    refresh.onclick = () => void this.refresh();

    const search = container.createEl("input", {
      type: "text",
      placeholder: t("scope.search"),
      cls: "sync-scope-search",
    });
    search.value = this.search;
    search.addEventListener("input", () => {
      this.search = search.value;
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        this.searchTimer = null;
        const hadFocus = this.containerEl.contains(document.activeElement);
        this.render();
        if (hadFocus) {
          const next = this.containerEl.querySelector<HTMLInputElement>(".sync-scope-search");
          next?.focus();
          const end = next?.value.length ?? 0;
          next?.setSelectionRange(end, end);
        }
      }, 180);
    });

    if (this.loading && !this.tree) {
      container.createEl("p", { text: t("scope.loading"), cls: "lan-sync-muted" });
      return;
    }
    if (this.error) {
      container.createEl("p", { text: t("scope.scanFailed", { error: this.error }), cls: "lan-sync-state-error" });
      return;
    }
    if (!this.tree) return;

    const summary = container.createDiv({ cls: "sync-scope-summary" });
    const scope = this.tree.scope;
    summary.createDiv({
      text: scope === null
        ? t("scope.invalid")
        : scope === ""
          ? t("scope.wholeVault")
          : t("scope.onlyFolder", { folder: this.tree.scopeLabel ?? scope }),
      cls: "sync-scope-scope",
    });
    summary.createDiv({
      text: t("scope.counts", { files: this.tree.fileCount, folders: this.tree.folderCount }),
      cls: "lan-sync-muted",
    });
    if (this.loading) summary.createSpan({ text: t("scope.scanning"), cls: "lan-sync-muted" });
    summary.createEl("span", {
      text: t("scope.generatedAt", { time: formatTime(this.tree.generatedAt) }),
      cls: "lan-sync-muted sync-scope-generated",
    });

    const treeBox = container.createDiv({ cls: "sync-scope-tree" });
    const nodes = this._filterNodes(this.tree.roots, this.search.trim().toLowerCase());
    if (nodes.length === 0) {
      treeBox.createEl("p", {
        text: this.search ? t("scope.noMatches") : t("scope.empty"),
        cls: "lan-sync-muted",
      });
      return;
    }
    this._renderNodes(treeBox, nodes, 0, this.search.trim().length > 0);
  }

  private _filterNodes(nodes: SyncScopeNode[], query: string): SyncScopeNode[] {
    if (!query) return nodes;
    const out: SyncScopeNode[] = [];
    for (const node of nodes) {
      if (node.kind === "file") {
        if (node.path.toLowerCase().includes(query)) out.push(node);
        continue;
      }
      const children = this._filterNodes(node.children, query);
      if (children.length > 0 || node.path.toLowerCase().includes(query)) {
        out.push({ ...node, children });
      }
    }
    return out;
  }

  private _renderNodes(
    parent: HTMLElement,
    nodes: SyncScopeNode[],
    depth: number,
    forceOpen: boolean,
  ): void {
    for (const node of nodes) {
      if (node.kind === "file") {
        this._renderFile(parent, node, depth);
      } else {
        this._renderFolder(parent, node, depth, forceOpen);
      }
    }
  }

  private _renderFile(parent: HTMLElement, node: SyncScopeFileNode, depth: number): void {
    const row = parent.createDiv({ cls: "sync-scope-row sync-scope-file" });
    row.style.setProperty("--sync-scope-depth", String(depth));
    const icon = row.createSpan({ cls: "sync-scope-icon" });
    setIcon(icon, "file");
    row.createSpan({ text: node.name, cls: "sync-scope-name" });
    if (node.external) row.createSpan({ text: t("scope.externalBadge"), cls: "sync-scope-badge" });
    row.createSpan({ text: formatBytes(node.size), cls: "sync-scope-size" });
    row.setAttribute("title", node.path);
    row.addEventListener("click", () => {
      void navigator.clipboard.writeText(node.path);
      new Notice(t("scope.pathCopied"));
    });
  }

  private _renderFolder(
    parent: HTMLElement,
    node: SyncScopeFolderNode,
    depth: number,
    forceOpen: boolean,
  ): void {
    const open = forceOpen || this.expanded.has(node.path);
    const row = parent.createDiv({ cls: "sync-scope-row sync-scope-folder" });
    row.style.setProperty("--sync-scope-depth", String(depth));
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-expanded", String(open));
    const chevron = row.createSpan({ cls: "sync-scope-chevron" });
    setIcon(chevron, open ? "chevron-down" : "chevron-right");
    const icon = row.createSpan({ cls: "sync-scope-icon" });
    setIcon(icon, open ? "folder-open" : "folder");
    row.createSpan({ text: node.name, cls: "sync-scope-name" });
    if (node.external) row.createSpan({ text: t("scope.externalBadge"), cls: "sync-scope-badge" });
    row.createSpan({ text: t("scope.fileCount", { count: node.fileCount }), cls: "sync-scope-count" });
    row.setAttribute("title", node.path);
    const toggle = () => {
      if (forceOpen) return;
      if (this.expanded.has(node.path)) this.expanded.delete(node.path);
      else this.expanded.add(node.path);
      this.render();
    };
    row.addEventListener("click", toggle);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggle();
      }
    });

    if (open && (node.children.length > 0 || forceOpen)) {
      const children = parent.createDiv({ cls: "sync-scope-children" });
      this._renderNodes(children, node.children, depth + 1, forceOpen);
    } else if (open && node.children.length === 0) {
      parent.createDiv({
        text: t("scope.emptyFolder"),
        cls: "lan-sync-muted sync-scope-empty-folder",
      });
    }
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
