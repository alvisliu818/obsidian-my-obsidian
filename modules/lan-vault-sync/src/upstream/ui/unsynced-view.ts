import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import { SYNC_UNSYNCED_VIEW_TYPE } from "../constants";
import { addStrings, t } from "../i18n";
import type { UnsyncedStrategy } from "../sync/unsynced-strategy";

export type { UnsyncedStrategy };

export interface UnsyncedViewItem {
  path: string;
  peerId: string;
  peerName: string;
  tooLargeHere?: boolean;
  tooLargeThere?: boolean;
}

export interface UnsyncedPeerGroup {
  id: string;
  name: string;
  items: UnsyncedViewItem[];
}

export type UnsyncedBatchAction = "retry" | "push" | "pull" | "both";

export interface UnsyncedViewActions {
  process(item: UnsyncedViewItem): Promise<void>;
  compare(item: UnsyncedViewItem): Promise<void>;
  open(item: UnsyncedViewItem): void;
  batch(
    peerId: string,
    folderPath: string,
    action: UnsyncedBatchAction,
    items: UnsyncedViewItem[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<string>;
  applyStrategy(
    strategy: UnsyncedStrategy,
    items: UnsyncedViewItem[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<string>;
}

interface FolderNode {
  kind: "folder";
  name: string;
  path: string;
  peerId: string;
  files: UnsyncedViewItem[];
  folders: Map<string, FolderNode>;
  count: number;
}

 type TreeNode = FolderNode | UnsyncedViewItem;

/**
 * A tab for everything still different: all peers, a real folder tree, a
 * per-file "Resolve"/"Compare" pair, and folder-level bulk actions. The
 * health panel stays a summary; this is where the work is done.
 */
export class UnsyncedView extends ItemView {
  private expanded = new Set<string>();
  private search = "";
  private searchTimer: number | null = null;
  private strategy: UnsyncedStrategy = "local";
  private running = false;
  private status = "";
  private statusEl: HTMLElement | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly load: () => UnsyncedPeerGroup[],
    private readonly actions: UnsyncedViewActions,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return SYNC_UNSYNCED_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("unsyncedView.title");
  }

  getIcon(): string {
    return "list-checks";
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  refresh(): void {
    this.render();
  }

  private render(): void {
    const container = this.containerEl.children[1] as HTMLElement | undefined;
    if (!container) return;
    container.empty();
    container.addClass("lan-unsynced-view");

    const groups = this.load();
    const total = groups.reduce((sum, group) => sum + group.items.length, 0);
    const head = container.createDiv({ cls: "lan-unsynced-view-head" });
    head.createEl("h4", { text: t("unsyncedView.title") });
    const refresh = head.createEl("button", { text: t("unsyncedView.refresh") });
    refresh.onclick = () => this.render();
    const expand = head.createEl("button", {
      text: this.expanded.size > 0 ? t("unsyncedView.collapseAll") : t("unsyncedView.expandAll"),
    });
    expand.onclick = () => {
      this.expanded = this.expanded.size > 0 ? new Set() : this._allFolderPaths(groups);
      this.render();
    };

    const search = container.createEl("input", {
      type: "text",
      placeholder: t("unsyncedView.search"),
      cls: "lan-unsynced-view-search",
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
          const next = this.containerEl.querySelector<HTMLInputElement>(".lan-unsynced-view-search");
          next?.focus();
          const end = next?.value.length ?? 0;
          next?.setSelectionRange(end, end);
        }
      }, 180);
    });

    const summary = container.createDiv({ cls: "lan-unsynced-view-summary" });
    summary.setText(t("unsyncedView.summary", { count: total, peers: groups.length }));
    this.statusEl = null;
    if (this.status) {
      this.statusEl = summary.createDiv({
        text: this.status,
        cls: "lan-sync-muted lan-unsynced-view-status",
      });
    }

    if (groups.length === 0) {
      container.createEl("p", { text: t("unsyncedView.empty"), cls: "lan-sync-muted" });
      return;
    }

    const allItems = groups.flatMap((group) => group.items);
    const strategyRow = container.createDiv({
      cls: "lan-unsynced-view-head lan-unsynced-view-strategy",
    });
    strategyRow.createSpan({
      text: t("unsyncedView.strategyLabel", { count: total }),
      cls: "lan-sync-muted",
    });
    const strategy = strategyRow.createEl("select", { cls: "dropdown" });
    for (const value of ["local", "peer", "newer", "larger"] as UnsyncedStrategy[]) {
      const option = strategy.createEl("option", {
        text: t(`unsyncedView.strategy.${value}`),
        value,
      });
      option.title = t(`unsyncedView.strategyHint.${value}`);
    }
    strategy.value = this.strategy;
    strategy.disabled = this.running;
    strategy.onchange = () => {
      this.strategy = strategy.value as UnsyncedStrategy;
      apply.title = t(`unsyncedView.strategyHint.${this.strategy}`);
    };
    const apply = strategyRow.createEl("button", {
      text: t("unsyncedView.strategyApply"),
      cls: "mod-cta",
    });
    apply.title = t(`unsyncedView.strategyHint.${this.strategy}`);
    apply.disabled = this.running;
    apply.onclick = () => void this._runStrategy(allItems, apply);

    const query = this.search.trim().toLowerCase();
    for (const group of groups) {
      const section = container.createDiv({ cls: "lan-unsynced-view-peer" });
      section.createEl("h5", {
        text: t("unsyncedView.peer", { name: group.name, count: group.items.length }),
      });
      const roots = this._buildTree(group.items);
      const filtered = this._filterNodes(roots, query);
      if (filtered.length === 0) {
        section.createEl("p", { text: t("unsyncedView.noMatches"), cls: "lan-sync-muted" });
        continue;
      }
      const tree = section.createDiv({ cls: "lan-unsynced-view-tree" });
      this._renderNodes(tree, filtered, 0, query.length > 0);
    }
  }

  private _allFolderPaths(groups: UnsyncedPeerGroup[]): Set<string> {
    const paths = new Set<string>();
    for (const group of groups) {
      for (const item of group.items) {
        const parts = item.path.split("/");
        parts.pop();
        let path = "";
        for (const part of parts) {
          path = path ? `${path}/${part}` : part;
          paths.add(`${group.id}\n${path}`);
        }
      }
    }
    return paths;
  }

  private _buildTree(items: UnsyncedViewItem[]): TreeNode[] {
    const root = new Map<string, FolderNode>();
    for (const item of items) {
      const parts = item.path.split("/");
      let map = root;
      let path = "";
      for (let i = 0; i < parts.length - 1; i++) {
        path = path ? `${path}/${parts[i]}` : parts[i];
        let folder = map.get(parts[i]);
        if (!folder) {
          folder = {
            kind: "folder",
            name: parts[i],
            path,
            peerId: item.peerId,
            files: [],
            folders: new Map(),
            count: 0,
          };
          map.set(parts[i], folder);
        }
        folder.count += 1;
        map = folder.folders;
      }
      const parent = path ? this._findFolder(root, path) : null;
      if (parent) parent.files.push(item);
      else {
        // A root-level file.
        let direct = root.get(item.path);
        if (!direct) {
          direct = {
            kind: "folder",
            name: "",
            path: "",
            peerId: item.peerId,
            files: [],
            folders: new Map(),
            count: 0,
          };
          root.set("__root_files__", direct);
        }
        direct.files.push(item);
      }
    }
    const nodes: TreeNode[] = [];
    const rootFiles = root.get("__root_files__");
    if (rootFiles) nodes.push(...rootFiles.files);
    for (const [name, node] of root) {
      if (name !== "__root_files__") nodes.push(node);
    }
    return nodes;
  }

  private _findFolder(root: Map<string, FolderNode>, path: string): FolderNode | null {
    let map = root;
    let node: FolderNode | null = null;
    for (const part of path.split("/")) {
      node = map.get(part) ?? null;
      if (!node) return null;
      map = node.folders;
    }
    return node;
  }

  private _filterNodes(nodes: TreeNode[], query: string): TreeNode[] {
    if (!query) return nodes;
    const out: TreeNode[] = [];
    for (const node of nodes) {
      if ("kind" in node) {
        const children = this._filterNodes([...node.files, ...node.folders.values()], query);
        if (children.length > 0 || node.path.toLowerCase().includes(query)) {
          out.push({ ...node, files: children.filter((c): c is UnsyncedViewItem => !("kind" in c)), folders: new Map(children.filter((c): c is FolderNode => "kind" in c).map((c) => [c.name, c])) });
        }
      } else if (node.path.toLowerCase().includes(query)) {
        out.push(node);
      }
    }
    return out;
  }

  private _renderNodes(parent: HTMLElement, nodes: TreeNode[], depth: number, forceOpen: boolean): void {
    for (const node of nodes) {
      if ("kind" in node) this._renderFolder(parent, node, depth, forceOpen);
      else this._renderFile(parent, node, depth);
    }
  }

  private _renderFile(parent: HTMLElement, item: UnsyncedViewItem, depth: number): void {
    const row = parent.createDiv({ cls: "lan-unsynced-view-row is-file" });
    row.style.setProperty("--unsynced-depth", String(depth));
    const icon = row.createSpan({ cls: "lan-unsynced-view-icon" });
    setIcon(icon, "file");
    row.createSpan({ text: item.path.split("/").pop() ?? item.path, cls: "lan-unsynced-view-name" });
    if (item.tooLargeHere || item.tooLargeThere) {
      row.createSpan({ text: t("unsyncedView.tooLarge"), cls: "lan-unsynced-view-badge is-warn" });
    }
    row.setAttribute("title", item.path);

    const actions = row.createDiv({ cls: "lan-unsynced-view-actions" });
    const process = actions.createEl("button", { text: t("unsyncedView.process") });
    process.onclick = () => void this.actions.process(item);
    const compare = actions.createEl("button", { text: t("unsyncedView.compare") });
    compare.onclick = () => void this.actions.compare(item);
    const open = actions.createEl("button", { text: t("unsyncedView.open") });
    open.onclick = () => this.actions.open(item);
  }

  private _renderFolder(parent: HTMLElement, node: FolderNode, depth: number, forceOpen: boolean): void {
    const key = `${node.peerId}\n${node.path}`;
    const open = forceOpen || this.expanded.has(key);
    const row = parent.createDiv({ cls: "lan-unsynced-view-row is-folder" });
    row.style.setProperty("--unsynced-depth", String(depth));
    const chevron = row.createSpan({ cls: "lan-unsynced-view-chevron" });
    setIcon(chevron, open ? "chevron-down" : "chevron-right");
    const icon = row.createSpan({ cls: "lan-unsynced-view-icon" });
    setIcon(icon, open ? "folder-open" : "folder");
    row.createSpan({ text: node.name, cls: "lan-unsynced-view-name" });
    row.createSpan({ text: t("unsyncedView.count", { count: node.count }), cls: "lan-unsynced-view-count" });
    row.setAttribute("title", node.path);
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-expanded", String(open));

    const actions = row.createDiv({ cls: "lan-unsynced-view-actions" });
    for (const [action, label] of [
      ["retry", t("unsyncedView.retryFolder")],
      ["push", t("unsyncedView.pushFolder")],
      ["pull", t("unsyncedView.pullFolder")],
      ["both", t("unsyncedView.bothFolder")],
    ] as Array<[UnsyncedBatchAction, string]>) {
      const button = actions.createEl("button", { text: label });
      button.title =
        action === "push"
          ? t("unsyncedView.pushFolderHint")
          : action === "pull"
            ? t("unsyncedView.pullFolderHint")
            : action === "both"
              ? t("unsyncedView.bothFolderHint")
              : t("unsyncedView.retryFolderHint");
      button.onclick = (event) => {
        event.stopPropagation();
        void this._runBatch(node, action, button);
      };
    }

    const toggle = () => {
      if (forceOpen) return;
      if (this.expanded.has(key)) this.expanded.delete(key);
      else this.expanded.add(key);
      this.render();
    };
    row.addEventListener("click", toggle);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggle();
      }
    });

    if (open) {
      const children = parent.createDiv({ cls: "lan-unsynced-view-children" });
      this._renderNodes(children, [...node.folders.values(), ...node.files], depth + 1, forceOpen);
    }
  }

  private async _runBatch(node: FolderNode, action: UnsyncedBatchAction, button: HTMLButtonElement): Promise<void> {
    if (this.running) return;
    this.running = true;
    button.disabled = true;
    this.status = t("unsyncedView.working");
    this.render();
    try {
      const peerId = this._peerOf(node);
      const all = this._itemsUnder(node);
      const message = await this.actions.batch(peerId, node.path, action, all, (done, total) => {
        if (this.statusEl) {
          this.statusEl.setText(t("unsyncedView.progress", { done, total }));
        } else {
          this.status = t("unsyncedView.progress", { done, total });
        }
      });
      this.status = message;
      new Notice(message);
    } catch (err) {
      const message = t("unsyncedView.batchFailed", {
        error: err instanceof Error ? err.message : String(err),
      });
      this.status = message;
      new Notice(message);
    } finally {
      this.running = false;
      this.render();
    }
  }

  private async _runStrategy(items: UnsyncedViewItem[], button: HTMLButtonElement): Promise<void> {
    if (this.running) return;
    this.running = true;
    button.disabled = true;
    this.status = t("unsyncedView.working");
    this.render();
    try {
      const message = await this.actions.applyStrategy(this.strategy, items, (done, total) => {
        if (this.statusEl) {
          this.statusEl.setText(t("unsyncedView.progress", { done, total }));
        } else {
          this.status = t("unsyncedView.progress", { done, total });
        }
      });
      this.status = message;
      new Notice(message);
    } catch (err) {
      const message = t("unsyncedView.batchFailed", {
        error: err instanceof Error ? err.message : String(err),
      });
      this.status = message;
      new Notice(message);
    } finally {
      this.running = false;
      this.render();
    }
  }

  private _itemsUnder(node: FolderNode): UnsyncedViewItem[] {
    const out = [...node.files];
    for (const child of node.folders.values()) out.push(...this._itemsUnder(child));
    return out;
  }

  private _peerOf(node: FolderNode): string {
    return node.peerId;
  }
}

