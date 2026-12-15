/**
 * LAN sync controller: settings, desktop server lifecycle, task preview/run.
 *
 * It is owned by the standalone LAN Sync module and never touches the
 * OneDrive scanner/executor/state. All LAN state lives in this module's data
 * slice plus `lan-sync-baseline.json`.
 */

import type { App, PluginManifest } from "obsidian";
import { getConfigDir } from "./compat";
import { LanBaselineStore } from "./baseline";
import { LanRemoteClient } from "./client";
import { runLanThreeWaySync } from "./engine";
import { getVaultBasePath, ObsidianLanLocalFs } from "./local-fs";
import { isInternalRel, normalizeRoot } from "./paths";
import {
  LanSyncServer,
  resolveVaultSharePath,
  type LanServerShare,
} from "./server";
import {
  cloneLanSyncSettings,
  defaultLanSyncSettings,
  emptyRunCounts,
  isLanTaskDue,
  parseLanSyncSettings,
  type LanConflictPolicy,
  type LanPingResult,
  type LanRunOutcome,
  type LanRunRecord,
  type LanRunTrigger,
  type LanSyncReport,
  type LanSyncSettings,
  type LanTask,
} from "./types";
import { LanRunHistoryStore } from "./run-history";
import { archiveAbsPath } from "../trash-archive";
import { generateToken, messageOf, normalizeBaseUrl } from "./util";

export interface LanSyncHost {
  app: App;
  manifest: PluginManifest;
  isDesktop: boolean;
  isMobile: boolean;
  language: string;
  readSettings: () => Promise<LanSyncSettings>;
  writeSettings: (settings: LanSyncSettings) => Promise<void>;
  notify: (message: string, duration?: number) => void;
  isOneDriveBusy?: () => boolean;
}

export interface LanPreviewResult {
  report: LanSyncReport;
  task: LanTask;
}

export interface LanRunResult {
  report: LanSyncReport;
  task: LanTask;
}

export interface LanActiveRun {
  taskId: string;
  trigger: LanRunTrigger;
  startedAt: number;
  /** Set when the user asked to pause rather than cancel. */
  pausing: boolean;
}

export interface LanRunOptions {
  trigger?: LanRunTrigger;
  signal?: AbortSignal;
  conflictPolicy?: LanConflictPolicy;
}

const AUTO_TICK_MS = 15_000;

export class LanSyncController {
  readonly host: LanSyncHost;
  private settings: LanSyncSettings = defaultLanSyncSettings();
  private baseline: LanBaselineStore | null = null;
  private runHistory: LanRunHistoryStore | null = null;
  private server: LanSyncServer | null = null;
  private panel: { close(): void } | null = null;
  private panelOpening = false;
  private localFs: ObsidianLanLocalFs;
  private loadPromise: Promise<void> | null = null;
  private loaded = false;
  private readonly runningTasks = new Set<string>();
  private readonly activeRuns = new Map<string, {
    controller: AbortController;
    info: LanActiveRun;
  }>();
  private readonly pausedTasks = new Set<string>();
  private autoTimer: number | null = null;
  private autoRunning = false;

  constructor(host: LanSyncHost) {
    this.host = host;
    this.localFs = new ObsidianLanLocalFs(host.app);
  }

  getSettings(): LanSyncSettings {
    return cloneLanSyncSettings(this.settings);
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loadPromise ??= this.loadOnce();
    try {
      await this.loadPromise;
    } catch (error) {
      this.loadPromise = null;
      throw error;
    }
  }

