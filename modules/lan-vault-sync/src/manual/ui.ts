/**
 * LAN sync UI.
 *
 * The panel is intentionally separate from the OneDrive sidebar: a LAN task
 * has its own preview/execute path and never enters EasySync's canonical plan.
 */

import { ItemView, Modal, Notice, Setting, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import type { LanSyncController } from "./controller";
import { findLeafOfType } from "../view-leaves";
import { messageOf, newLanId, normalizeBaseUrl } from "./util";
import { isInternalRel, normalizeRoot, validateRules } from "./paths";
import type {
  LanConflictPolicy,
  LanPlanChoice,
  LanPlanItem,
  LanRunRecord,
  LanRunTrigger,
  LanSyncReport,
  LanSyncSettings,
  LanTask,
} from "./types";
import { LAN_SYNC_DEFAULT_MAX_FILE_BYTES } from "./types";
import { formatText, lanText, type LanText } from "./text";
import {
  clearDetailLog,
  detailAsText,
  detailEntries,
  subscribeDetailLog,
  type LanDetailLevel,
} from "./detail-log";
import {
  lanSkipCategory,
  lanSkipCategoryLabel,
  lanSkipCategorySummary,
  normalizeSkipDetails,
} from "./skip-reason";

function text(language: string): LanText {
  return lanText(language);
}

abstract class LanModal extends Modal {
  constructor(app: App) {
    super(app);
    this.containerEl.addClass("easy-sync-modal-container");
  }
}

export const MANUAL_SYNC_VIEW_TYPE = "easy-sync-lan-manual-view";

class LanSyncPanel {
  private readonly controller: LanSyncController;
  private readonly t: LanText;
  private readonly contentEl: HTMLElement;
  private readonly closePanel: () => void;
  private settings: LanSyncSettings;
  private closed = false;
  private rendering = false;

  constructor(
    controller: LanSyncController,
    contentEl: HTMLElement,
    closePanel: () => void,
  ) {
    this.controller = controller;
    this.t = text(controller.host.language);
    this.contentEl = contentEl;
    this.closePanel = closePanel;
    this.settings = controller.getSettings();
  }

  mount(): void {
    this.contentEl.addClass("easy-sync-lan-content");
    void this.render();
  }

  dispose(): void {
    this.closed = true;
  }

  private async render(): Promise<void> {
    if (this.closed || this.rendering) return;
    this.rendering = true;
    try {
      await this.controller.load();
      this.settings = this.controller.getSettings();
      if (this.closed) return;
      this.contentEl.empty();
      this.contentEl.createEl("p", { text: this.t.intro, cls: "easy-sync-lan-intro" });
      if (this.controller.host.isDesktop) this.renderServer();
      else this.contentEl.createEl("p", { text: this.t.mobileServerHint, cls: "easy-sync-lan-hint" });
      this.renderShares();
      this.renderTasks();
      this.renderFooter();
    } catch (error) {
      if (!this.closed) {
        this.contentEl.createEl("p", {
          text: formatText(this.t.failed, { message: messageOf(error) }),
          cls: "easy-sync-lan-error",
        });
      }
    } finally {
      this.rendering = false;
    }
  }

  private renderServer(): void {
    const section = this.section(this.t.server);
    const running = this.controller.isServerRunning();
    const statusRow = section.createDiv("easy-sync-lan-server-status");
    statusRow.createSpan({
      text: running ? this.t.serverRunning : this.t.serverStopped,
      cls: `easy-sync-lan-chip ${running ? "is-ok" : "is-off"}`,
    });
    statusRow.createSpan({
      text: `${this.t.port} ${this.controller.getServerPort()}`,
      cls: "easy-sync-lan-muted",
    });

    new Setting(section)
      .setName(this.t.serverEnable)
      .setDesc(this.t.serverHint)
      .addToggle((toggle) =>
        toggle.setValue(this.settings.serverEnabled).onChange((value) => {
          void this.toggleServer(value);
        }),
      );

    new Setting(section)
      .setName(this.t.port)
      .setDesc(this.t.serverRestartHint)
      .addText((input) => {
        input.inputEl.type = "number";
        let pending = this.settings.serverPort;
        input.setValue(String(pending)).onChange((value) => {
          const port = Number(value);
          if (Number.isInteger(port) && port >= 1 && port <= 65535) pending = port;
        });
        input.inputEl.addEventListener("blur", () => {
          if (pending === this.settings.serverPort) return;
          const next = this.copySettings();
          next.serverPort = pending;
          void this.saveSettings(next);
        });
      });

    const tokenRow = section.createDiv("easy-sync-lan-token-row");
    tokenRow.createSpan({ text: this.t.token, cls: "easy-sync-lan-label" });
    tokenRow.createEl("code", { text: this.settings.serverToken || "—" });
    const copy = tokenRow.createEl("button", { text: this.t.copy, attr: { type: "button" } });
    copy.addEventListener("click", () => void this.copyToken());
    const regen = tokenRow.createEl("button", { text: this.t.regenerate, attr: { type: "button" } });
    regen.addEventListener("click", () => void this.regenerateToken());
    tokenRow.createEl("p", { text: this.t.tokenHint, cls: "easy-sync-lan-hint" });

    const addresses = this.controller.getServerAddresses();
    const addr = section.createDiv("easy-sync-lan-addresses");
    addr.createDiv({ text: this.t.addresses, cls: "easy-sync-lan-label" });
    if (addresses.length === 0) {
      addr.createDiv({ text: this.t.noAddresses, cls: "easy-sync-lan-muted" });
    } else {
      for (const address of addresses) {
        const line = addr.createDiv("easy-sync-lan-address");
        const url = `http://${address}:${this.controller.getServerPort()}`;
        line.createEl("code", { text: url });
        const copyAddress = line.createEl("button", {
          text: this.t.copyAddress,
          attr: { type: "button" },
        });
        copyAddress.addEventListener("click", () => void this.copyText(url, this.t.addressCopied));
      }
    }
    if (addresses.length > 0) {
      const connection = this.controller.buildConnectionString(addresses[0]!);
      const row = section.createDiv("easy-sync-lan-connection");
      row.createSpan({ text: this.t.connectionString, cls: "easy-sync-lan-label" });
      row.createEl("code", { text: connection });
      const copy = row.createEl("button", {
        text: this.t.copyConnectionString,
        attr: { type: "button" },
      });
      copy.addEventListener("click", () =>
        void this.copyText(connection, this.t.connectionStringCopied),
      );
      row.createEl("p", { text: this.t.connectionStringHint, cls: "easy-sync-lan-hint" });
    }
    section.createEl("p", { text: this.t.lanOnly, cls: "easy-sync-lan-hint" });
  }

  private renderShares(): void {
    const section = this.section(this.t.shares);
    const header = section.createDiv("easy-sync-lan-section-head");
    header.createSpan({ text: this.t.shares, cls: "easy-sync-lan-label" });
    const add = header.createEl("button", { text: this.t.addShare, attr: { type: "button" } });
    add.addEventListener("click", () => {
      new LanShareModal(this.controller, null, () => void this.render()).open();
    });
    if (this.settings.shares.length === 0) {
      section.createEl("p", { text: this.t.noShares, cls: "easy-sync-lan-muted" });
      return;
    }
    for (const share of this.settings.shares) {
      const row = section.createDiv("easy-sync-lan-row");
      const info = row.createDiv("easy-sync-lan-row-main");
      info.createDiv({ text: share.name || share.root || this.t.rootVault, cls: "easy-sync-lan-row-title" });
      info.createDiv({ text: share.root || this.t.rootVault, cls: "easy-sync-lan-row-sub" });
      const actions = row.createDiv("easy-sync-lan-row-actions");
      const edit = actions.createEl("button", { attr: { type: "button", "aria-label": this.t.edit } });
      setIcon(edit, "pencil");
      edit.addEventListener("click", () => {
        new LanShareModal(this.controller, share, () => void this.render()).open();
      });
      const remove = actions.createEl("button", { attr: { type: "button", "aria-label": this.t.delete } });
      setIcon(remove, "trash-2");
      remove.addEventListener("click", () => void this.deleteShare(share));
    }
  }

  private renderTasks(): void {
    const section = this.section(this.t.tasks);
    const header = section.createDiv("easy-sync-lan-section-head");
    header.createSpan({ text: this.t.tasks, cls: "easy-sync-lan-label" });
    const headerActions = header.createDiv("easy-sync-lan-section-actions");
    const add = headerActions.createEl("button", { text: this.t.addTask, attr: { type: "button" } });
    add.addEventListener("click", () => {
      new LanTaskModal(this.controller, null, () => void this.render()).open();
    });
    if (this.settings.tasks.length > 0) {
      const all = headerActions.createEl("button", { text: this.t.syncAll, attr: { type: "button" } });
      all.disabled = this.controller.isRunning();
      all.addEventListener("click", () => void this.runAllTasks());
    }
    if (this.settings.tasks.length === 0) {
      section.createEl("p", { text: this.t.noTasks, cls: "easy-sync-lan-muted" });
      return;
    }
    for (const task of this.settings.tasks) {
      const running = this.controller.isTaskRunning(task.id);
      const paused = this.controller.isTaskPaused(task.id);
      const active = this.controller.getActiveRun(task.id);
      const latest = this.controller.getRunHistory(task.id)[0];
      const row = section.createDiv("easy-sync-lan-row");
      if (running) row.addClass("is-running");
      const info = row.createDiv("easy-sync-lan-row-main");
      const title = info.createDiv("easy-sync-lan-row-title-line");
      title.createSpan({ text: task.name || task.id, cls: "easy-sync-lan-row-title" });
      if (running) {
        title.createSpan({ text: this.t.taskRunningStatus, cls: "easy-sync-lan-chip is-ok" });
      } else if (paused) {
        title.createSpan({ text: this.t.taskPaused, cls: "easy-sync-lan-chip is-warn" });
      }
      info.createDiv({
        text: `${task.localRoot || this.t.rootVault}  →  ${task.remoteUrl}  (${this.directionLabel(task.direction)})`,
        cls: "easy-sync-lan-row-sub",
      });
      const autoMinutes = task.autoMinutes ?? 0;
      if (autoMinutes > 0) {
        const last = Math.max(task.lastAutoSyncTs ?? 0, task.lastSyncTs ?? 0);
        const next = last > 0 ? new Date(last + autoMinutes * 60_000) : null;
        info.createDiv({
          text: `${formatText(this.t.autoEvery, { minutes: autoMinutes })}${
            next ? ` · ${formatText(this.t.autoNext, { time: next.toLocaleTimeString() })}` : ""
          }`,
          cls: "easy-sync-lan-row-sub",
        });
      }
      info.createDiv({
        text: `${this.t.conflictPolicy}: ${this.policyLabel(task.conflictPolicy)}`,
        cls: "easy-sync-lan-row-sub",
      });
      info.createDiv({
        text: [
          task.liveSync ? this.t.liveOn : this.t.liveOff,
          task.encryptTransport ? this.t.transportEncrypted : this.t.transportPlain,
        ].join(" · "),
        cls: "easy-sync-lan-row-sub",
      });
      info.createDiv({
        text: `${this.t.lastSync}: ${task.lastSyncTs ? new Date(task.lastSyncTs).toLocaleString() : this.t.never}`,
        cls: "easy-sync-lan-row-sub",
      });
      if (latest) {
        info.createDiv({
          text: `${this.t.lastRun}: ${this.outcomeLabel(latest.outcome)} · ${
            latest.counts.pushed + latest.counts.pulled + latest.counts.conflicts + latest.counts.skipped
          } 项`,
          cls: "easy-sync-lan-row-sub",
        });
        const skipped = normalizeSkipDetails(latest);
        const reasonSummary = lanSkipCategorySummary(skipped.map((item) => item.reason), this.controller.host.language);
        if (reasonSummary) {
          info.createDiv({
            text: `${this.t.skipReasonSummary}: ${reasonSummary}`,
            cls: "easy-sync-lan-row-sub",
          });
        }
      }
      const actions = row.createDiv("easy-sync-lan-row-actions");
      if (running) {
        const pause = actions.createEl("button", { text: this.t.pause, attr: { type: "button" } });
        pause.disabled = active?.pausing === true;
        pause.addEventListener("click", () => {
          this.controller.pauseTask(task.id);
          void this.render();
        });
        const cancel = actions.createEl("button", { text: this.t.cancelRun, attr: { type: "button" } });
        cancel.addEventListener("click", () => {
          this.controller.cancelTask(task.id);
          void this.render();
        });
      } else if (paused) {
        const resume = actions.createEl("button", { text: this.t.resume, cls: "mod-cta", attr: { type: "button" } });
        resume.addEventListener("click", () => {
          new LanRunModal(this.controller, task, "resume").open();
        });
        const cancel = actions.createEl("button", { text: this.t.cancelRun, attr: { type: "button" } });
        cancel.addEventListener("click", () => {
          this.controller.cancelTask(task.id);
          void this.render();
        });
      } else {
        const sync = actions.createEl("button", { text: this.t.syncNow, cls: "mod-cta", attr: { type: "button" } });
        sync.addEventListener("click", () => {
          new LanRunModal(this.controller, task, "manual").open();
        });
        const preview = actions.createEl("button", { text: this.t.preview, attr: { type: "button" } });
        preview.addEventListener("click", () => void this.previewTask(task));
      }
      const history = actions.createEl("button", {
        text: this.t.runHistory,
        attr: { type: "button" },
      });
      history.addEventListener("click", () => new LanRunHistoryModal(this.controller, task).open());
      const log = actions.createEl("button", { attr: { type: "button", "aria-label": this.t.detailLog } });
      setIcon(log, "scroll-text");
      log.addEventListener("click", () => new LanDetailLogModal(this.controller, task).open());
      const edit = actions.createEl("button", { attr: { type: "button", "aria-label": this.t.edit } });
      setIcon(edit, "pencil");
      edit.addEventListener("click", () => {
        new LanTaskModal(this.controller, task, () => void this.render()).open();
      });
      const reset = actions.createEl("button", { attr: { type: "button", "aria-label": this.t.resetBaseline } });
      setIcon(reset, "rotate-ccw");
      reset.addEventListener("click", () => void this.resetBaseline(task));
      const remove = actions.createEl("button", { attr: { type: "button", "aria-label": this.t.delete } });
      setIcon(remove, "trash-2");
      remove.addEventListener("click", () => void this.deleteTask(task));
    }
  }

  private async runAllTasks(): Promise<void> {
    if (this.controller.isRunning()) return;
    const total = this.settings.tasks.length;
    if (!window.confirm(formatText(this.t.syncAllConfirm, { count: total }))) return;
    try {
      const { results, failures } = await this.controller.runAllTasks((task, index, count) => {
        new Notice(`${index}/${count} · ${task.name || task.id}`);
      });
      const files = results.reduce((sum, result) => sum + result.report.pushed.length + result.report.pulled.length, 0);
      if (failures.length > 0) {
        const first = failures[0]!;
        new Notice(
          formatText(this.t.syncAllFailed, {
            done: results.length,
            failed: failures.length,
            name: first.task.name || first.task.id,
            message: first.error,
          }),
        );
      } else {
        new Notice(formatText(this.t.syncAllDone, { count: results.length, files }));
      }
    } catch (error) {
      new Notice(formatText(this.t.syncFailed, { message: messageOf(error) }));
    }
    await this.render();
  }

  private policyLabel(policy: LanTask["conflictPolicy"]): string {
    if (policy === "keepRemote") return this.t.policyKeepRemote;
    if (policy === "keepBoth") return this.t.policyKeepBoth;
    if (policy === "skip") return this.t.policySkip;
    if (policy === "newer") return this.t.policyNewer;
    if (policy === "larger") return this.t.policyLarger;
    return this.t.policyKeepLocal;
  }

  private outcomeLabel(outcome: string): string {
    if (outcome === "paused") return this.t.outcomePaused;
    if (outcome === "cancelled") return this.t.outcomeCancelled;
    if (outcome === "failed") return this.t.outcomeFailed;
    return this.t.outcomeSuccess;
  }

  private renderFooter(): void {
    const footer = this.contentEl.createDiv("easy-sync-lan-footer");
    const logs = footer.createEl("button", { text: this.t.detailLog, attr: { type: "button" } });
    logs.addEventListener("click", () => new LanDetailLogModal(this.controller, null).open());
    const refresh = footer.createEl("button", { text: this.t.refresh, attr: { type: "button" } });
    refresh.addEventListener("click", () => void this.render());
    const close = footer.createEl("button", { text: this.t.close, attr: { type: "button" } });
    close.addEventListener("click", () => this.closePanel());
  }

  private section(titleText: string): HTMLElement {
    const section = this.contentEl.createDiv("easy-sync-lan-section");
    section.createEl("h3", { text: titleText, cls: "easy-sync-lan-section-title" });
    return section;
  }

  private copySettings(): LanSyncSettings {
    return JSON.parse(JSON.stringify(this.settings)) as LanSyncSettings;
  }

  private async saveSettings(next: LanSyncSettings): Promise<void> {
    try {
      await this.controller.saveSettings(next);
      this.settings = this.controller.getSettings();
    } catch (error) {
      new Notice(formatText(this.t.failed, { message: messageOf(error) }));
    }
  }

  private async toggleServer(value: boolean): Promise<void> {
    try {
      await this.controller.setServerEnabled(value);
      this.settings = this.controller.getSettings();
      if (value && !this.controller.isServerRunning()) {
        new Notice(formatText(this.t.failed, { message: this.t.serverStopped }));
      } else {
        new Notice(value ? this.t.serverStarted : this.t.serverStoppedNotice);
      }
      await this.render();
    } catch (error) {
      new Notice(formatText(this.t.failed, { message: messageOf(error) }));
      await this.render();
    }
  }

  private async regenerateToken(): Promise<void> {
    if (!window.confirm(this.t.regenerateConfirm)) return;
    try {
      await this.controller.regenerateToken();
      this.settings = this.controller.getSettings();
      await this.render();
    } catch (error) {
      new Notice(formatText(this.t.failed, { message: messageOf(error) }));
    }
  }

  private async copyToken(): Promise<void> {
    const token = this.settings.serverToken;
    if (!token) return;
    await this.copyText(token, this.t.tokenCopied);
  }

  private async copyText(text: string, message: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      new Notice(message);
    } catch {
      const input = document.createElement("textarea");
      input.value = text;
      document.body.appendChild(input);
      input.select();
      document.execCommand("copy");
      input.remove();
      new Notice(message);
    }
  }

  private async previewTask(task: LanTask): Promise<void> {
    try {
      const result = await this.controller.previewTask(task);
      new LanPlanModal(this.controller, result.task, result.report).open();
    } catch (error) {
      new Notice(formatText(this.t.previewFailed, { message: messageOf(error) }));
    }
  }

  private async resetBaseline(task: LanTask): Promise<void> {
    if (!window.confirm(this.t.resetBaselineConfirm)) return;
    await this.controller.resetBaseline(task.id);
    new Notice(this.t.baselineReset);
    await this.render();
  }

  private async deleteTask(task: LanTask): Promise<void> {
    if (!window.confirm(formatText(this.t.deleteTaskConfirm, { name: task.name || task.id }))) return;
    const next = this.copySettings();
    next.tasks = next.tasks.filter((item) => item.id !== task.id);
    await this.saveSettings(next);
    await this.controller.resetBaseline(task.id);
    new Notice(this.t.deleted);
    await this.render();
  }

  private async deleteShare(share: { id: string; name: string }): Promise<void> {
    if (!window.confirm(formatText(this.t.deleteShareConfirm, { name: share.name }))) return;
    const next = this.copySettings();
    next.shares = next.shares.filter((item) => item.id !== share.id);
    await this.saveSettings(next);
    new Notice(this.t.deleted);
    await this.render();
  }

  private directionLabel(direction: LanTask["direction"]): string {
    if (direction === "push") return this.t.push;
    if (direction === "pull") return this.t.pull;
    return this.t.both;
  }
}

