/**
 * "云端独有文件" modal.
 *
 * The list is a snapshot of fresh cloud truth; selecting rows only records
 * paths. The actual download is an ordinary EasySync round with those paths
 * forced to `Download`, so the sidebar keeps ownership of plan review,
 * progress, retries and baseline commits. Closing this modal therefore never
 * leaves a half-applied local write behind.
 */

import { setIcon } from "obsidian";
import type EasySyncPlugin from "../main";
import { describeError } from "../obsidian-compat";
import {
  formatFileSize,
} from "./file-comparison-modal";
import { EasySyncModal } from "./easy-sync-modal";
import { NOTICE_PRIORITY } from "./notice-center";
import type {
  RemoteOnlyFileAvailability,
  RemoteOnlyFileCandidate,
} from "../sync/remote-only-downloads";

export class RemoteOnlyFilesModal extends EasySyncModal<void> {
  private candidates: RemoteOnlyFileCandidate[] = [];
  private selected = new Set<string>();
  private loading = false;
  private loadError: string | null = null;
  private closed = false;
  private requestGeneration = 0;

  private statusEl: HTMLElement | null = null;
  private listEl: HTMLElement | null = null;
  private summaryEl: HTMLElement | null = null;
  private selectAllEl: HTMLInputElement | null = null;
  private syncButtonEl: HTMLButtonElement | null = null;
  private refreshButtonEl: HTMLButtonElement | null = null;

  constructor(private readonly plugin: EasySyncPlugin) {
    super(plugin.app);
  }

  private get t() {
    return this.plugin.i18n.t.bind(this.plugin.i18n);
  }

  onOpen(): void {
    this.modalEl.addClass("easy-sync-modal-wide");
    this.contentEl.addClass("easy-sync-remote-only-modal");
    this.renderShell();
    void this.load();
  }

  onClose(): void {
    this.closed = true;
    this.requestGeneration++;
    this.contentEl.empty();
  }

  private renderShell(): void {
    this.contentEl.createEl("h2", {
      text: this.t("syncView.remoteOnly.title"),
    });
    this.contentEl.createEl("p", {
      text: this.t("syncView.remoteOnly.description"),
      cls: "easy-sync-remote-only-intro",
    });
    this.statusEl = this.contentEl.createDiv("easy-sync-remote-only-status");

    const body = this.contentEl.createDiv("easy-sync-remote-only-body");
    this.listEl = body.createDiv("easy-sync-remote-only-list");

    const footer = this.contentEl.createDiv("easy-sync-remote-only-footer");
    const selectAllLabel = footer.createEl("label", {
      cls: "easy-sync-remote-only-select-all",
    });
    this.selectAllEl = selectAllLabel.createEl("input", {
      type: "checkbox",
      attr: { "aria-label": this.t("syncView.remoteOnly.selectAll") },
    });
    this.selectAllEl.addEventListener("change", () => {
      this.toggleAll(this.selectAllEl?.checked === true);
    });
    selectAllLabel.createSpan({
      text: this.t("syncView.remoteOnly.selectAll"),
    });
    this.summaryEl = footer.createDiv("easy-sync-remote-only-summary");

    const actions = footer.createDiv("easy-sync-remote-only-actions");
    this.refreshButtonEl = actions.createEl("button", {
      text: this.t("syncView.remoteOnly.refresh"),
      attr: { type: "button" },
    });
    this.refreshButtonEl.addEventListener("click", () => {
      void this.load();
    });
    const closeButton = actions.createEl("button", {
      text: this.t("syncView.remoteOnly.close"),
      attr: { type: "button" },
    });
    closeButton.addEventListener("click", () => this.close());
    this.syncButtonEl = actions.createEl("button", {
      text: this.t("syncView.remoteOnly.sync"),
      cls: "mod-cta",
      attr: { type: "button" },
    });
    this.syncButtonEl.addEventListener("click", () => {
      void this.submit();
    });
    this.updateFooter();
  }