  private async loadOnce(): Promise<void> {
    this.settings = parseLanSyncSettings(await this.host.readSettings());
    if (this.host.isDesktop && !this.settings.serverToken) {
      this.settings.serverToken = generateToken();
      await this.host.writeSettings(cloneLanSyncSettings(this.settings));
    }
    this.baseline = new LanBaselineStore(
      this.host.app.vault.adapter,
      getConfigDir(this.host.app.vault),
      this.host.manifest.id,
    );
    await this.baseline.load();
    this.runHistory = new LanRunHistoryStore(
      this.host.app.vault.adapter,
      getConfigDir(this.host.app.vault),
      this.host.manifest.id,
    );
    await this.runHistory.load();
    if (this.host.isDesktop && this.settings.serverEnabled) {
      try {
        await this.startServer();
      } catch (error) {
        this.host.notify(`局域网同步服务启动失败：${messageOf(error)}`);
      }
    }
    this.startAutoScheduler();
    this.loaded = true;
  }

  async saveSettings(next: LanSyncSettings): Promise<void> {
    await this.load();
    const previous = this.settings;
    this.settings = parseLanSyncSettings(next);
    if (this.host.isDesktop && !this.settings.serverToken) {
      this.settings.serverToken = generateToken();
    }
    await this.host.writeSettings(cloneLanSyncSettings(this.settings));
    const serverConfigChanged =
      previous.serverEnabled !== this.settings.serverEnabled
      || previous.serverPort !== this.settings.serverPort
      || previous.serverToken !== this.settings.serverToken;
    if (serverConfigChanged) {
      await this.applyServerLifecycle();
    }
  }

  async setServerEnabled(enabled: boolean): Promise<void> {
    await this.load();
    const next = cloneLanSyncSettings(this.settings);
    next.serverEnabled = enabled;
    await this.saveSettings(next);
  }

  async regenerateToken(): Promise<string> {
    await this.load();
    const next = cloneLanSyncSettings(this.settings);
    next.serverToken = generateToken();
    await this.saveSettings(next);
    return next.serverToken;
  }

  async startServer(): Promise<void> {
    if (!this.host.isDesktop) throw new Error("局域网同步服务只支持桌面端");
    if (!this.settings.serverToken) {
      this.settings.serverToken = generateToken();
      await this.host.writeSettings(cloneLanSyncSettings(this.settings));
    }
    const base = getVaultBasePath(this.host.app);
    if (!base) throw new Error("无法读取库目录");
    this.server?.stop();
    this.server = new LanSyncServer({
      port: this.settings.serverPort,
      token: this.settings.serverToken,
      getShares: () => this.currentShares(base),
      trash: async (absPath) => {
        await archiveAbsPath(this.host.app, absPath, "局域网同步：对端删除");
        return true;
      },
      log: (message) => console.info(`[easy-sync:lan] ${message}`),
    });
    await this.server.start();
  }

  stopServer(): void {
    this.server?.stop();
    this.server = null;
  }

  isServerRunning(): boolean {
    return this.server?.isRunning() === true;
  }

  /** True while a LAN task is writing files/baselines. */
  isRunning(): boolean {
    return this.runningTasks.size > 0;
  }

  isTaskRunning(taskId: string): boolean {
    return this.runningTasks.has(taskId);
  }

  getActiveRun(taskId: string): LanActiveRun | null {
    return this.activeRuns.get(taskId)?.info ?? null;
  }

  isTaskPaused(taskId: string): boolean {
    return this.pausedTasks.has(taskId);
  }

  getRunHistory(taskId: string): LanRunRecord[] {
    return this.runHistory?.get(taskId) ?? [];
  }

  async clearRunHistory(taskId?: string): Promise<void> {
    this.runHistory?.clear(taskId);
    await this.runHistory?.flush();
  }

  /** Stop after the file being written, keeping what already finished. */
  pauseTask(taskId: string): boolean {
    const active = this.activeRuns.get(taskId);
    if (!active) return false;
    active.info.pausing = true;
    this.pausedTasks.add(taskId);
    active.controller.abort("pause");
    return true;
  }

  /** Stop and do not offer a one-click continue. */
  cancelTask(taskId: string): boolean {
    const active = this.activeRuns.get(taskId);
    this.pausedTasks.delete(taskId);
    if (!active) return false;
    active.info.pausing = false;
    active.controller.abort("cancel");
    return true;
  }

