/**
 * LAN sync UI.
 *
 * The panel is intentionally separate from the OneDrive sidebar: a LAN task
 * has its own preview/execute path and never enters EasySync's canonical plan.
 */

import { Modal, Notice, Setting, setIcon, type App } from "obsidian";
import type { LanSyncController } from "./controller";
import { messageOf, newLanId, normalizeBaseUrl } from "./util";
import { isInternalRel, normalizeRoot, validateRules } from "./paths";
import type { LanPlanItem, LanSyncReport, LanSyncSettings, LanTask } from "./types";
import { LAN_SYNC_DEFAULT_MAX_FILE_BYTES } from "./types";
import { formatText, lanText, type LanText } from "./text";

function text(language: string): LanText {
  return lanText(language);
}

abstract class LanModal extends Modal {
  constructor(app: App) {
    super(app);
    this.containerEl.addClass("easy-sync-modal-container");
  }
}

export class LanSyncModal extends LanModal {
  private readonly controller: LanSyncController;
  private readonly t: LanText;
  private settings: LanSyncSettings;
  private closed = false;
  private rendering = false;

  constructor(controller: LanSyncController) {
    super(controller.host.app);
    this.controller = controller;
    this.t = text(controller.host.language);
    this.settings = controller.getSettings();
  }

  onOpen(): void {
    this.modalEl.addClass("easy-sync-lan-modal");
    this.contentEl.addClass("easy-sync-lan-content");
    this.titleEl.setText(this.t.title);
    void this.render();
  }

  onClose(): void {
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
        line.createEl("code", { text: `http://${address}:${this.controller.getServerPort()}` });
      }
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
    const add = header.createEl("button", { text: this.t.addTask, attr: { type: "button" } });
    add.addEventListener("click", () => {
      new LanTaskModal(this.controller, null, () => void this.render()).open();
    });
    if (this.settings.tasks.length === 0) {
      section.createEl("p", { text: this.t.noTasks, cls: "easy-sync-lan-muted" });
      return;
    }
    for (const task of this.settings.tasks) {
      const row = section.createDiv("easy-sync-lan-row");
      const info = row.createDiv("easy-sync-lan-row-main");
      info.createDiv({ text: task.name || task.id, cls: "easy-sync-lan-row-title" });
      info.createDiv({
        text: `${task.localRoot || this.t.rootVault}  →  ${task.remoteUrl}  (${this.directionLabel(task.direction)})`,
        cls: "easy-sync-lan-row-sub",
      });
      info.createDiv({
        text: `${this.t.lastSync}: ${task.lastSyncTs ? new Date(task.lastSyncTs).toLocaleString() : this.t.never}`,
        cls: "easy-sync-lan-row-sub",
      });
      const actions = row.createDiv("easy-sync-lan-row-actions");
      const preview = actions.createEl("button", { text: this.t.preview, attr: { type: "button" } });
      preview.addEventListener("click", () => void this.previewTask(task));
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

  private renderFooter(): void {
    const footer = this.contentEl.createDiv("easy-sync-lan-footer");
    const refresh = footer.createEl("button", { text: this.t.refresh, attr: { type: "button" } });
    refresh.addEventListener("click", () => void this.render());
    const close = footer.createEl("button", { text: this.t.close, attr: { type: "button" } });
    close.addEventListener("click", () => this.close());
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
    try {
      await navigator.clipboard.writeText(token);
      new Notice(this.t.tokenCopied);
    } catch {
      const input = document.createElement("textarea");
      input.value = token;
      document.body.appendChild(input);
      input.select();
      document.execCommand("copy");
      input.remove();
      new Notice(this.t.tokenCopied);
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
  private testing = false;
  private rootDropdown: { selectEl: HTMLSelectElement; setValue: (value: string) => void } | null = null;
  private testButton: HTMLButtonElement | null = null;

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
        input.inputEl.type = "url";
        input.setPlaceholder("http://192.168.1.10:39277");
        input.setValue(this.remoteUrlValue).onChange((value) => {
          this.remoteUrlValue = value;
        });
      });
    new Setting(this.contentEl)
      .setName(this.t.remoteToken)
      .setDesc(this.t.remoteTokenHint)
      .addText((input) => input.setValue(this.remoteTokenValue).onChange((value) => {
        this.remoteTokenValue = value;
      }));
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
      const result = await this.controller.ping(url, token);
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
      ...(this.existing?.lastSyncTs ? { lastSyncTs: this.existing.lastSyncTs } : {}),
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
  private planEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private progressEl: HTMLElement | null = null;
  private executeButton: HTMLButtonElement | null = null;
  private selectAllEl: HTMLInputElement | null = null;
  private running = false;

  constructor(controller: LanSyncController, task: LanTask, preview: LanSyncReport) {
    super(controller.host.app);
    this.controller = controller;
    this.t = text(controller.host.language);
    this.task = task;
    this.preview = preview;
    for (const item of preview.plan) {
      if (item.kind !== "skip" && item.kind !== "remoteDeleted") this.selected.add(item.path);
    }
  }

  onOpen(): void {
    this.modalEl.addClass("easy-sync-modal-wide");
    this.titleEl.setText(this.t.planTitle);
    this.contentEl.addClass("easy-sync-lan-plan");
    this.contentEl.createEl("p", { text: this.t.planIntro, cls: "easy-sync-lan-intro" });
    this.contentEl.createEl("p", { text: this.t.conflictNote, cls: "easy-sync-lan-hint" });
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
    if (this.preview.plan.length === 0) {
      this.planEl.createEl("p", { text: this.t.planEmpty, cls: "easy-sync-lan-muted" });
      return;
    }
    for (const item of this.preview.plan) {
      const row = this.planEl.createDiv("easy-sync-lan-plan-row");
      const check = row.createEl("input", { type: "checkbox" });
      check.checked = this.selected.has(item.path);
      check.disabled = item.kind === "skip" || item.kind === "remoteDeleted";
      check.addEventListener("change", () => {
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
    }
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
    if (this.executeButton) {
      this.executeButton.disabled = true;
      this.executeButton.setText(this.t.executing);
    }
    if (this.statusEl) this.statusEl.setText(this.t.executing);
    const onlyPaths = new Set(this.selected);
    const skipPaths = new Set(
      this.preview.plan
        .map((item) => item.path)
        .filter((path) => !onlyPaths.has(path)),
    );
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
      );
      this.renderResult(result.report);
      succeeded = true;
    } catch (error) {
      new Notice(formatText(this.t.syncFailed, { message: messageOf(error) }));
      if (this.statusEl) this.statusEl.setText(formatText(this.t.failed, { message: messageOf(error) }));
    } finally {
      this.running = false;
      if (this.executeButton) {
        this.executeButton.disabled = succeeded;
        this.executeButton.setText(succeeded ? this.t.done : this.t.execute);
      }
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
    if (report.skipped.length > 0) {
      const details = this.planEl.createEl("details");
      details.createEl("summary", { text: this.t.reportSkipped });
      for (const item of report.skipped) {
        details.createDiv({ text: item, cls: "easy-sync-lan-muted" });
      }
    }
  }

  private kindLabel(item: LanPlanItem): string {
    switch (item.kind) {
      case "push": return this.t.pushLabel;
      case "pull": return this.t.pullLabel;
      case "deleteRemote": return this.t.deleteRemoteLabel;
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
