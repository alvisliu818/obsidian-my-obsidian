import { App, Modal, Notice, TFile } from "obsidian";
import type { SyncHistoryItem } from "../types";
import type { SyncHistoryService } from "../history/sync-history-service";
import { computeLineDiff } from "./sync-log-modal";
import { t } from "../i18n";

type Tab = "before" | "after" | "diff";

export class SyncHistoryModal extends Modal {
  private tab: Tab = "diff";

  constructor(
    app: App,
    private item: SyncHistoryItem,
    private history: SyncHistoryService,
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("sync-history-modal");
    this.titleEl.setText(t("history.modalTitle", { path: this.item.path }));
    await this.render();
  }

  private async render(): Promise<void> {
    this.contentEl.empty();
    const banner = this.contentEl.createDiv({ cls: "sync-history-modal-meta" });
    banner.createSpan({
      text: this._opLabel(),
      cls: `sync-history-op sync-history-op-${this.item.op}`,
    });
    if (this.item.deviceName) {
      banner.createSpan({ text: ` · ${t("history.device", { name: this.item.deviceName })}` });
    }
    banner.createSpan({ text: ` · ${new Date(this.item.timestamp).toLocaleString()}` });

    const tabs = this.contentEl.createDiv({ cls: "sync-log-modal-tabs" });
    for (const [key, label] of [
      ["diff", t("log.diff")],
      ["before", t("history.before")],
      ["after", t("history.after")],
    ] as Array<[Tab, string]>) {
      const button = tabs.createEl("button", {
        text: label,
        cls: `sync-log-modal-tab ${this.tab === key ? "is-active" : ""}`,
      });
      button.addEventListener("click", () => {
        this.tab = key;
        void this.render();
      });
    }

    const body = this.contentEl.createDiv({ cls: "sync-log-modal-body" });
    if (this.tab === "diff") await this._renderDiff(body);
    else await this._renderSide(body, this.tab);

    const actions = this.contentEl.createDiv({ cls: "sync-log-modal-actions" });
    if (this.item.beforePath) {
      const restore = actions.createEl("button", { text: t("history.restore"), cls: "mod-cta" });
      restore.addEventListener("click", () => {
        void (async () => {
          const ok = await this.history.restore(this.item);
          new Notice(
            ok
              ? t("history.restored", { path: this.item.path })
              : t("history.restoreFailed", { path: this.item.path }),
          );
          if (ok) this.close();
        })();
      });
    }
    const open = actions.createEl("button", { text: t("history.open") });
    open.addEventListener("click", () => {
      const file = this.app.vault.getAbstractFileByPath(this.item.path);
      if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
      else new Notice(t("history.fileMissing", { path: this.item.path }));
    });
    const copy = actions.createEl("button", { text: t("history.copyPath") });
    copy.addEventListener("click", () => {
      void navigator.clipboard.writeText(this.item.path);
      new Notice(t("history.pathCopied"));
    });
    const close = actions.createEl("button", { text: t("common.close") });
    close.addEventListener("click", () => this.close());
  }

  private async _renderSide(container: HTMLElement, side: "before" | "after"): Promise<void> {
    const bytes = await this.history.readSide(this.item, side);
    if (!bytes) {
      container.createEl("p", {
        text: side === "before" ? t("history.noBefore") : t("history.noAfter"),
        cls: "sync-log-modal-error",
      });
      return;
    }
    if (!this.item.isText) {
      container.createEl("p", {
        text: t("history.binarySummary", {
          before: this.item.sizeBefore ?? "?",
          after: this.item.sizeAfter ?? "?",
        }),
        cls: "lan-sync-muted",
      });
      return;
    }
    const pre = container.createEl("pre", { cls: "sync-log-modal-content" });
    pre.createEl("code", { text: new TextDecoder().decode(bytes) });
  }

  private async _renderDiff(container: HTMLElement): Promise<void> {
    if (!this.item.isText) {
      container.createEl("p", {
        text: t("history.binarySummary", {
          before: this.item.sizeBefore ?? "?",
          after: this.item.sizeAfter ?? "?",
        }),
        cls: "lan-sync-muted",
      });
      return;
    }
    const before = await this.history.readSide(this.item, "before");
    const after = await this.history.readSide(this.item, "after");
    if (!before && !after) {
      container.createEl("p", { text: t("log.unreadable"), cls: "sync-log-modal-error" });
      return;
    }
    const oldText = before ? new TextDecoder().decode(before) : "";
    const newText = after ? new TextDecoder().decode(after) : "";
    const diff = computeLineDiff(oldText, newText);
    const diffEl = container.createDiv({ cls: "sync-log-diff" });
    for (const line of diff) {
      const row = diffEl.createDiv({ cls: `sync-log-diff-line sync-log-diff-${line.type}` });
      const prefix = line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
      row.setText(`${prefix} ${line.content}`);
    }
  }

  private _opLabel(): string {
    if (this.item.op === "added") return t("history.added");
    if (this.item.op === "deleted") return t("history.deleted");
    return t("history.modified");
  }
}
