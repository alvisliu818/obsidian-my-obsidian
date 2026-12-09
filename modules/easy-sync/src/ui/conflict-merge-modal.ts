/**
 * ConflictMergeModal — choose one side per changed text hunk.
 *
 * This is the write surface for the conflict detail's read-only diff. The
 * modal builds merged text locally, then hands it to
 * `EasySyncPlugin.mergeConflictWithText`, which revalidates both reviewed
 * versions before writing/uploading anything. Closing without saving changes
 * nothing.
 */

import type EasySyncPlugin from "../main";
import {
  addEasySyncFooterButton,
  createEasySyncModalFooter,
  EasySyncModal,
} from "./easy-sync-modal";
import {
  buildConflictMergeModel,
  mergeConflictModel,
  type ConflictMergeChoice,
  type ConflictMergeHunk,
  type ConflictMergeModel,
} from "./conflict-merge-model";

const MAX_CONTEXT_LINES = 6;

export class ConflictMergeModal extends EasySyncModal<void> {
  private model: ConflictMergeModel | null = null;
  private choices: ConflictMergeChoice[] = [];
  private bodyEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private saveButton: HTMLButtonElement | null = null;
  private saving = false;

  constructor(
    private readonly plugin: EasySyncPlugin,
    private readonly path: string,
    private readonly localText: string,
    private readonly remoteText: string,
    private readonly onApplied: () => void,
  ) {
    super(plugin.app);
  }