  private async load(): Promise<void> {
    if (this.loading) return;
    const generation = ++this.requestGeneration;
    this.loading = true;
    this.loadError = null;
    this.candidates = [];
    this.selected.clear();
    this.renderStatus(this.t("syncView.remoteOnly.loading"));
    this.renderList();
    this.updateFooter();
    try {
      const candidates = await this.plugin.listRemoteOnlyFiles({
        onProgress: (fetched) => {
          if (this.closed || generation !== this.requestGeneration) return;
          this.renderStatus(
            this.t("syncView.remoteOnly.loadingCount", {
              count: String(fetched),
            }),
          );
        },
      });
      if (this.closed || generation !== this.requestGeneration) return;
      this.candidates = candidates;
      this.loading = false;
      const eligible = candidates.filter((candidate) =>
        candidate.selectable
      ).length;
      this.renderStatus(
        candidates.length === 0
          ? ""
          : this.t("syncView.remoteOnly.count", {
            count: String(candidates.length),
            eligible: String(eligible),
          }),
      );
      this.renderList();
      this.updateFooter();
    } catch (error) {
      if (this.closed || generation !== this.requestGeneration) return;
      this.loading = false;
      this.loadError = describeError(error);
      this.renderStatus("");
      this.renderList();
      this.updateFooter();
    }
  }

  private renderStatus(text: string): void {
    this.statusEl?.setText(text);
    this.statusEl?.toggleClass("is-visible", text.length > 0);
  }

  private renderList(): void {
    const list = this.listEl;
    if (!list) return;
    list.empty();
    if (this.loading) {
      list.createDiv({
        cls: "easy-sync-remote-only-empty",
        text: this.t("syncView.remoteOnly.loading"),
      });
      return;
    }
    if (this.loadError) {
      const failure = list.createDiv("easy-sync-remote-only-empty");
      failure.createDiv({
        text: this.t("syncView.remoteOnly.failed", {
          message: this.loadError,
        }),
      });
      const retry = failure.createEl("button", {
        text: this.t("syncView.remoteOnly.refresh"),
        attr: { type: "button" },
      });
      retry.addEventListener("click", () => {
        void this.load();
      });
      return;
    }
    if (this.candidates.length === 0) {
      list.createDiv({
        cls: "easy-sync-remote-only-empty",
        text: this.t("syncView.remoteOnly.empty"),
      });
      return;
    }
    for (const candidate of this.candidates) {
      this.renderRow(list, candidate);
    }
  }

