import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import { SYNC_HISTORY_VIEW_TYPE } from "../constants";
import type { SyncHistoryItem, SyncHistoryOp, SyncHistorySession } from "../types";
import type { SyncHistoryService } from "../history/sync-history-service";
import { SyncHistoryModal } from "./sync-history-modal";
import { confirmDialog } from "./confirm-modal";
import { formatDate, formatTime, t } from "../i18n";

export class SyncHistoryView extends ItemView {
  private filter: SyncHistoryOp | "all" | "conflict" = "all";
  private search = "";
  private renderTimer: number | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private history: SyncHistoryService,
  ) {
    super(leaf);
    this.history.onChange(() => {
      if (this.renderTimer) return;
      this.renderTimer = window.setTimeout(() => {
        this.renderTimer = null;
        this.render();
      }, 250);
    });
  }

  getViewType(): string {
    return SYNC_HISTORY_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("history.title");
  }

  getIcon(): string {
    return "history";
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  private render(): void {
    const container = this.containerEl.children[1] as HTMLElement;
    if (!container) return;
    container.empty();
    container.addClass("sync-history-container");

    this._renderToolbar(container);

    const sessions = this._filteredSessions();
    if (sessions.length === 0) {
      container.createEl("p", { text: t("history.empty"), cls: "lan-sync-muted" });
      return;
    }

    for (const session of sessions) {
      const group = container.createDiv({ cls: "sync-history-session" });
      const head = group.createDiv({ cls: "sync-history-session-head" });
      head.createEl("h5", {
        text: t("history.session", {
          time: `${formatDate(session.startedAt)} ${formatTime(session.startedAt)}`,
          count: session.items.length,
        }),
      });
      if (session.deviceName) {
        head.createSpan({
          text: t("history.device", { name: session.deviceName }),
          cls: "sync-history-device",
        });
      }
      for (const item of session.items) this._renderItem(group, item);
    }
  }

  private _renderToolbar(container: HTMLElement): void {
    const bar = container.createDiv({ cls: "sync-log-filter-bar sync-history-toolbar" });
    const select = bar.createEl("select", { cls: "sync-log-filter-select" });
    for (const [value, label] of [
      ["all", t("history.filterAll")],
      ["added", t("history.filterAdded")],
      ["modified", t("history.filterModified")],
      ["deleted", t("history.filterDeleted")],
      ["conflict", t("history.filterConflict")],
    ] as Array<[SyncHistoryOp | "all" | "conflict", string]>) {
      const opt = select.createEl("option", { text: label });
      opt.value = value;
      if (value === this.filter) opt.selected = true;
    }
    select.addEventListener("change", () => {
      this.filter = select.value as SyncHistoryOp | "all" | "conflict";
      this.render();
    });

    const search = bar.createEl("input", {
      type: "text",
      placeholder: t("history.search"),
      cls: "sync-log-search-input",
    });
    search.value = this.search;
    search.addEventListener("input", () => {
      this.search = search.value;
      this.render();
    });

    const clear = bar.createEl("button", { text: t("history.clear"), cls: "sync-history-clear" });
    clear.addEventListener("click", () => {
      void (async () => {
        const ok = await confirmDialog(this.app, t("history.clear"), [t("history.clear") + "?"], t("common.clear"));
        if (!ok) return;
        await this.history.clear();
        new Notice(t("history.cleared"));
      })();
    });
  }

  private _filteredSessions(): SyncHistorySession[] {
    const query = this.search.trim().toLowerCase();
    const sessions: SyncHistorySession[] = [];
    for (const session of this.history.getSessions()) {
      const items = session.items.filter((item) => {
        if (this.filter === "conflict") {
          if (!item.conflict) return false;
        } else if (this.filter !== "all" && item.op !== this.filter) {
          return false;
        }
        if (query && !item.path.toLowerCase().includes(query)) return false;
        return true;
      });
      if (items.length > 0) sessions.push({ ...session, items });
    }
    return sessions;
  }

  private _renderItem(parent: HTMLElement, item: SyncHistoryItem): void {
    const row = parent.createDiv({ cls: `sync-history-item sync-history-op-${item.op}` });
    const icon = row.createSpan({ cls: "sync-history-icon" });
    setIcon(icon, item.op === "added" ? "file-plus" : item.op === "deleted" ? "trash" : "file-edit");

    const info = row.createDiv({ cls: "sync-history-info" });
    const pathEl = info.createDiv({ text: item.path, cls: "sync-history-path" });
    if (item.beforePath) pathEl.setAttribute("title", t("history.archive", { path: item.beforePath }));
    const meta = info.createDiv({ cls: "sync-history-meta" });
    meta.createSpan({
      text: this._opLabel(item.op),
      cls: `sync-history-op-label sync-history-label-${item.op}`,
    });
    meta.createSpan({ text: ` · ${formatTime(item.timestamp)}` });
    if (item.conflict) {
      meta.createSpan({
        text: t("history.conflict"),
        cls: "sync-history-conflict-badge",
      });
    }
    if (item.sizeBefore !== undefined || item.sizeAfter !== undefined) {
      meta.createSpan({
        text: ` · ${item.sizeBefore ?? 0} → ${item.sizeAfter ?? 0} B`,
      });
    }

    const actions = row.createDiv({ cls: "sync-history-actions" });
    // Only a real conflict (or an older entry that already has archived
    // versions) can be compared.
    if (item.conflict || item.beforePath || item.afterPath) {
      const compare = actions.createEl("button", {
        cls: "sync-log-action-btn",
        title: t("history.diff"),
      });
      setIcon(compare, "git-compare");
      compare.addEventListener("click", (event) => {
        event.stopPropagation();
        new SyncHistoryModal(this.app, item, this.history).open();
      });
    }

    const copy = actions.createEl("button", {
      cls: "sync-log-action-btn",
      title: t("history.copyPath"),
    });
    setIcon(copy, "copy");
    copy.addEventListener("click", (event) => {
      event.stopPropagation();
      void navigator.clipboard.writeText(item.path);
      new Notice(t("history.pathCopied"));
    });
  }

  private _opLabel(op: SyncHistoryOp): string {
    if (op === "added") return t("history.added");
    if (op === "deleted") return t("history.deleted");
    return t("history.modified");
  }
}