  async resumeTask(
    taskId: string,
    onProgress?: (message: string, completed: number, total: number) => void,
  ): Promise<LanRunResult> {
    const task = this.settings.tasks.find((item) => item.id === taskId);
    if (!task) throw new Error("同步任务不存在");
    this.pausedTasks.delete(taskId);
    return this.runTask(task, new Set(), onProgress, undefined, { trigger: "resume" });
  }

  /** Run every task that is not already running, one after another. */
  async runAllTasks(
    onTask?: (task: LanTask, index: number, total: number) => void,
  ): Promise<{ results: LanRunResult[]; failures: Array<{ task: LanTask; error: string }> }> {
    const tasks = this.settings.tasks.filter((task) => !this.runningTasks.has(task.id));
    const results: LanRunResult[] = [];
    const failures: Array<{ task: LanTask; error: string }> = [];
    for (let index = 0; index < tasks.length; index++) {
      const task = tasks[index]!;
      onTask?.(task, index + 1, tasks.length);
      try {
        results.push(await this.runTask(task, new Set(), undefined, undefined, { trigger: "manual" }));
      } catch (error) {
        failures.push({ task, error: messageOf(error) });
      }
    }
    return { results, failures };
  }

  /**
   * A connection string paste target for the task dialog. The token is only
   * sent over the trusted LAN, same as the server section already shows it.
   */
  buildConnectionString(address: string): string {
    const url = `http://${address}:${this.getServerPort()}`;
    const params = new URLSearchParams({ url, token: this.settings.serverToken });
    const root = this.settings.shares[0]?.id;
    if (root) params.set("root", root);
    return `obsidian-lan://connect?${params.toString()}`;
  }