export class LanSyncModal extends LanModal {
  private readonly panel: LanSyncPanel;
  private readonly title: string;

  constructor(controller: LanSyncController) {
    super(controller.host.app);
    this.title = text(controller.host.language).title;
    this.panel = new LanSyncPanel(controller, this.contentEl, () => this.close());
  }

  onOpen(): void {
    this.modalEl.addClass("easy-sync-lan-modal");
    this.titleEl.setText(this.title);
    this.panel.mount();
  }

  onClose(): void {
    this.panel.dispose();
  }
}

export class LanSyncView extends ItemView {
  private readonly panel: LanSyncPanel;
  private readonly title: string;

  constructor(leaf: WorkspaceLeaf, controller: LanSyncController) {
    super(leaf);
    this.title = text(controller.host.language).title;
    this.panel = new LanSyncPanel(controller, this.contentEl, () => this.leaf.detach());
  }

  getViewType(): string {
    return MANUAL_SYNC_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.title;
  }

  getIcon(): string {
    return "list-checks";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("easy-sync-lan-view");
    this.panel.mount();
  }

  async onClose(): Promise<void> {
    this.panel.dispose();
  }
}

export function openLanSyncView(controller: LanSyncController): void {
  const workspace = controller.host.app.workspace;
  const existing = findLeafOfType(workspace, MANUAL_SYNC_VIEW_TYPE);
  if (existing) {
    void workspace.revealLeaf(existing);
    return;
  }
  const leaf = workspace.getLeaf("tab");
  void leaf.setViewState({ type: MANUAL_SYNC_VIEW_TYPE, active: true });
}