addStrings("en", {
  "unsyncedView.title": "Files to resolve",
  "unsyncedView.refresh": "Refresh",
  "unsyncedView.expandAll": "Expand all",
  "unsyncedView.collapseAll": "Collapse all",
  "unsyncedView.search": "Filter paths…",
  "unsyncedView.summary": "{count} file(s) to resolve from {peers} peer(s)",
  "unsyncedView.peer": "{name}: {count} file(s)",
  "unsyncedView.empty": "Nothing is waiting: every file matches.",
  "unsyncedView.noMatches": "No paths match.",
  "unsyncedView.count": "{count} file(s)",
  "unsyncedView.process": "Resolve",
  "unsyncedView.compare": "Compare",
  "unsyncedView.open": "Open",
  "unsyncedView.retryFolder": "Retry folder",
  "unsyncedView.pushFolder": "Use this device's copy",
  "unsyncedView.pullFolder": "Use the peer's copy",
  "unsyncedView.bothFolder": "Keep both",
  "unsyncedView.retryFolderHint": "Send this device's files that the peer lacks, and ask again for files this device lacks.",
  "unsyncedView.pushFolderHint": "Keep this device's files and send them to the peer, replacing the peer's versions.",
  "unsyncedView.pullFolderHint": "Keep the peer's files and replace this device's versions. Text notes are merged, not replaced.",
  "unsyncedView.bothFolderHint": "Keep both versions, adding each device's name before the file extension.",
  "unsyncedView.tooLarge": "over limit",
  "unsyncedView.working": "Working…",
  "unsyncedView.progress": "Working… {done} / {total}",
  "unsyncedView.batchDone": "Done in {folder}: {sent} sent, {requested} requested, {kept} kept both, {skipped} skipped, {failed} failed.",
  "unsyncedView.batchFailed": "Batch failed: {error}",
  "unsyncedView.nothingToDo": "There is nothing to do here.",
  "unsyncedView.wholeVault": "the whole vault",
  "unsyncedView.pullTitle": "Take the peer's copies",
  "unsyncedView.pullConfirm": "Replace up to {count} local file(s) under {folder} with {peer}'s copies. This cannot be undone, and text notes are skipped because they merge instead of being overwritten.",
  "unsyncedView.pullAction": "Replace",
  "unsyncedView.bothTitle": "Keep both copies",
  "unsyncedView.bothConfirm": "Keep both versions of up to {count} file(s) under {folder}: each copy gets its device name before the extension, on {peer} and on this device.",
  "unsyncedView.bothAction": "Keep both",
  "unsyncedView.cancelled": "Cancelled.",
  "unsyncedView.strategyLabel": "Apply to all {count} differing file(s):",
  "unsyncedView.strategy.local": "This device's copy replaces the peer's",
  "unsyncedView.strategy.peer": "The peer's copy replaces this device's",
  "unsyncedView.strategy.newer": "The newer copy replaces the older one",
  "unsyncedView.strategy.larger": "The larger copy replaces the smaller one",
  "unsyncedView.strategyHint.local": "Use this device's version for every differing file; files this device lacks are left alone.",
  "unsyncedView.strategyHint.peer": "Use the peer's version for every differing file. Text notes are merged, so they are skipped here.",
  "unsyncedView.strategyHint.newer": "Keep the later modified version and replace the earlier one; equal times are skipped.",
  "unsyncedView.strategyHint.larger": "Keep the larger version and replace the smaller one; equal sizes are skipped.",
  "unsyncedView.strategyApply": "Apply to all",
  "unsyncedView.strategyTitle": "Apply one rule to every differing file",
  "unsyncedView.strategyConfirm": "Apply “{strategy}” to all {count} differing file(s). Files on the losing side are replaced; this cannot be undone.",
  "unsyncedView.strategyTextNote": "Text notes keep their merge path: the peer's note is not force-overwritten, so such notes may be skipped.",
  "unsyncedView.strategyDone": "Done: {local} file(s) kept from this device, {peer} kept from the peer, {skipped} skipped, {unknown} without file-list data, {failed} failed.",
});