  parseConnectionString(text: string): { url: string; token: string; rootId: string } | null {
    const raw = text.trim();
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "obsidian-lan:" && parsed.protocol !== "lan-sync:") return null;
      const url = normalizeBaseUrl(parsed.searchParams.get("url") ?? "");
      const token = parsed.searchParams.get("token") ?? "";
      const rootId = parsed.searchParams.get("root") ?? "";
      if (!url || !token) return null;
      return { url, token, rootId };
    } catch {
      return null;
    }
  }

  private startAutoScheduler(): void {
    if (this.autoTimer) return;
    const tick = (): void => {
      void this.runDueTask();
    };
    this.autoTimer = window.setInterval(tick, AUTO_TICK_MS);
    window.setTimeout(tick, 3_000);
  }

  private async runDueTask(): Promise<void> {
    if (this.autoRunning || this.runningTasks.size > 0) return;
    if (this.host.isOneDriveBusy?.()) return;
    const due = this.settings.tasks.find((task) => isLanTaskDue(task));
    if (!due) return;
    this.autoRunning = true;
    try {
      await this.runTask(due, new Set(), undefined, undefined, { trigger: "auto" });
    } catch (error) {
      console.warn("[easy-sync:lan] auto sync failed", error);
    } finally {
      this.autoRunning = false;
    }
  }

  getServerAddresses(): string[] {
    return this.server?.getAddresses() ?? [];
  }

  getServerPort(): number {
    return this.server?.getPort() || this.settings.serverPort;
  }

  openPanel(): void {
    if (this.panelOpening) return;
    this.panel?.close();
    this.panel = null;
    this.panelOpening = true;
    void import("./ui")
      .then(({ LanSyncModal }) => {
        const panel = new LanSyncModal(this);
        const close = panel.onClose.bind(panel);
        panel.onClose = () => {
          close();
          if (this.panel === panel) this.panel = null;
        };
        this.panel = panel;
        panel.open();
      })
      .catch((error) => {
        this.host.notify(`局域网同步面板打开失败：${messageOf(error)}`);
      })
      .finally(() => {
        this.panelOpening = false;
      });
  }

  dispose(): void {
    if (this.autoTimer) {
      window.clearInterval(this.autoTimer);
      this.autoTimer = null;
    }
    for (const active of this.activeRuns.values()) active.controller.abort("cancel");
    this.stopServer();
    void this.baseline?.flush().catch(() => undefined);
    void this.runHistory?.flush().catch(() => undefined);
  }

  async ping(remoteUrl: string, token: string): Promise<LanPingResult> {
    const client = new LanRemoteClient({
      baseUrl: normalizeBaseUrl(remoteUrl),
      token,
      rootId: "",
      timeoutMs: 15_000,
    });
    return client.ping();
  }

  async previewTask(task: LanTask): Promise<LanPreviewResult> {
    const prepared = await this.prepareTask(task);
    const result = await runLanThreeWaySync({
      task: prepared.task,
      localRoot: prepared.localRoot,
      localFs: this.localFs,
      remote: prepared.remote,
      baseline: prepared.baseline,
      preview: true,
    });
    return { report: result.report, task: prepared.task };
  }

  async runTask(
    task: LanTask,
    skipPaths: ReadonlySet<string> = new Set(),
    onProgress?: (message: string, completed: number, total: number) => void,
    onlyPaths?: ReadonlySet<string>,
    options: LanRunOptions = {},
  ): Promise<LanRunResult> {
    if (this.runningTasks.has(task.id)) {
      throw new Error("该局域网同步任务正在运行");
    }
    if (this.host.isOneDriveBusy?.()) {
      throw new Error("另一个同步任务正在进行，请等它结束后再运行手动同步");
    }

    const trigger = options.trigger ?? "manual";
    const startedAt = Date.now();
    const abort = new AbortController();
    const info: LanActiveRun = { taskId: task.id, trigger, startedAt, pausing: false };
    const abortFromOutside = (): void => abort.abort("external");
    if (options.signal?.aborted) abort.abort("external");
    else options.signal?.addEventListener("abort", abortFromOutside, { once: true });

    this.runningTasks.add(task.id);
    this.activeRuns.set(task.id, { controller: abort, info });
    this.pausedTasks.delete(task.id);
    if (trigger === "auto") void this.touchAutoTask(task.id);

    let preparedTask = task;
    let report: LanSyncReport | null = null;
    let errorMessage = "";
    try {
      const prepared = await this.prepareTask(task);
      preparedTask = prepared.task;
      const result = await runLanThreeWaySync({
        task: prepared.task,
        localRoot: prepared.localRoot,
        localFs: this.localFs,
        remote: prepared.remote,
        baseline: prepared.baseline,
        skipPaths,
        ...(onlyPaths ? { onlyPaths } : {}),
        ...(options.conflictPolicy ? { conflictPolicy: options.conflictPolicy } : {}),
        signal: abort.signal,
        onProgress,
        onCommit: (rel, entry) => {
          if (entry) this.baseline?.setEntry(prepared.task.id, rel, entry);
          else this.baseline?.deleteEntry(prepared.task.id, rel);
        },
      });
      report = result.report;
      try {
        await this.baseline?.flush();
      } catch (error) {
        this.host.notify(`文件已处理，但同步基线保存失败：${messageOf(error)}`);
      }
      if (!result.report.cancelled) {
        try {
          await this.touchTask(prepared.task.id);
        } catch (error) {
          this.host.notify(`同步完成，但任务时间保存失败：${messageOf(error)}`);
        }
      }
      return { report: result.report, task: prepared.task };
    } catch (error) {
      errorMessage = messageOf(error);
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", abortFromOutside);
      this.runningTasks.delete(task.id);
      this.activeRuns.delete(task.id);
      if (report?.cancelled && !info.pausing) this.pausedTasks.delete(task.id);
      const outcome: LanRunOutcome = errorMessage
        ? "failed"
        : report?.cancelled
          ? info.pausing
            ? "paused"
            : "cancelled"
          : "success";
      this.recordRun(preparedTask, trigger, outcome, startedAt, report, errorMessage);
    }
  }

  private recordRun(
    task: LanTask,
    trigger: LanRunTrigger,
    outcome: LanRunOutcome,
    startedAt: number,
    report: LanSyncReport | null,
    errorMessage: string,
  ): void {
    if (!this.runHistory) return;
    const finishedAt = Date.now();
    const counts = emptyRunCounts();
    if (report) {
      counts.pushed = report.pushed.length;
      counts.pulled = report.pulled.length;
      counts.deletedRemote = report.deletedRemote.length;
      counts.remoteDeleted = report.remoteDeleted.length;
      counts.conflicts = report.conflicts.length;
      counts.conflictCopies = report.conflictCopies.length;
      counts.skipped = report.skipped.length;
    }
    this.runHistory.append({
      id: `${startedAt}-${Math.random().toString(36).slice(2, 8)}`,
      taskId: task.id,
      taskName: task.name || task.id,
      trigger,
      outcome,
      startedAt,
      finishedAt,
      durationMs: Math.max(0, finishedAt - startedAt),
      counts,
      items: report?.plan.map((item) => ({ ...item })) ?? [],
      ...(errorMessage ? { error: errorMessage } : {}),
    });
  }

  async resetBaseline(taskId: string): Promise<void> {
    await this.load();
    this.baseline?.reset(taskId);
    await this.baseline?.flush();
  }

  private async prepareTask(task: LanTask): Promise<{
    task: LanTask;
    localRoot: string;
    remote: LanRemoteClient;
    baseline: Record<string, import("./types").LanBaselineEntry>;
  }> {
    await this.load();
    const localRoot = normalizeRoot(task.localRoot);
    if (isInternalRel(localRoot) && localRoot) {
      throw new Error("不能同步 .obsidian/.git/.trash/_trash 等内部目录");
    }
    if (!task.remoteRootId) throw new Error("请先测试连接并选择对端共享根");
    const remoteUrl = normalizeBaseUrl(task.remoteUrl);
    if (!remoteUrl) throw new Error("请填写对端地址");
    const remote = new LanRemoteClient({
      baseUrl: remoteUrl,
      token: task.remoteToken || this.settings.serverToken,
      rootId: task.remoteRootId,
    });
    const identity = `${remoteUrl}|${task.remoteRootId}`;
    const scopeOk = this.baseline?.ensureScope(task.id, { localRoot, remoteIdentity: identity });
    if (scopeOk === false) {
      this.host.notify("本端或对端目录已变化，已重置该任务的同步基线");
    }
    return {
      task: { ...task, localRoot, remoteUrl },
      localRoot,
      remote,
      baseline: this.baseline?.get(task.id) ?? {},
    };
  }

  private async touchTask(taskId: string): Promise<void> {
    const next = cloneLanSyncSettings(this.settings);
    const task = next.tasks.find((item) => item.id === taskId);
    if (!task) return;
    task.lastSyncTs = Date.now();
    this.settings = next;
    await this.host.writeSettings(cloneLanSyncSettings(next));
  }

  /** Mark a scheduled run as started even if it fails before any file moves. */
  private async touchAutoTask(taskId: string): Promise<void> {
    const next = cloneLanSyncSettings(this.settings);
    const task = next.tasks.find((item) => item.id === taskId);
    if (!task) return;
    task.lastAutoSyncTs = Date.now();
    this.settings = next;
    try {
      await this.host.writeSettings(cloneLanSyncSettings(next));
    } catch (error) {
      console.warn("[easy-sync:lan] could not save auto-sync time", error);
    }
  }

  private async applyServerLifecycle(): Promise<void> {
    if (!this.host.isDesktop) return;
    if (!this.settings.serverEnabled) {
      this.stopServer();
      return;
    }
    await this.startServer();
  }

  private currentShares(base: string): LanServerShare[] {
    const out: LanServerShare[] = [];
    for (const share of this.settings.shares) {
      try {
        const root = normalizeRoot(share.root);
        if (root && isInternalRel(root)) continue;
        out.push({
          id: share.id,
          name: share.name || share.root || "Vault",
          absPath: resolveVaultSharePath(base, root),
        });
      } catch {
        // A malformed share is skipped rather than taking the server down.
      }
    }
    return out;
  }
}