class LanShareModal extends LanModal {
  private readonly controller: LanSyncController;
  private readonly t: LanText;
  private readonly existing: { id: string; name: string; root: string } | null;
  private readonly onSaved: () => void;
  private nameValue: string;
  private rootValue: string;

  constructor(
    controller: LanSyncController,
    existing: { id: string; name: string; root: string } | null,
    onSaved: () => void,
  ) {
    super(controller.host.app);
    this.controller = controller;
    this.t = text(controller.host.language);
    this.existing = existing;
    this.onSaved = onSaved;
    this.nameValue = existing?.name ?? "";
    this.rootValue = existing?.root ?? "";
  }

  onOpen(): void {
    this.titleEl.setText(this.existing ? this.t.editShare : this.t.addShare);
    this.contentEl.addClass("easy-sync-lan-form");
    new Setting(this.contentEl)
      .setName(this.t.shareName)
      .addText((input) => input.setValue(this.nameValue).onChange((value) => {
        this.nameValue = value;
      }));
    new Setting(this.contentEl)
      .setName(this.t.sharePath)
      .setDesc(this.t.sharePathHint)
      .addText((input) => input.setValue(this.rootValue).onChange((value) => {
        this.rootValue = value;
      }));
    const footer = this.contentEl.createDiv("easy-sync-lan-footer");
    const cancel = footer.createEl("button", { text: this.t.cancel, attr: { type: "button" } });
    cancel.addEventListener("click", () => this.close());
    const save = footer.createEl("button", { text: this.t.save, cls: "mod-cta", attr: { type: "button" } });
    save.addEventListener("click", () => void this.save());
  }

  private async save(): Promise<void> {
    let root = "";
    try {
      root = normalizeRoot(this.rootValue);
    } catch (error) {
      new Notice(messageOf(error));
      return;
    }
    if (root && isInternalRel(root)) {
      new Notice(this.t.localRootInvalid);
      return;
    }
    const settings = this.controller.getSettings();
    const name = this.nameValue.trim() || root || this.t.rootVault;
    if (this.existing) {
      const item = settings.shares.find((share) => share.id === this.existing!.id);
      if (item) {
        item.name = name;
        item.root = root;
      }
    } else {
      settings.shares.push({ id: newLanId("share"), name, root });
    }
    try {
      await this.controller.saveSettings(settings);
      new Notice(this.t.shareSaved);
      this.onSaved();
      this.close();
    } catch (error) {
      new Notice(formatText(this.t.failed, { message: messageOf(error) }));
    }
  }
}

class LanTaskModal extends LanModal {
  private readonly controller: LanSyncController;
  private readonly t: LanText;
  private readonly existing: LanTask | null;
  private readonly onSaved: () => void;
  private nameValue: string;
  private localRootValue: string;
  private remoteUrlValue: string;
  private remoteTokenValue: string;
  private rootIdValue: string;
  private directionValue: LanTask["direction"];
  private includeValue: string;
  private excludeValue: string;
  private maxMbValue: number;
  private autoMinutesValue: number;
  private conflictPolicyValue: NonNullable<LanTask["conflictPolicy"]>;
  private liveSyncValue: boolean;
  private encryptValue: boolean;
  private testing = false;
  private rootDropdown: { selectEl: HTMLSelectElement; setValue: (value: string) => void } | null = null;
  private testButton: HTMLButtonElement | null = null;
  private remoteUrlInput: { setValue: (value: string) => unknown } | null = null;
  private remoteTokenInput: { setValue: (value: string) => unknown } | null = null;

