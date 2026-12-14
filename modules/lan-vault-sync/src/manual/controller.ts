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
  parseLanSyncSettings,
  type LanPingResult,
  type LanSyncReport,
  type LanSyncSettings,
  type LanTask,
} from "./types";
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

export class LanSyncController {
  readonly host: LanSyncHost;
  private settings: LanSyncSettings = defaultLanSyncSettings();
  private baseline: LanBaselineStore | null = null;
  private server: LanSyncServer | null = null;
  private panel: { close(): void } | null = null;
  private panelOpening = false;
  private localFs: ObsidianLanLocalFs;
  private loadPromise: Promise<void> | null = null;
  private loaded = false;
  private readonly runningTasks = new Set<string>();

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
    if (this.host.isDesktop && this.settings.serverEnabled) {
      try {
        await this.startServer();
      } catch (error) {
        this.host.notify(`局域网同步服务启动失败：${messageOf(error)}`);
      }
    }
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
    this.stopServer();
    void this.baseline?.flush().catch(() => undefined);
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
  ): Promise<LanRunResult> {
    if (this.runningTasks.has(task.id)) {
      throw new Error("该局域网同步任务正在运行");
    }
    if (this.host.isOneDriveBusy?.()) {
      throw new Error("另一个同步任务正在进行，请等它结束后再运行手动同步");
    }
    this.runningTasks.add(task.id);
    try {
      const prepared = await this.prepareTask(task);
      const result = await runLanThreeWaySync({
        task: prepared.task,
        localRoot: prepared.localRoot,
        localFs: this.localFs,
        remote: prepared.remote,
        baseline: prepared.baseline,
        skipPaths,
        ...(onlyPaths ? { onlyPaths } : {}),
        onProgress,
        onCommit: (rel, entry) => {
          if (entry) this.baseline?.setEntry(prepared.task.id, rel, entry);
          else this.baseline?.deleteEntry(prepared.task.id, rel);
        },
      });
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
    } finally {
      this.runningTasks.delete(task.id);
    }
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
