import { App, Modal } from "obsidian";
import { addStrings, formatDateTime, t } from "../i18n";

export interface UnsyncedActionResult {
  ok: boolean;
  /** Already localized text shown under the buttons. */
  message: string;
}

export interface UnsyncedFileModalOptions {
  path: string;
  peerName: string;
  localExists: boolean;
  localSize?: number;
  localMtime?: number;
  isText: boolean;
  /** The file is over this device's receive limit, so it is not asked for. */
  tooLargeHere?: boolean;
  /** The file is over the peer's receive limit, so it is not sent. */
  tooLargeThere?: boolean;
  canCompare: boolean;
  canOpenHistory: boolean;
  onRetry: () => Promise<UnsyncedActionResult>;
  onPush: () => Promise<UnsyncedActionResult>;
  onPull: () => Promise<UnsyncedActionResult>;
  onKeepBoth: () => Promise<UnsyncedActionResult>;
  onCompare: () => Promise<UnsyncedActionResult>;
  onOpen: () => void;
  onOpenHistory: () => void;
  onOpenSettings: () => void;
}

/**
 * One unsynced file's workflow: say what is on this device, then let the
 * user retry, keep the local copy, take the peer's copy, or inspect the last
 * synced version in VS Code before choosing.
 */
export class UnsyncedFileModal extends Modal {
  private busy = false;
  private resultEl: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly opts: UnsyncedFileModalOptions,
  ) {
    super(app);
    this.modalEl.addClass("lan-unsynced-modal");
  }

  onOpen(): void {
    this.titleEl.setText(t("unsynced.title"));
    const content = this.contentEl;
    content.empty();

    const pathRow = content.createDiv({ cls: "lan-unsynced-path" });
    pathRow.createEl("code", { text: this.opts.path });

    const state = content.createDiv({ cls: "lan-unsynced-state" });
    state.createEl("div", {
      text: t("unsynced.peer", { peer: this.opts.peerName }),
      cls: "lan-sync-muted",
    });
    if (this.opts.localExists) {
      const size = this.opts.localSize ?? 0;
      state.createEl("div", {
        text: t("unsynced.localExists", {
          size: formatSize(size),
          time: this.opts.localMtime ? formatDateTime(this.opts.localMtime) : "?",
        }),
      });
    } else {
      state.createEl("div", {
        text: t("unsynced.localMissing", { peer: this.opts.peerName }),
        cls: "lan-sync-state-error",
      });
    }
    const tooLargeHere = this.opts.tooLargeHere === true;
    const tooLargeThere = this.opts.tooLargeThere === true;
    if (tooLargeHere || tooLargeThere) {
      state.createEl("p", {
        text: tooLargeHere
          ? t("unsynced.tooLargeHere")
          : t("unsynced.tooLargeThere", { peer: this.opts.peerName }),
        cls: "lan-sync-state-error",
      });
    } else {
      state.createEl("p", {
        text: this.opts.isText ? t("unsynced.textHint") : t("unsynced.binaryHint"),
        cls: "lan-sync-muted",
      });
    }

    const actions = content.createDiv({ cls: "lan-unsynced-actions" });

    if (tooLargeHere || tooLargeThere) {
      const settings = actions.createEl("button", {
        text: t("unsynced.openSettings"),
        cls: "mod-cta",
      });
      settings.onclick = () => this.opts.onOpenSettings();
    } else {
      const retry = actions.createEl("button", {
        text: t("unsynced.retry"),
        cls: "mod-cta",
      });
      retry.onclick = () => void this._run(retry, this.opts.onRetry);

      if (this.opts.localExists) {
        const push = actions.createEl("button", { text: t("unsynced.push") });
        push.onclick = () => void this._run(push, this.opts.onPush);
      }

      if (!this.opts.localExists || !this.opts.isText) {
        const pull = actions.createEl("button", { text: t("unsynced.pull") });
        pull.onclick = () => void this._run(pull, this.opts.onPull);
      }

      if (this.opts.localExists) {
        const both = actions.createEl("button", { text: t("unsynced.keepBoth") });
        both.title = t("unsynced.keepBothHint");
        both.onclick = () => void this._run(both, this.opts.onKeepBoth);
      }

      if (this.opts.canCompare) {
        const compare = actions.createEl("button", { text: t("unsynced.compare") });
        compare.onclick = () => void this._run(compare, this.opts.onCompare);
      }
    }

    if (this.opts.localExists) {
      const open = actions.createEl("button", { text: t("unsynced.open") });
      open.onclick = () => this.opts.onOpen();
    }

    if (this.opts.canOpenHistory) {
      const history = actions.createEl("button", { text: t("unsynced.history") });
      history.onclick = () => this.opts.onOpenHistory();
    }

    const close = actions.createEl("button", { text: t("common.close") });
    close.onclick = () => this.close();

    this.resultEl = content.createDiv({ cls: "lan-unsynced-result" });
  }

  private async _run(
    button: HTMLButtonElement,
    action: () => Promise<UnsyncedActionResult>,
  ): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    button.disabled = true;
    const all = this.modalEl.querySelectorAll("button");
    all.forEach((b) => (b.disabled = true));
    if (this.resultEl) {
      this.resultEl.empty();
      this.resultEl.removeClass("is-error", "is-ok");
      this.resultEl.setText(t("unsynced.working"));
    }
    try {
      const result = await action();
      if (this.resultEl) {
        this.resultEl.setText(result.message);
        this.resultEl.addClass(result.ok ? "is-ok" : "is-error");
      }
    } catch (err) {
      if (this.resultEl) {
        this.resultEl.setText(
          t("unsynced.failed", {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        this.resultEl.addClass("is-error");
      }
    } finally {
      this.busy = false;
      all.forEach((b) => (b.disabled = false));
    }
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

addStrings("en", {
  "unsynced.title": "Resolve unsynced file",
  "unsynced.peer": "Peer: {peer}",
  "unsynced.localExists": "On this device: {size}, modified {time}",
  "unsynced.localMissing": "Not on this device; the copy exists only on {peer}.",
  "unsynced.textHint": "This is a text note. Notes are merged, not replaced: push your copy first, or compare with the last synced version and edit by hand.",
  "unsynced.binaryHint": "Choose which copy to keep, or compare with the last synced version before deciding.",
  "unsynced.tooLargeHere": "This file is larger than this device's receive limit, so it was not asked for. Raise the receive limit in sync settings to sync it.",
  "unsynced.tooLargeThere": "This file is larger than {peer}'s receive limit, so it was not sent. Raise that device's receive limit to sync it.",
  "unsynced.openSettings": "Open sync settings",
  "unsynced.retry": "Retry sync",
  "unsynced.push": "Keep local and push",
  "unsynced.pull": "Use peer version",
  "unsynced.keepBoth": "Keep both",
  "unsynced.keepBothHint": "Save both versions with their device names added before the extension.",
  "unsynced.keptBoth": "Kept both: {localPath} (this device) and {peerPath} ({peer}).",
  "unsynced.compare": "Compare with last synced version (VS Code)",
  "unsynced.open": "Open local file",
  "unsynced.history": "Open sync history",
  "unsynced.working": "Working…",
  "unsynced.sent": "Local copy sent to {peer}.",
  "unsynced.requested": "Asked {peer} for its copy.",
  "unsynced.notConnected": "{peer} is not connected.",
  "unsynced.missingLocal": "This file is no longer on this device.",
  "unsynced.textExisting": "A note cannot be replaced wholesale. Use the difference view, edit, and save; or push this device's copy.",
  "unsynced.notInScope": "This path is outside the current LAN sync scope.",
  "unsynced.failedGeneric": "Could not finish this action; see the sync log for details.",
  "unsynced.failed": "Could not finish: {error}",
  "unsynced.noHistory": "No earlier synced version is available to compare.",
  "unsynced.diffOpened": "Opened the comparison in VS Code.",
  "unsynced.diffUnavailable": "Could not open the comparison.",
  "unsynced.noCoordinator": "LAN sync is not running.",
  "unsynced.diffFailed": "Could not open the comparison in VS Code.",
});

addStrings("zh", {
  "unsynced.title": "处理未一致文件",
  "unsynced.peer": "对端设备：{peer}",
  "unsynced.localExists": "本机：{size}，修改于 {time}",
  "unsynced.localMissing": "本机没有这个文件，只存在于 {peer}。",
  "unsynced.textHint": "这是文本笔记。笔记按文本合并，不能整文件覆盖：可以先推送本机版本，或与上次同步版本对比后手动修改。",
  "unsynced.binaryHint": "选择保留哪一份，或先与上次同步版本对比再决定。",
  "unsynced.tooLargeHere": "这个文件超过本设备的接收大小上限，所以没有请求它。到同步设置里调高接收上限即可同步。",
  "unsynced.tooLargeThere": "这个文件超过 {peer} 的接收大小上限，所以没有发送。调高那台设备的接收上限即可同步。",
  "unsynced.openSettings": "打开同步设置",
  "unsynced.retry": "重新同步",
  "unsynced.push": "保留本机并推送",
  "unsynced.pull": "使用对端版本",
  "unsynced.keepBoth": "两个都保留",
  "unsynced.keepBothHint": "两份内容都保留，并在文件名后缀点前加上对应设备名。",
  "unsynced.keptBoth": "已保留两份：{localPath}（本机）和 {peerPath}（{peer}）。",
  "unsynced.compare": "与上次同步版本对比（VS Code）",
  "unsynced.open": "打开本机文件",
  "unsynced.history": "打开同步历史",
  "unsynced.working": "处理中…",
  "unsynced.sent": "已把本机版本发送给 {peer}。",
  "unsynced.requested": "已向 {peer} 请求该文件。",
  "unsynced.notConnected": "{peer} 当前未连接。",
  "unsynced.missingLocal": "本机上已经没有这个文件。",
  "unsynced.textExisting": "笔记不能整文件覆盖。请用差异对比查看后手动修改并保存，或推送本机版本。",
  "unsynced.notInScope": "这个路径不在当前的局域网同步范围内。",
  "unsynced.failedGeneric": "处理失败，请查看同步日志了解原因。",
  "unsynced.failed": "处理失败：{error}",
  "unsynced.noHistory": "没有可对比的上次同步版本。",
  "unsynced.diffOpened": "已在 VS Code 中打开对比。",
  "unsynced.diffUnavailable": "无法打开对比。",
  "unsynced.noCoordinator": "局域网同步没有运行。",
  "unsynced.diffFailed": "无法在 VS Code 中打开对比。",
});