  constructor(controller: LanSyncController, existing: LanTask | null, onSaved: () => void) {
    super(controller.host.app);
    this.controller = controller;
    this.t = text(controller.host.language);
    this.existing = existing;
    this.onSaved = onSaved;
    this.nameValue = existing?.name ?? "";
    this.localRootValue = existing?.localRoot ?? "";
    this.remoteUrlValue = existing?.remoteUrl ?? "";
    this.remoteTokenValue = existing?.remoteToken ?? "";
    this.rootIdValue = existing?.remoteRootId ?? "";
    this.directionValue = existing?.direction ?? "both";
    this.includeValue = existing?.includeRules ?? "";
    this.excludeValue = existing?.excludeRules ?? "";
    this.maxMbValue = Math.round(
      (existing?.maxFileBytes ?? LAN_SYNC_DEFAULT_MAX_FILE_BYTES) / 1024 / 1024,
    );
    this.autoMinutesValue = existing?.autoMinutes ?? 0;
    this.conflictPolicyValue = existing?.conflictPolicy ?? "keepLocal";
    this.liveSyncValue = existing?.liveSync === true;
    this.encryptValue = existing?.encryptTransport === true;
  }

  onOpen(): void {
    this.titleEl.setText(this.existing ? this.t.editTask : this.t.addTask);
    this.contentEl.addClass("easy-sync-lan-form");
    new Setting(this.contentEl)
      .setName(this.t.taskName)
      .addText((input) => input.setValue(this.nameValue).onChange((value) => {
        this.nameValue = value;
      }));
    new Setting(this.contentEl)
      .setName(this.t.localFolder)
      .setDesc(this.t.localFolderHint)
      .addText((input) => input.setValue(this.localRootValue).onChange((value) => {
        this.localRootValue = value;
      }));
    new Setting(this.contentEl)
      .setName(this.t.remoteAddress)
      .addText((input) => {
        this.remoteUrlInput = input;
        input.inputEl.type = "url";
        input.setPlaceholder("http://192.168.1.10:39277");
        input.setValue(this.remoteUrlValue).onChange((value) => {
          this.remoteUrlValue = value;
        });
      });
    new Setting(this.contentEl)
      .setName(this.t.remoteToken)
      .setDesc(this.t.remoteTokenHint)
      .addText((input) => {
        this.remoteTokenInput = input;
        input.setValue(this.remoteTokenValue).onChange((value) => {
          this.remoteTokenValue = value;
        });
      });
    const testSetting = new Setting(this.contentEl)
      .setName(this.t.testConnection)
      .addButton((button) => {
        this.testButton = button.buttonEl;
        button.setButtonText(this.t.testConnection).onClick(() => void this.testConnection());
      });
    testSetting.setDesc(this.t.tokenHint);
    new Setting(this.contentEl)
      .setName(this.t.remoteRoot)
      .addDropdown((dropdown) => {
        this.rootDropdown = dropdown;
        dropdown.addOption("", this.t.selectRoot);
        dropdown.setValue(this.rootIdValue);
        dropdown.onChange((value) => {
          this.rootIdValue = value;
        });
      });
    let connectionValue = "";
    new Setting(this.contentEl)
      .setName(this.t.importConnectionString)
      .setDesc(this.t.connectionStringHint)
      .addText((input) => {
        input.setPlaceholder("obsidian-lan://connect?...");
        input.onChange((value) => {
          connectionValue = value;
        });
      })
      .addButton((button) =>
        button.setButtonText(this.t.importConnectionString).onClick(async () => {
          const parsed = this.controller.parseConnectionString(connectionValue);
          if (!parsed) {
            new Notice(this.t.connectionStringInvalid);
            return;
          }
          this.remoteUrlValue = parsed.url;
          this.remoteTokenValue = parsed.token;
          this.remoteUrlInput?.setValue(parsed.url);
          this.remoteTokenInput?.setValue(parsed.token);
          if (parsed.rootId) this.rootIdValue = parsed.rootId;
          await this.testConnection();
        }),
      );
    new Setting(this.contentEl)
      .setName(this.t.direction)
      .addDropdown((dropdown) => dropdown
        .addOption("both", this.t.both)
        .addOption("push", this.t.push)
        .addOption("pull", this.t.pull)
        .setValue(this.directionValue)
        .onChange((value) => {
          this.directionValue = value === "push" || value === "pull" ? value : "both";
        }));
    new Setting(this.contentEl)
      .setName(this.t.autoSync)
      .setDesc(this.t.autoSyncHint)
      .addText((input) => {
        input.inputEl.type = "number";
        input.setValue(String(this.autoMinutesValue)).onChange((value) => {
          const number = Number(value);
          if (Number.isFinite(number) && number >= 0) {
            this.autoMinutesValue = Math.min(24 * 60, Math.floor(number));
          }
        });
      });
    new Setting(this.contentEl)
      .setName(this.t.liveSync)
      .setDesc(this.t.liveSyncHint)
      .addToggle((toggle) => toggle
        .setValue(this.liveSyncValue)
        .onChange((value) => {
          this.liveSyncValue = value;
        }));
    new Setting(this.contentEl)
      .setName(this.t.encryptTransport)
      .setDesc(this.t.encryptTransportHint)
      .addToggle((toggle) => toggle
        .setValue(this.encryptValue)
        .onChange((value) => {
          this.encryptValue = value;
        }));
    new Setting(this.contentEl)
      .setName(this.t.conflictPolicy)
      .setDesc(this.t.policyHint)
      .addDropdown((dropdown) => dropdown
        .addOption("keepLocal", this.t.policyKeepLocal)
        .addOption("keepRemote", this.t.policyKeepRemote)
        .addOption("keepBoth", this.t.policyKeepBoth)
        .addOption("newer", this.t.policyNewer)
        .addOption("larger", this.t.policyLarger)
        .addOption("skip", this.t.policySkip)
        .setValue(this.conflictPolicyValue)
        .onChange((value) => {
          this.conflictPolicyValue =
            value === "keepRemote"
            || value === "keepBoth"
            || value === "newer"
            || value === "larger"
            || value === "skip"
              ? value
              : "keepLocal";
        }));
    new Setting(this.contentEl)
      .setName(this.t.includeRules)
      .setDesc(this.t.includeHint)
      .addTextArea((input) => input.setValue(this.includeValue).onChange((value) => {
        this.includeValue = value;
      }));
    new Setting(this.contentEl)
      .setName(this.t.excludeRules)
      .setDesc(this.t.excludeHint)
      .addTextArea((input) => input.setValue(this.excludeValue).onChange((value) => {
        this.excludeValue = value;
      }));
    new Setting(this.contentEl)
      .setName(this.t.maxSize)
      .setDesc(this.t.maxSizeHint)
      .addText((input) => {
        input.inputEl.type = "number";
        input.setValue(String(this.maxMbValue)).onChange((value) => {
          const number = Number(value);
          if (Number.isFinite(number) && number > 0) this.maxMbValue = number;
        });
      });
    const footer = this.contentEl.createDiv("easy-sync-lan-footer");
    const cancel = footer.createEl("button", { text: this.t.cancel, attr: { type: "button" } });
    cancel.addEventListener("click", () => this.close());
    const save = footer.createEl("button", { text: this.t.save, cls: "mod-cta", attr: { type: "button" } });
    save.addEventListener("click", () => void this.save());
    if (this.remoteUrlValue && this.rootIdValue) {
      void this.testConnection(true);
    }
  }

  private async testConnection(silent = false): Promise<void> {
    if (this.testing) return;
    const url = normalizeBaseUrl(this.remoteUrlValue);
    if (!url) {
      if (!silent) new Notice(this.t.invalidUrl);
      return;
    }
    const token = this.remoteTokenValue || this.controller.getSettings().serverToken;
    if (!token) {
      if (!silent) new Notice(this.t.noToken);
      return;
    }
    this.testing = true;
    if (this.testButton) {
      this.testButton.disabled = true;
      this.testButton.setText(this.t.testing);
    }
    try {
      const result = await this.controller.ping(url, token, this.encryptValue);
      if (this.rootDropdown) {
        this.rootDropdown.selectEl.empty();
        this.rootDropdown.selectEl.createEl("option", { value: "", text: this.t.selectRoot });
        for (const root of result.roots) {
          this.rootDropdown.selectEl.createEl("option", { value: root.id, text: root.name });
        }
        this.rootDropdown.selectEl.value = result.roots.some((root) => root.id === this.rootIdValue)
          ? this.rootIdValue
          : (result.roots[0]?.id ?? "");
        this.rootIdValue = this.rootDropdown.selectEl.value;
      }
      if (!silent) {
        new Notice(formatText(this.t.connectionOk, { count: result.roots.length }));
      }
    } catch (error) {
      if (!silent) {
        new Notice(formatText(this.t.connectionFailed, { message: messageOf(error) }));
      }
    } finally {
      this.testing = false;
      if (this.testButton) {
        this.testButton.disabled = false;
        this.testButton.setText(this.t.testConnection);
      }
    }
  }