addStrings("zh", {
  "unsyncedView.title": "待处理同步项",
  "unsyncedView.refresh": "刷新",
  "unsyncedView.expandAll": "全部展开",
  "unsyncedView.collapseAll": "全部收起",
  "unsyncedView.search": "筛选路径…",
  "unsyncedView.summary": "{peers} 台设备共 {count} 个文件待处理",
  "unsyncedView.peer": "{name}：{count} 个文件",
  "unsyncedView.empty": "没有待处理项，所有文件都一致。",
  "unsyncedView.noMatches": "没有匹配的路径。",
  "unsyncedView.count": "{count} 个文件",
  "unsyncedView.process": "处理",
  "unsyncedView.compare": "对比",
  "unsyncedView.open": "打开",
  "unsyncedView.retryFolder": "重试本文件夹",
  "unsyncedView.pushFolder": "以本机为准",
  "unsyncedView.pullFolder": "以对方为准",
  "unsyncedView.bothFolder": "两个都保留",
  "unsyncedView.retryFolderHint": "把本机有、对方缺的文件发过去，同时再向对方要一次本机缺的文件。",
  "unsyncedView.pushFolderHint": "保留本机文件并发给对方，用本机版本替换对方的版本。",
  "unsyncedView.pullFolderHint": "保留对方文件并替换本机版本；文本笔记会按合并处理，不会被整文件替换。",
  "unsyncedView.bothFolderHint": "两份内容都保留，并在文件名后缀点前加上对应设备名。",
  "unsyncedView.tooLarge": "超出上限",
  "unsyncedView.working": "处理中…",
  "unsyncedView.progress": "处理中… {done} / {total}",
  "unsyncedView.batchDone": "完成（{folder}）：已发送 {sent}，已请求 {requested}，保留两份 {kept}，跳过 {skipped}，失败 {failed}。",
  "unsyncedView.batchFailed": "批量处理失败：{error}",
  "unsyncedView.nothingToDo": "这里没有可处理的项。",
  "unsyncedView.wholeVault": "整个库",
  "unsyncedView.pullTitle": "使用对端版本",
  "unsyncedView.pullConfirm": "将用 {peer} 的版本覆盖 {folder} 下最多 {count} 个本机文件，此操作无法撤销；文本笔记会跳过，因为文本按合并处理而不是整文件覆盖。",
  "unsyncedView.pullAction": "覆盖",
  "unsyncedView.bothTitle": "两个都保留",
  "unsyncedView.bothConfirm": "将保留 {folder} 下最多 {count} 个文件的两份内容：{peer} 和本机各一份，文件名后缀点前会加上对应设备名。",
  "unsyncedView.bothAction": "两个都保留",
  "unsyncedView.cancelled": "已取消。",
  "unsyncedView.strategyLabel": "对全部 {count} 个不一致文件应用：",
  "unsyncedView.strategy.local": "本机版本覆盖对端",
  "unsyncedView.strategy.peer": "对端版本覆盖本机",
  "unsyncedView.strategy.newer": "新版本覆盖旧版本",
  "unsyncedView.strategy.larger": "大文件覆盖小文件",
  "unsyncedView.strategyHint.local": "所有不一致文件都用本机版本替换对端版本；本机没有的文件不处理。",
  "unsyncedView.strategyHint.peer": "所有不一致文件都用对端版本替换本机版本；文本笔记按合并处理，会跳过。",
  "unsyncedView.strategyHint.newer": "比较修改时间，保留较新的版本、替换较旧的一侧；时间相同则跳过。",
  "unsyncedView.strategyHint.larger": "比较文件大小，保留较大的版本、替换较小的一侧；大小相同则跳过。",
  "unsyncedView.strategyApply": "应用到全部",
  "unsyncedView.strategyTitle": "对全部不一致文件应用统一策略",
  "unsyncedView.strategyConfirm": "将对全部 {count} 个不一致文件应用「{strategy}」。被覆盖一侧的文件会被替换，此操作无法撤销。",
  "unsyncedView.strategyTextNote": "文本笔记仍走合并流程，不会强制用对端整文件覆盖；这类文件可能被跳过。",
  "unsyncedView.strategyDone": "完成：本机覆盖 {local}，对端覆盖 {peer}，跳过 {skipped}，缺少文件列表无法判断 {unknown}，失败 {failed}。",
});