  override onOpen(): void {
    const t = (key: string, params?: Record<string, string | number>) =>
      this.plugin.i18n.t(key, params);
    this.contentEl.addClass("easy-sync-merge-modal");
    this.titleEl.setText(t("conflictMerge.title"));

    this.bodyEl = this.contentEl.createDiv("easy-sync-merge-body");
    this.bodyEl.createDiv("easy-sync-merge-intro").setText(
      t("conflictMerge.intro"),
    );
    this.statusEl = this.bodyEl.createDiv("easy-sync-merge-status");

    this.model = buildConflictMergeModel(this.localText, this.remoteText);
    if (this.model.truncated) {
      this.statusEl.setText(t("conflictMerge.truncated"));
      this.renderCloseOnly(t);
      return;
    }
    if (this.model.changeCount === 0) {
      this.statusEl.setText(t("conflictMerge.noChanges"));
      this.renderCloseOnly(t);
      return;
    }

    this.choices = this.model.hunks.map(() => "local");
    this.statusEl.setText(
      t("conflictMerge.status", { count: this.model.changeCount }),
    );
    this.renderHunks(this.bodyEl, this.model);

    const footer = createEasySyncModalFooter(this.contentEl, { fixed: true });
    addEasySyncFooterButton(footer, {
      label: t("conflictMerge.cancel"),
      onClick: () => this.close(),
    });
    this.saveButton = addEasySyncFooterButton(footer, {
      label: t("conflictMerge.save"),
      variant: "cta",
      onClick: () => void this.save(t),
    }).buttonEl;
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private renderCloseOnly(
    t: (key: string, params?: Record<string, string | number>) => string,
  ): void {
    const footer = createEasySyncModalFooter(this.contentEl, { fixed: true });
    addEasySyncFooterButton(footer, {
      label: t("conflictMerge.close"),
      variant: "cta",
      onClick: () => this.close(),
    });
  }

  private renderHunks(body: HTMLElement, model: ConflictMergeModel): void {
    const t = (key: string, params?: Record<string, string | number>) =>
      this.plugin.i18n.t(key, params);
    let changeNumber = 0;
    for (let i = 0; i < model.hunks.length; i++) {
      const hunk = model.hunks[i];
      if (hunk.type === "same") {
        this.renderContext(body, hunk.left, t);
        continue;
      }
      changeNumber++;
      this.renderChangeHunk(body, hunk, i, changeNumber, t);
    }
  }

  private renderContext(
    body: HTMLElement,
    lines: string[],
    t: (key: string, params?: Record<string, string | number>) => string,
  ): void {
    if (lines.length === 0) return;
    const context = body.createDiv("easy-sync-merge-context");
    const shown = lines.length > MAX_CONTEXT_LINES
      ? [
          ...lines.slice(0, 3),
          t("conflictMerge.contextEllipsis"),
          ...lines.slice(-3),
        ]
      : lines;
    for (const line of shown) {
      context.createDiv("easy-sync-merge-context-line").setText(line || "\u00a0");
    }
  }

  private renderChangeHunk(
    body: HTMLElement,
    hunk: ConflictMergeHunk,
    index: number,
    changeNumber: number,
    t: (key: string, params?: Record<string, string | number>) => string,
  ): void {
    const card = body.createDiv("easy-sync-merge-hunk");
    card.dataset.hunk = String(index);
    const bar = card.createDiv("easy-sync-merge-hunk-bar");
    bar.createSpan("easy-sync-merge-hunk-label").setText(
      t("conflictMerge.hunk", { number: changeNumber }),
    );
    bar.createSpan("easy-sync-merge-hunk-spacer");
    this.createPickButton(bar, index, "local", t("conflictMerge.local"));
    this.createPickButton(bar, index, "remote", t("conflictMerge.remote"));

    const grid = card.createDiv("easy-sync-merge-grid");
    const localSide = grid.createDiv(
      "easy-sync-merge-side easy-sync-merge-side-local is-selected",
    );
    localSide.createDiv("easy-sync-merge-side-label").setText(
      t("conflictMerge.local"),
    );
    localSide.createEl("pre").setText(hunk.left.join("\n") || "\u00a0");

    const remoteSide = grid.createDiv(
      "easy-sync-merge-side easy-sync-merge-side-remote",
    );
    remoteSide.createDiv("easy-sync-merge-side-label").setText(
      t("conflictMerge.remote"),
    );
    remoteSide.createEl("pre").setText(hunk.right.join("\n") || "\u00a0");

    card.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      const pick = target?.closest<HTMLButtonElement>("[data-pick]");
      if (!pick) return;
      const hunkIndex = Number(pick.dataset.hunk);
      if (!Number.isFinite(hunkIndex)) return;
      this.choices[hunkIndex] = pick.dataset.pick === "remote"
        ? "remote"
        : "local";
      this.updateHunkCard(card, hunkIndex);
    });
  }

  private createPickButton(
    parent: HTMLElement,
    index: number,
    pick: ConflictMergeChoice,
    label: string,
  ): void {
    parent.createEl("button", {
      text: label,
      cls: `easy-sync-merge-pick${pick === "local" ? " is-selected" : ""}`,
      attr: { "data-pick": pick, "data-hunk": String(index), type: "button" },
    });
  }

  private updateHunkCard(card: HTMLElement, index: number): void {
    const choice = this.choices[index] ?? "local";
    for (const button of Array.from(
      card.querySelectorAll<HTMLButtonElement>("[data-pick]"),
    )) {
      button.toggleClass("is-selected", button.dataset.pick === choice);
    }
    card.querySelector<HTMLElement>(".easy-sync-merge-side-local")?.toggleClass(
      "is-selected",
      choice === "local",
    );
    card.querySelector<HTMLElement>(".easy-sync-merge-side-remote")?.toggleClass(
      "is-selected",
      choice === "remote",
    );
  }

  private async save(
    t: (key: string, params?: Record<string, string | number>) => string,
  ): Promise<void> {
    if (this.saving || !this.model) return;
    this.saving = true;
    if (this.saveButton) this.saveButton.disabled = true;
    if (this.statusEl) this.statusEl.setText(t("conflictMerge.saving"));
    try {
      const merged = mergeConflictModel(this.model, this.choices);
      // All-local / all-remote selections keep the exact side bytes instead
      // of re-encoding text through a merge upload.
      const applied = merged === this.remoteText
        ? await this.plugin.resolveConflictKeepRemote(this.path)
        : merged === this.localText
          ? await this.plugin.resolveConflictKeepLocal(this.path)
          : await this.plugin.mergeConflictWithText(this.path, merged);
      if (!applied) {
        if (this.statusEl) this.statusEl.setText(t("conflictMerge.failed"));
        return;
      }
      this.onApplied();
      this.close();
    } catch {
      if (this.statusEl) this.statusEl.setText(t("conflictMerge.failed"));
    } finally {
      this.saving = false;
      if (this.saveButton) this.saveButton.disabled = false;
    }
  }
}