  private async save(): Promise<void> {
    const name = this.nameValue.trim();
    if (!name) {
      new Notice(this.t.required);
      return;
    }
    let localRoot = "";
    try {
      localRoot = normalizeRoot(this.localRootValue);
    } catch (error) {
      new Notice(messageOf(error));
      return;
    }
    if (localRoot && isInternalRel(localRoot)) {
      new Notice(this.t.localRootInvalid);
      return;
    }
    const url = normalizeBaseUrl(this.remoteUrlValue);
    if (!url) {
      new Notice(this.t.invalidUrl);
      return;
    }
    const token = this.remoteTokenValue || this.controller.getSettings().serverToken;
    if (!token) {
      new Notice(this.t.noToken);
      return;
    }
    if (!this.rootIdValue) {
      new Notice(this.t.remoteRootChanged);
      return;
    }
    const includeError = validateRules(this.includeValue);
    if (includeError) {
      new Notice(formatText(this.t.invalidRules, { message: includeError }));
      return;
    }
    const excludeError = validateRules(this.excludeValue);
    if (excludeError) {
      new Notice(formatText(this.t.invalidRules, { message: excludeError }));
      return;
    }
    const settings = this.controller.getSettings();
    const task: LanTask = {
      id: this.existing?.id ?? newLanId("task"),
      name,
      localRoot,
      remoteUrl: url,
      remoteToken: this.remoteTokenValue,
      remoteRootId: this.rootIdValue,
      direction: this.directionValue,
      includeRules: this.includeValue,
      excludeRules: this.excludeValue,
      maxFileBytes: Math.max(1, Math.round(this.maxMbValue)) * 1024 * 1024,
      autoMinutes: this.autoMinutesValue,
      liveSync: this.liveSyncValue,
      encryptTransport: this.encryptValue,
      conflictPolicy: this.conflictPolicyValue,
      ...(this.existing?.lastSyncTs ? { lastSyncTs: this.existing.lastSyncTs } : {}),
      ...(this.existing?.lastAutoSyncTs ? { lastAutoSyncTs: this.existing.lastAutoSyncTs } : {}),
    };
    if (this.existing) {
      settings.tasks = settings.tasks.map((item) => (item.id === task.id ? task : item));
    } else {
      settings.tasks.push(task);
    }
    try {
      await this.controller.saveSettings(settings);
      new Notice(this.t.taskSaved);
      this.onSaved();
      this.close();
    } catch (error) {
      new Notice(formatText(this.t.failed, { message: messageOf(error) }));
    }
  }
}

class LanPlanModal extends LanModal {
  private readonly controller: LanSyncController;
  private readonly t: LanText;
  private readonly task: LanTask;
  private readonly preview: LanSyncReport;
  private readonly selected = new Set<string>();
  private readonly checkboxes = new Map<string, HTMLInputElement>();
  private readonly choices = new Map<string, LanPlanChoice>();
  private readonly actionSelects = new Map<string, HTMLSelectElement>();
  private planEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private progressEl: HTMLElement | null = null;
  private executeButton: HTMLButtonElement | null = null;
  private pauseButton: HTMLButtonElement | null = null;
  private selectAllEl: HTMLInputElement | null = null;
  private running = false;
  private paused = false;
  private policy: NonNullable<LanTask["conflictPolicy"]>;

  constructor(controller: LanSyncController, task: LanTask, preview: LanSyncReport) {
    super(controller.host.app);
    this.controller = controller;
    this.t = text(controller.host.language);
    this.task = task;
    this.preview = preview;
    this.policy = task.conflictPolicy ?? "keepLocal";
    for (const item of preview.plan) {
      if (item.kind !== "skip" && item.kind !== "remoteDeleted") this.selected.add(item.path);
      if (item.kind === "conflict") this.choices.set(item.path, this.policy);
      if (item.kind === "remoteDeleted") this.choices.set(item.path, "keepLocal");
    }
  }

  onOpen(): void {
    this.modalEl.addClass("easy-sync-modal-wide");
    this.titleEl.setText(this.t.planTitle);
    this.contentEl.addClass("easy-sync-lan-plan");
    this.contentEl.createEl("p", { text: this.t.planIntro, cls: "easy-sync-lan-intro" });
    new Setting(this.contentEl)
      .setName(this.t.conflictPolicy)
      .setDesc(this.t.policyHint)
      .addDropdown((dropdown) => dropdown
        .addOption("keepLocal", this.t.policyKeepLocal)
        .addOption("keepRemote", this.t.policyKeepRemote)
        .addOption("keepBoth", this.t.policyKeepBoth)
        .addOption("newer", this.t.policyNewer)
        .addOption("larger", this.t.policyLarger)
        .addOption("skip", this.t.policySkip)
        .setValue(this.policy)
        .onChange((value) => {
          this.policy =
            value === "keepRemote"
            || value === "keepBoth"
            || value === "newer"
            || value === "larger"
            || value === "skip"
              ? value
              : "keepLocal";
          this.applyPolicyToAll();
        }))
      .addButton((button) =>
        button.setButtonText(this.t.applyToAllConflicts).onClick(() => this.applyPolicyToAll()));
    this.statusEl = this.contentEl.createDiv("easy-sync-lan-status");
    this.progressEl = this.contentEl.createDiv("easy-sync-lan-progress");
    this.progressEl.createDiv("easy-sync-lan-progress-bar");
    this.planEl = this.contentEl.createDiv("easy-sync-lan-plan-list");
    this.renderPlan();
    this.renderFooter();
  }

  private renderPlan(): void {
    if (!this.planEl) return;
    this.planEl.empty();
    this.checkboxes.clear();
    this.actionSelects.clear();
    if (this.preview.plan.length === 0) {
      this.planEl.createEl("p", { text: this.t.planEmpty, cls: "easy-sync-lan-muted" });
      return;
    }
    for (const item of this.preview.plan) {
      const row = this.planEl.createDiv("easy-sync-lan-plan-row");
      const check = row.createEl("input", { type: "checkbox" });
      const choice = this.choices.get(item.path);
      check.checked = this.selected.has(item.path);
      check.disabled = item.kind === "skip"
        || (item.kind === "remoteDeleted" && choice !== "deleteLocal");
      check.addEventListener("change", () => {
        if (item.kind === "remoteDeleted" && this.choices.get(item.path) !== "deleteLocal") {
          check.checked = false;
          return;
        }
        if (check.checked) this.selected.add(item.path);
        else this.selected.delete(item.path);
        this.updateSelectionLabel();
      });
      this.checkboxes.set(item.path, check);
      const main = row.createDiv("easy-sync-lan-plan-main");
      main.createDiv({ text: item.path, cls: "easy-sync-lan-plan-path" });
      main.createDiv({
        text: [
          this.kindLabel(item),
          typeof item.size === "number" ? formatBytes(item.size) : "",
          typeof item.remoteSize === "number" ? `远端 ${formatBytes(item.remoteSize)}` : "",
          item.reason ?? "",
        ].filter(Boolean).join(" · "),
        cls: "easy-sync-lan-plan-meta",
      });
      row.createSpan({ text: this.kindLabel(item), cls: `easy-sync-lan-chip ${kindClass(item.kind)}` });
      if (item.kind === "conflict") this.renderConflictAction(row, item.path);
      else if (item.kind === "remoteDeleted") this.renderRemoteDeletedAction(row, item.path);
    }
  }

  private renderConflictAction(row: HTMLElement, path: string): void {
    const select = row.createEl("select", { cls: "dropdown easy-sync-lan-plan-action" });
    const options: Array<[LanPlanChoice, string]> = [
      ["keepLocal", this.t.policyKeepLocal],
      ["keepRemote", this.t.policyKeepRemote],
      ["keepBoth", this.t.policyKeepBoth],
      ["newer", this.t.policyNewer],
      ["larger", this.t.policyLarger],
      ["skip", this.t.policySkip],
    ];
    for (const [value, label] of options) {
      select.createEl("option", { value, text: label });
    }
    select.value = this.choices.get(path) ?? this.policy;
    select.addEventListener("change", () => {
      this.choices.set(path, select.value as LanPlanChoice);
      if (select.value === "skip") {
        this.selected.delete(path);
        const check = this.checkboxes.get(path);
        if (check) check.checked = false;
      } else {
        this.selected.add(path);
        const check = this.checkboxes.get(path);
        if (check) check.checked = true;
      }
      this.updateSelectionLabel();
    });
    this.actionSelects.set(path, select);
  }