  private renderRow(
    list: HTMLElement,
    candidate: RemoteOnlyFileCandidate,
  ): void {
    const canSelect = candidate.selectable;
    const row = list.createDiv("easy-sync-remote-only-row");
    row.toggleClass("is-disabled", !canSelect);
    const checkbox = row.createEl("input", {
      type: "checkbox",
      cls: "easy-sync-remote-only-check",
      attr: {
        "aria-label": candidate.path,
      },
    });
    checkbox.disabled = !canSelect;
    checkbox.checked = this.selected.has(candidate.path);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) this.selected.add(candidate.path);
      else this.selected.delete(candidate.path);
      this.updateFooter();
    });

    const main = row.createDiv("easy-sync-remote-only-main");
    const slash = candidate.path.lastIndexOf("/");
    const folder = slash >= 0 ? candidate.path.slice(0, slash + 1) : "";
    const name = slash >= 0 ? candidate.path.slice(slash + 1) : candidate.path;
    if (folder.length > 0) {
      main.createDiv({
        cls: "easy-sync-remote-only-folder",
        text: folder,
      });
    }
    main.createDiv({
      cls: "easy-sync-remote-only-name",
      text: name,
    });
    const meta = main.createDiv("easy-sync-remote-only-meta");
    meta.createSpan({ text: formatFileSize(candidate.size) });
    const chip = meta.createSpan({
      cls: `easy-sync-remote-only-chip${canSelect ? "" : " is-unavailable"}`,
    });
    chip.setText(this.availabilityLabel(candidate));
    if (canSelect && candidate.availability === "too-large") {
      chip.addClass("is-warning");
    } else if (canSelect && candidate.hadBaseline) {
      chip.addClass("is-restore");
    }
    const icon = row.createSpan("easy-sync-remote-only-icon");
    setIcon(icon, canSelect ? "download" : "slash");
  }

  private availabilityLabel(candidate: RemoteOnlyFileCandidate): string {
    const keys: Record<RemoteOnlyFileAvailability, string> = {
      "eligible": candidate.hadBaseline
        ? "syncView.remoteOnly.restore"
        : "syncView.remoteOnly.new",
      "out-of-scope": "syncView.remoteOnly.outOfScope",
      "too-large": "syncView.remoteOnly.tooLargeManual",
      "missing-version": "syncView.remoteOnly.missingVersion",
    };
    return this.t(keys[candidate.availability]);
  }

  private toggleAll(checked: boolean): void {
    this.selected.clear();
    if (checked) {
      for (const candidate of this.candidates) {
        if (candidate.selectable) {
          this.selected.add(candidate.path);
        }
      }
    }
    this.listEl?.querySelectorAll<HTMLInputElement>(
      "input.easy-sync-remote-only-check",
    ).forEach((checkbox) => {
      const path = checkbox.getAttribute("aria-label") ?? "";
      checkbox.checked = this.selected.has(path);
    });
    this.updateFooter();
  }

  private updateFooter(): void {
    const eligible = this.candidates.filter((candidate) =>
      candidate.selectable
    );
    const selectedCandidates = this.candidates.filter((candidate) =>
      this.selected.has(candidate.path)
    );
    const totalBytes = selectedCandidates.reduce(
      (sum, candidate) => sum + candidate.size,
      0,
    );
    this.summaryEl?.setText(
      this.t("syncView.remoteOnly.selected", {
        count: String(selectedCandidates.length),
        size: formatFileSize(totalBytes),
      }),
    );
    if (this.syncButtonEl) {
      this.syncButtonEl.disabled = this.loading
        || this.loadError !== null
        || selectedCandidates.length === 0;
      this.syncButtonEl.setText(
        this.loading
          ? this.t("syncView.remoteOnly.loading")
          : this.t("syncView.remoteOnly.sync"),
      );
    }
    if (this.refreshButtonEl) {
      this.refreshButtonEl.disabled = this.loading;
    }
    if (this.selectAllEl) {
      this.selectAllEl.disabled = this.loading || eligible.length === 0;
      this.selectAllEl.checked = eligible.length > 0
        && selectedCandidates.length === eligible.length;
      this.selectAllEl.indeterminate = selectedCandidates.length > 0
        && selectedCandidates.length < eligible.length;
    }
  }

  private async submit(): Promise<void> {
    const selectedCount = this.selected.size;
    if (selectedCount === 0) return;
    if (this.plugin.syncExecutor?.isRunning
      || this.plugin.syncExecutor?.hasSideActionsInFlight) {
      this.renderStatus(this.t("syncView.remoteOnly.busy"));
      return;
    }
    const paths = [...this.selected];
    this.close();
    this.plugin.noticeCenter.show({
      key: "remote-only-download-submitted",
      message: this.t("syncView.remoteOnly.submitted"),
      priority: NOTICE_PRIORITY.info,
      durationMs: 6_000,
    });
    try {
      await this.plugin.startRemoteOnlySync(paths);
    } catch (error) {
      this.plugin.diag?.warn(
        "execute",
        "remote-only download round failed to start",
        describeError(error),
      );
      this.plugin.noticeCenter.show({
        key: "remote-only-download-start-failed",
        message: this.t("syncView.remoteOnly.failed", {
          message: describeError(error),
        }),
        priority: NOTICE_PRIORITY.failure,
        durationMs: 8_000,
      });
    }
  }
}
