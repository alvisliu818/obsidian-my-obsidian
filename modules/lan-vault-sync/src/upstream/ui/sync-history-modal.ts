import { App, Modal, Notice, TFile } from "obsidian";
import type { SyncHistoryItem } from "../types";
import type { SyncHistoryService } from "../history/sync-history-service";
import { buildTextDiff, inlineDiff, type TextDiffLine } from "./text-diff";
import { openDiffInVSCode } from "./vscode-diff";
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
    if (this.item.isText && (this.item.beforePath || this.item.afterPath || this.item.op !== "added")) {
      const vscode = actions.createEl("button", { text: t("history.vscodeDiff") });
      vscode.addEventListener("click", () => {
        void (async () => {
          const before = this.item.beforePath ? this.history.absolutePath(this.item.beforePath) : null;
          // A deletion's "after" is the current copy when a delete/edit
          // conflict kept it; otherwise the helper uses an empty file.
          const after = this.history.absolutePath(this.item.afterPath ?? this.item.path);
          const result = await openDiffInVSCode(before, after);
          if (result.ok) return;
          const message =
            result.reason === "unsupported"
              ? t("history.vscodeUnsupported")
              : result.reason === "missing"
                ? t("history.vscodeMissing")
                : t("history.vscodeLaunchFailed");
          new Notice(message);
        })();
      });
    }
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
    const diff = buildTextDiff(oldText, newText);

    if (diff.tooLarge) {
      container.createEl("p", { text: t("history.diffTooLarge"), cls: "sync-log-modal-error" });
      return;
    }
    if (diff.hunks.length === 0) {
      container.createEl("p", { text: t("history.diffNoChanges"), cls: "lan-sync-muted" });
      return;
    }

    const diffEl = container.createDiv({ cls: "sync-history-diff" });
    const fileHead = diffEl.createDiv({ cls: "sync-diff-file-head" });
    fileHead.createSpan({ text: `--- a/${this.item.path}`, cls: "sync-diff-file-old" });
    fileHead.createSpan({ text: `+++ b/${this.item.path}`, cls: "sync-diff-file-new" });
    fileHead.createSpan({
      text: t("history.diffStats", { added: diff.added, removed: diff.removed }),
      cls: "sync-diff-stats",
    });

    for (const hunk of diff.hunks) {
      const hunkEl = diffEl.createDiv({ cls: "sync-diff-hunk" });
      hunkEl.createDiv({ text: hunk.header, cls: "sync-diff-hunk-head" });
      for (let i = 0; i < hunk.lines.length; i++) {
        const line = hunk.lines[i];
        // A removed line followed by an added one is the pair git would
        // word-diff: highlight only the characters that changed.
        const next = hunk.lines[i + 1];
        if (line.type === "remove" && next?.type === "add") {
          const inline = inlineDiff(line.content, next.content);
          this._renderDiffLine(hunkEl, line, inline);
          this._renderDiffLine(hunkEl, next, inline);
          i++;
        } else {
          this._renderDiffLine(hunkEl, line);
        }
      }
    }
  }

  private _renderDiffLine(
    parent: HTMLElement,
    line: TextDiffLine,
    inline?: ReturnType<typeof inlineDiff>,
  ): void {
    const row = parent.createDiv({ cls: `sync-diff-line sync-diff-${line.type}` });
    row.createSpan({
      text: line.oldLine !== undefined ? String(line.oldLine) : "",
      cls: "sync-diff-no sync-diff-no-old",
    });
    row.createSpan({
      text: line.newLine !== undefined ? String(line.newLine) : "",
      cls: "sync-diff-no sync-diff-no-new",
    });
    const sign = line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
    row.createSpan({ text: sign, cls: "sync-diff-sign" });
    const text = row.createSpan({ cls: "sync-diff-text" });
    if (!inline) {
      text.setText(line.content);
      return;
    }
    text.appendText(inline.prefix);
    const changed =
      line.type === "remove"
        ? inline.oldChanged
        : line.type === "add"
          ? inline.newChanged
          : "";
    if (changed) {
      text.createSpan({
        text: changed,
        cls: line.type === "remove" ? "sync-diff-inline-remove" : "sync-diff-inline-add",
      });
    }
    text.appendText(inline.suffix);
  }

  private _opLabel(): string {
    if (this.item.op === "added") return t("history.added");
    if (this.item.op === "deleted") return t("history.deleted");
    return t("history.modified");
  }
}