  private renderRemoteDeletedAction(row: HTMLElement, path: string): void {
    const select = row.createEl("select", { cls: "dropdown easy-sync-lan-plan-action" });
    select.createEl("option", { value: "keepLocal", text: this.t.remoteDeletedKeep });
    select.createEl("option", { value: "deleteLocal", text: this.t.remoteDeletedDelete });
    select.createEl("option", { value: "skip", text: this.t.skipLabel });
    select.value = this.choices.get(path) ?? "keepLocal";
    select.addEventListener("change", () => {
      const value = select.value as LanPlanChoice;
      this.choices.set(path, value);
      const check = this.checkboxes.get(path);
      const active = value === "deleteLocal";
      if (check) {
        check.disabled = !active;
        check.checked = active;
      }
      if (active) this.selected.add(path);
      else this.selected.delete(path);
      this.updateSelectionLabel();
    });
    this.actionSelects.set(path, select);
  }

  private applyPolicyToAll(): void {
    for (const item of this.preview.plan) {
      if (item.kind !== "conflict") continue;
      this.choices.set(item.path, this.policy);
      const select = this.actionSelects.get(item.path);
      if (select) select.value = this.policy;
      const check = this.checkboxes.get(item.path);
      if (check) {
        check.checked = true;
        check.disabled = false;
      }
      this.selected.add(item.path);
    }
    this.updateSelectionLabel();
  }

  private renderFooter(): void {
    const footer = this.contentEl.createDiv("easy-sync-lan-footer");
    const selectAllLabel = footer.createEl("label", { cls: "easy-sync-lan-select-all" });
    this.selectAllEl = selectAllLabel.createEl("input", { type: "checkbox" });
    this.selectAllEl.checked = this.selected.size > 0;
    this.selectAllEl.addEventListener("change", () => {
      const checked = this.selectAllEl?.checked === true;
      for (const [path, checkbox] of this.checkboxes) {
        if (checkbox.disabled) continue;
        checkbox.checked = checked;
        if (checked) this.selected.add(path);
        else this.selected.delete(path);
      }
      this.updateSelectionLabel();
    });
    selectAllLabel.createSpan({ text: this.t.selectAll });
    const summary = footer.createDiv({ cls: "easy-sync-lan-selection" });
    summary.setText(formatText(this.t.selected, { count: this.selected.size }));
    summary.addClass("easy-sync-lan-selection-label");
    const actions = footer.createDiv("easy-sync-lan-footer-actions");
    const cancel = actions.createEl("button", { text: this.t.cancel, attr: { type: "button" } });
    cancel.addEventListener("click", () => this.close());
    this.pauseButton = actions.createEl("button", { text: this.t.pause, attr: { type: "button" } });
    this.pauseButton.style.display = "none";
    this.pauseButton.addEventListener("click", () => {
      if (!this.running) return;
      this.controller.pauseTask(this.task.id);
      if (this.pauseButton) this.pauseButton.disabled = true;
      if (this.statusEl) this.statusEl.setText(this.t.pause);
    });
    this.executeButton = actions.createEl("button", {
      text: this.t.execute,
      cls: "mod-cta",
      attr: { type: "button" },
    });
    this.executeButton.disabled = this.selected.size === 0;
    this.executeButton.addEventListener("click", () => void this.execute());
  }

  private updateSelectionLabel(): void {
    const label = this.contentEl.querySelector(".easy-sync-lan-selection-label");
    if (label) label.setText(formatText(this.t.selected, { count: this.selected.size }));
    if (this.executeButton) this.executeButton.disabled = this.selected.size === 0 || this.running;
    if (this.selectAllEl) {
      const enabled = Array.from(this.checkboxes.values()).filter((box) => !box.disabled);
      this.selectAllEl.checked = enabled.length > 0 && this.selected.size === enabled.length;
    }
  }

  private async execute(): Promise<void> {
    if (this.running) return;
    if (this.selected.size === 0) {
      new Notice(this.t.noPlanSelection);
      return;
    }
    this.running = true;
    this.paused = false;
    if (this.executeButton) {
      this.executeButton.disabled = true;
      this.executeButton.setText(this.t.executing);
    }
    if (this.pauseButton) {
      this.pauseButton.style.display = "";
      this.pauseButton.disabled = false;
    }
    if (this.statusEl) this.statusEl.setText(this.t.executing);
    const onlyPaths = new Set(this.selected);
    const skipPaths = new Set(
      this.preview.plan
        .map((item) => item.path)
        .filter((path) => !onlyPaths.has(path)),
    );
    const choices: Record<string, LanPlanChoice> = {};
    for (const [path, choice] of this.choices) {
      if (onlyPaths.has(path)) choices[path] = choice;
    }
    let succeeded = false;
    try {
      const result = await this.controller.runTask(
        this.task,
        skipPaths,
        (message, completed, total) => {
          if (this.statusEl) this.statusEl.setText(message);
          if (this.progressEl && total > 0) {
            const bar = this.progressEl.firstElementChild as HTMLElement | null;
            if (bar) bar.style.width = `${Math.round((completed / total) * 100)}%`;
          }
        },
        onlyPaths,
        { trigger: "manual", conflictPolicy: this.policy, choices },
      );
      this.renderResult(result.report);
      this.paused = result.report.cancelled;
      succeeded = !result.report.cancelled;
    } catch (error) {
      new Notice(formatText(this.t.syncFailed, { message: messageOf(error) }));
      if (this.statusEl) this.statusEl.setText(formatText(this.t.failed, { message: messageOf(error) }));
    } finally {
      this.running = false;
      if (this.pauseButton) this.pauseButton.style.display = "none";
      if (this.executeButton) {
        this.executeButton.disabled = succeeded;
        this.executeButton.setText(
          succeeded ? this.t.done : this.paused ? this.t.resume : this.t.execute,
        );
      }
      if (this.paused && this.statusEl) this.statusEl.setText(this.t.taskPaused);
    }
  }

  private renderResult(report: LanSyncReport): void {
    if (report.cancelled) {
      if (this.statusEl) this.statusEl.setText(this.t.runCancelled);
      return;
    }
    const summary = [
      formatText(this.t.reportPushed, { count: report.pushed.length }),
      formatText(this.t.reportPulled, { count: report.pulled.length }),
      formatText(this.t.reportDeleted, { count: report.deletedRemote.length }),
      formatText(this.t.reportDeletedLocal, { count: report.deletedLocal.length }),
      formatText(this.t.reportConflicts, { count: report.conflicts.length }),
      formatText(this.t.reportCopies, { count: report.conflictCopies.length }),
      formatText(this.t.reportSkipped, { count: report.skipped.length }),
    ].join(" · ");
    if (this.statusEl) this.statusEl.setText(`${this.t.done}：${summary}`);
    if (this.progressEl) {
      const bar = this.progressEl.firstElementChild as HTMLElement | null;
      if (bar) bar.style.width = "100%";
    }
    if (!this.planEl) return;
    this.planEl.empty();
    this.planEl.createEl("p", { text: summary, cls: "easy-sync-lan-result" });
    const skipped = normalizeSkipDetails(report);
    if (skipped.length > 0) {
      const details = this.planEl.createEl("details");
      const reasonSummary = lanSkipCategorySummary(skipped.map((item) => item.reason), this.controller.host.language);
      details.createEl("summary", {
        text: `${this.t.reportSkipped}${reasonSummary ? ` · ${reasonSummary}` : ""}`,
      });
      for (const item of skipped) {
        details.createDiv({
          text: `[${lanSkipCategoryLabel(lanSkipCategory(item.reason), this.controller.host.language)}] ${item.rel} · ${item.reason || "—"}`,
          cls: "easy-sync-lan-muted",
        });
      }
    }
  }

  private kindLabel(item: LanPlanItem): string {
    switch (item.kind) {
      case "push": return this.t.pushLabel;
      case "pull": return this.t.pullLabel;
      case "deleteRemote": return this.t.deleteRemoteLabel;
      case "deleteLocal": return this.t.deleteLocalLabel;
      case "remoteDeleted": return this.t.remoteDeletedLabel;
      case "conflict": return this.t.conflictLabel;
      default: return this.t.skipLabel;
    }
  }
}

function kindClass(kind: LanPlanItem["kind"]): string {
  if (kind === "conflict") return "is-conflict";
  if (kind === "push") return "is-push";
  if (kind === "pull") return "is-pull";
  if (kind === "deleteRemote") return "is-delete";
  if (kind === "deleteLocal") return "is-delete";
  if (kind === "remoteDeleted") return "is-muted";
  return "is-skip";
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

class LanRunModal extends LanModal {
  private readonly controller: LanSyncController;
  private readonly t: LanText;
  private readonly task: LanTask;
  private trigger: LanRunTrigger;
  private statusEl: HTMLElement | null = null;
  private progressEl: HTMLElement | null = null;
  private detailEl: HTMLElement | null = null;
  private pauseButton: HTMLButtonElement | null = null;
  private running = false;
  private paused = false;

  constructor(controller: LanSyncController, task: LanTask, trigger: LanRunTrigger) {
    super(controller.host.app);
    this.controller = controller;
    this.t = text(controller.host.language);
    this.task = task;
    this.trigger = trigger;
  }

  onOpen(): void {
    this.modalEl.addClass("easy-sync-modal-wide");
    this.titleEl.setText(this.task.name || this.task.id);
    this.contentEl.addClass("easy-sync-lan-plan");
    this.statusEl = this.contentEl.createDiv("easy-sync-lan-status");
    this.progressEl = this.contentEl.createDiv("easy-sync-lan-progress");
    this.progressEl.createDiv("easy-sync-lan-progress-bar");
    this.detailEl = this.contentEl.createDiv("easy-sync-lan-plan-list");
    const footer = this.contentEl.createDiv("easy-sync-lan-footer");
    const actions = footer.createDiv("easy-sync-lan-footer-actions");
    this.pauseButton = actions.createEl("button", { text: this.t.pause, attr: { type: "button" } });
    this.pauseButton.addEventListener("click", () => {
      if (!this.running) return;
      this.controller.pauseTask(this.task.id);
      if (this.pauseButton) this.pauseButton.disabled = true;
      if (this.statusEl) this.statusEl.setText(this.t.pause);
    });
    const close = actions.createEl("button", { text: this.t.close, attr: { type: "button" } });
    close.addEventListener("click", () => this.close());
    void this.start();
  }

  onClose(): void {
    if (this.running) this.controller.cancelTask(this.task.id);
  }

  private async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    if (this.pauseButton) {
      this.pauseButton.style.display = "";
      this.pauseButton.disabled = false;
    }
    if (this.statusEl) this.statusEl.setText(this.t.executing);
    if (this.progressEl) {
      const bar = this.progressEl.firstElementChild as HTMLElement | null;
      if (bar) bar.style.width = "0%";
    }
    try {
      const result = await this.controller.runTask(
        this.task,
        new Set(),
        (message, completed, total) => {
          if (this.statusEl) this.statusEl.setText(message);
          if (this.progressEl && total > 0) {
            const bar = this.progressEl.firstElementChild as HTMLElement | null;
            if (bar) bar.style.width = `${Math.round((completed / total) * 100)}%`;
          }
        },
        undefined,
        { trigger: this.trigger },
      );
      this.paused = result.report.cancelled;
      this.renderResult(result.report);
    } catch (error) {
      const message = messageOf(error);
      new Notice(formatText(this.t.syncFailed, { message }));
      if (this.statusEl) this.statusEl.setText(formatText(this.t.failed, { message }));
    } finally {
      this.running = false;
      if (this.pauseButton) this.pauseButton.style.display = "none";
    }
  }

  private renderResult(report: LanSyncReport): void {
    if (!this.detailEl) return;
    this.detailEl.empty();
    if (report.cancelled) {
      if (this.statusEl) this.statusEl.setText(this.t.taskPaused);
      const resume = this.detailEl.createEl("button", {
        text: this.t.resume,
        cls: "mod-cta",
        attr: { type: "button" },
      });
      resume.addEventListener("click", () => {
        this.trigger = "resume";
        void this.start();
      });
      return;
    }
    const summary = [
      formatText(this.t.reportPushed, { count: report.pushed.length }),
      formatText(this.t.reportPulled, { count: report.pulled.length }),
      formatText(this.t.reportDeleted, { count: report.deletedRemote.length }),
      formatText(this.t.reportDeletedLocal, { count: report.deletedLocal.length }),
      formatText(this.t.reportConflicts, { count: report.conflicts.length }),
      formatText(this.t.reportCopies, { count: report.conflictCopies.length }),
      formatText(this.t.reportSkipped, { count: report.skipped.length }),
    ].join(" · ");
    if (this.statusEl) this.statusEl.setText(`${this.t.done}：${summary}`);
    if (this.progressEl) {
      const bar = this.progressEl.firstElementChild as HTMLElement | null;
      if (bar) bar.style.width = "100%";
    }
    this.detailEl.createEl("p", { text: summary, cls: "easy-sync-lan-result" });
    const skipped = normalizeSkipDetails(report);
    if (skipped.length > 0) {
      const details = this.detailEl.createEl("details");
      const reasonSummary = lanSkipCategorySummary(skipped.map((item) => item.reason), this.controller.host.language);
      details.createEl("summary", {
        text: `${this.t.reportSkipped}${reasonSummary ? ` · ${reasonSummary}` : ""}`,
      });
      for (const item of skipped) {
        details.createDiv({
          text: `[${lanSkipCategoryLabel(lanSkipCategory(item.reason), this.controller.host.language)}] ${item.rel} · ${item.reason || "—"}`,
          cls: "easy-sync-lan-muted",
        });
      }
    }
  }
}

class LanDetailLogModal extends LanModal {
  private readonly controller: LanSyncController;
  private readonly t: LanText;
  private readonly task: LanTask | null;
  private listEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private keyword = "";
  private level: "all" | LanDetailLevel = "all";
  private unsubscribe: (() => void) | null = null;
  private refreshTimer: number | null = null;

  constructor(controller: LanSyncController, task: LanTask | null) {
    super(controller.host.app);
    this.controller = controller;
    this.t = text(controller.host.language);
    this.task = task;
  }

  onOpen(): void {
    this.modalEl.addClass("easy-sync-modal-wide");
    this.titleEl.setText(
      this.task
        ? `${this.t.detailLog} · ${this.task.name || this.task.id}`
        : this.t.detailLog,
    );
    this.contentEl.addClass("easy-sync-lan-plan");
    const toolbar = this.contentEl.createDiv("easy-sync-lan-log-toolbar");
    const level = toolbar.createEl("select", { cls: "dropdown" });
    level.createEl("option", { value: "all", text: this.t.detailLogFilterAll });
    level.createEl("option", { value: "info", text: this.t.detailLogFilterInfo });
    level.createEl("option", { value: "warn", text: this.t.detailLogFilterWarn });
    level.createEl("option", { value: "error", text: this.t.detailLogFilterError });
    level.addEventListener("change", () => {
      this.level = level.value as "all" | LanDetailLevel;
      this.render();
    });
    const keyword = toolbar.createEl("input", {
      type: "text",
      placeholder: this.t.detailLogKeyword,
      cls: "easy-sync-lan-log-search",
    });
    keyword.addEventListener("input", () => {
      this.keyword = keyword.value;
      this.render();
    });
    this.statusEl = toolbar.createSpan({ cls: "easy-sync-lan-log-status" });
    this.listEl = this.contentEl.createDiv("easy-sync-lan-log-list");
    this.unsubscribe = subscribeDetailLog(() => this.scheduleRender());
    this.render();
    const footer = this.contentEl.createDiv("easy-sync-lan-footer");
    const actions = footer.createDiv("easy-sync-lan-footer-actions");
    const copy = actions.createEl("button", { text: this.t.detailLogCopy, attr: { type: "button" } });
    copy.addEventListener("click", () => void this.copyLog());
    const clear = actions.createEl("button", { text: this.t.detailLogClear, attr: { type: "button" } });
    clear.addEventListener("click", () => this.clearLog());
    const close = actions.createEl("button", { text: this.t.close, attr: { type: "button" } });
    close.addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.refreshTimer) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private scheduleRender(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      this.render();
    }, 250);
  }

  private query() {
    return {
      ...(this.task ? { taskId: this.task.id } : {}),
      limit: 1200,
      keyword: this.keyword,
      ...(this.level === "all"
        ? {}
        : this.level === "info"
          ? { levels: ["info", "net", "block"] as LanDetailLevel[] }
          : { levels: [this.level] as LanDetailLevel[] }),
    };
  }

  private render(): void {
    if (!this.listEl) return;
    const result = detailEntries(this.query());
    this.listEl.empty();
    if (this.statusEl) {
      this.statusEl.setText(
        `${result.entries.length}/${result.total}${
          result.dropped > 0
            ? ` · ${formatText(this.t.detailLogDropped, { count: result.dropped })}`
            : ""
        }`,
      );
    }
    if (result.entries.length === 0) {
      this.listEl.createEl("p", { text: this.t.detailLogEmpty, cls: "easy-sync-lan-muted" });
      return;
    }
    for (const entry of result.entries) {
      const row = this.listEl.createDiv(`easy-sync-lan-log-row is-${entry.level}`);
      row.createSpan({
        text: new Date(entry.at).toLocaleTimeString(),
        cls: "easy-sync-lan-log-time",
      });
      row.createSpan({ text: entry.level, cls: `easy-sync-lan-chip is-log-${entry.level}` });
      row.createSpan({ text: entry.event, cls: "easy-sync-lan-log-event" });
      const body = row.createDiv("easy-sync-lan-log-body");
      body.createSpan({ text: entry.message, cls: "easy-sync-lan-log-message" });
      if (entry.rel) {
        body.createSpan({ text: entry.rel, cls: "easy-sync-lan-log-path" });
      }
      if (entry.data && Object.keys(entry.data).length > 0) {
        body.createSpan({
          text: JSON.stringify(entry.data),
          cls: "easy-sync-lan-log-data",
        });
      }
    }
  }

  private async copyLog(): Promise<void> {
    const entries = detailEntries(this.query()).entries;
    const text = detailAsText(entries);
    try {
      await navigator.clipboard.writeText(text);
      new Notice(this.t.detailLogCopied);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
      new Notice(this.t.detailLogCopied);
    }
  }

  private clearLog(): void {
    if (!window.confirm(this.t.detailLogClearConfirm)) return;
    clearDetailLog();
    this.render();
    new Notice(this.t.detailLogCleared);
  }
}

class LanRunHistoryModal extends LanModal {
  private readonly controller: LanSyncController;
  private readonly t: LanText;
  private readonly task: LanTask;
  private listEl: HTMLElement | null = null;

  constructor(controller: LanSyncController, task: LanTask) {
    super(controller.host.app);
    this.controller = controller;
    this.t = text(controller.host.language);
    this.task = task;
  }

  onOpen(): void {
    this.modalEl.addClass("easy-sync-modal-wide");
    this.titleEl.setText(`${this.t.runHistory} · ${this.task.name || this.task.id}`);
    this.contentEl.addClass("easy-sync-lan-plan");
    this.listEl = this.contentEl.createDiv("easy-sync-lan-plan-list");
    this.render();
    const footer = this.contentEl.createDiv("easy-sync-lan-footer");
    const actions = footer.createDiv("easy-sync-lan-footer-actions");
    const copy = actions.createEl("button", { text: this.t.copy, attr: { type: "button" } });
    copy.addEventListener("click", () => void this.copyRecords());
    const clear = actions.createEl("button", { text: this.t.runHistoryClear, attr: { type: "button" } });
    clear.addEventListener("click", () => void this.clearRecords());
    const close = actions.createEl("button", { text: this.t.close, attr: { type: "button" } });
    close.addEventListener("click", () => this.close());
  }

  private render(): void {
    if (!this.listEl) return;
    this.listEl.empty();
    const records = this.controller.getRunHistory(this.task.id);
    if (records.length === 0) {
      this.listEl.createEl("p", { text: this.t.runHistoryEmpty, cls: "easy-sync-lan-muted" });
      return;
    }
    for (const record of records) {
      const details = this.listEl.createEl("details", { cls: "easy-sync-lan-run-record" });
      const summary = details.createEl("summary");
      summary.createSpan({
        text: new Date(record.startedAt).toLocaleString(),
        cls: "easy-sync-lan-run-time",
      });
      summary.createSpan({
        text: this.triggerLabel(record.trigger),
        cls: "easy-sync-lan-run-trigger",
      });
      summary.createSpan({
        text: this.outcomeLabel(record.outcome),
        cls: `easy-sync-lan-chip ${
          record.outcome === "success"
            ? "is-ok"
            : record.outcome === "failed"
              ? "is-conflict"
              : "is-warn"
        }`,
      });
      summary.createSpan({
        text: formatText(this.t.runDuration, { seconds: Math.max(0, Math.round(record.durationMs / 1000)) }),
        cls: "easy-sync-lan-run-duration",
      });
      const body = details.createDiv("easy-sync-lan-run-body");
      body.createDiv({
        text: formatText(this.t.runCounts, {
          pushed: record.counts.pushed,
          pulled: record.counts.pulled,
          deleted: record.counts.deletedRemote + record.counts.deletedLocal,
          conflicts: record.counts.conflicts,
          skipped: record.counts.skipped,
        }),
        cls: "easy-sync-lan-run-counts",
      });
      const skipped = normalizeSkipDetails(record);
      const reasonSummary = lanSkipCategorySummary(skipped.map((item) => item.reason), this.controller.host.language);
      if (reasonSummary) {
        body.createDiv({
          text: `${this.t.skipReasonSummary}: ${reasonSummary}`,
          cls: "easy-sync-lan-run-counts",
        });
      }
      if (record.error) {
        body.createDiv({ text: record.error, cls: "easy-sync-lan-run-error" });
      }
      if (record.items.length > 0) {
        body.createDiv({
          text: formatText(this.t.runItems, { count: record.items.length }),
          cls: "easy-sync-lan-label",
        });
        for (const item of record.items) {
          body.createDiv({
            text: `${this.kindLabel(item)} · ${item.path}${item.reason ? ` · ${item.reason}` : ""}`,
            cls: "easy-sync-lan-run-item",
          });
        }
      }
    }
  }

  private async copyRecords(): Promise<void> {
    const records = this.controller.getRunHistory(this.task.id);
    const lines: string[] = [`# ${this.task.name || this.task.id}`];
    for (const record of records) {
      lines.push(
        [
          new Date(record.startedAt).toLocaleString(),
          this.triggerLabel(record.trigger),
          this.outcomeLabel(record.outcome),
          `${Math.round(record.durationMs / 1000)}s`,
          formatText(this.t.runCounts, {
            pushed: record.counts.pushed,
            pulled: record.counts.pulled,
            deleted: record.counts.deletedRemote + record.counts.deletedLocal,
            conflicts: record.counts.conflicts,
            skipped: record.counts.skipped,
          }),
        ].join(" · "),
      );
      for (const item of record.items) {
        lines.push(`  - ${this.kindLabel(item)} · ${item.path}${item.reason ? ` · ${item.reason}` : ""}`);
      }
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      new Notice(this.t.runHistoryCopied);
    } catch {
      new Notice(this.t.runHistoryCopied);
    }
  }

  private async clearRecords(): Promise<void> {
    if (!window.confirm(this.t.runHistoryClearConfirm)) return;
    await this.controller.clearRunHistory(this.task.id);
    this.render();
    new Notice(this.t.runHistoryCleared);
  }

  private triggerLabel(trigger: LanRunTrigger): string {
    if (trigger === "auto") return this.t.triggerAuto;
    if (trigger === "resume") return this.t.triggerResume;
    if (trigger === "live") return this.t.triggerLive;
    return this.t.triggerManual;
  }

  private outcomeLabel(outcome: LanRunRecord["outcome"]): string {
    if (outcome === "paused") return this.t.outcomePaused;
    if (outcome === "cancelled") return this.t.outcomeCancelled;
    if (outcome === "failed") return this.t.outcomeFailed;
    return this.t.outcomeSuccess;
  }

  private kindLabel(item: LanPlanItem): string {
    if (item.kind === "push") return this.t.pushLabel;
    if (item.kind === "pull") return this.t.pullLabel;
    if (item.kind === "deleteRemote") return this.t.deleteRemoteLabel;
    if (item.kind === "deleteLocal") return this.t.deleteLocalLabel;
    if (item.kind === "remoteDeleted") return this.t.remoteDeletedLabel;
    if (item.kind === "conflict") return this.t.conflictLabel;
    return this.t.skipLabel;
  }
}
