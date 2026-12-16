import { Notice, Platform, Plugin, TAbstractFile, TFile, WorkspaceLeaf } from "obsidian";
import type { DataWriteOptions } from "obsidian";
import { LANSyncSettings, DEFAULT_SETTINGS } from "./types";
import type { LanSendResult, LanSendState, SyncScopeTree } from "./types";
import {
  PLUGIN_ID,
  SYNC_VIEW_TYPE,
  SYNC_LOG_VIEW_TYPE,
  SYNC_HISTORY_VIEW_TYPE,
  SYNC_SCOPE_VIEW_TYPE,
  SYNC_UNSYNCED_VIEW_TYPE,
  WS_PORT_MIN,
  WS_PORT_MAX,
  FILE_INDEX_FILE,
  setConfigDir,
} from "./constants";
import { copyLegacyState } from "./utils/legacy-state";
import { setDebugEnabled, setLogSink } from "./logger";
import { parsePeerAddress } from "./discovery/manual-peers";
import { SyncCoordinator } from "./sync/sync-coordinator";
import { generateSyncKey, normalizeSyncKey } from "./transport/auth";
import type { AuthFailure } from "./transport/connection-manager";
import { confirmDialog } from "./ui/confirm-modal";
import { textInputDialog } from "./ui/text-input-modal";
import { ConflictBackupService } from "./conflict/conflict-backup-service";
import { SyncLogService } from "./sync-log/sync-log-service";
import { StatusBar } from "./ui/status-bar";
import { LANSyncSettingTab } from "./ui/settings-tab";
import { SyncView } from "./ui/sync-view";
import type { SyncViewStatus } from "./ui/sync-view";
import { UnsyncedFileModal } from "./ui/unsynced-file-modal";
import type { UnsyncedActionResult } from "./ui/unsynced-file-modal";
import type { UnsyncedActionOutcome } from "./sync/sync-coordinator";
import type { KeepBothOutcome } from "./sync/sync-coordinator";
import { openDiffInVSCode, openTextDiffInVSCode } from "./ui/vscode-diff";
import { BinaryCompareModal } from "./ui/binary-compare-modal";
import { UnsyncedView } from "./ui/unsynced-view";
import type { UnsyncedBatchAction, UnsyncedPeerGroup, UnsyncedStrategy, UnsyncedViewItem } from "./ui/unsynced-view";
import { chooseStrategySide } from "./sync/unsynced-strategy";
import { SyncLogView } from "./ui/sync-log-view";
import { findLeafOfType, findLeavesOfType } from "../view-leaves";
import { SyncHistoryView } from "./ui/sync-history-view";
import { SyncScopeView } from "./ui/sync-scope-view";
import { archiveVaultFile } from "../trash-archive";
import { SyncHistoryService } from "./history/sync-history-service";
import { buildSyncScopeTree } from "./sync/scope-tree";
import { FileFilter, normalizeAllowedExtensions } from "./watcher/file-filter";
import { ExternalSyncService } from "./external/external-sync-service";
import { canUseNodeRuntime } from "./utils/runtime";
import { t } from "./i18n";
import { openRecoveryCenter, registerRecoveryCenter } from "./history/recovery-view";
import { EventLog } from "./diagnostics/event-log";
import { buildDiagnostics, diagnosticsFileName, DIAGNOSTICS_DIR } from "./diagnostics/export";
import { alertText, peerName } from "./diagnostics/health";
import { ensureDirectory } from "./utils/path-utils";
import { effectiveVaultId, isValidVaultId } from "./utils/vault-id";
import {
  configureLanStorage,
  describeLanStorageTarget,
  getLanStorageAdapter,
  getLanStorageVault,
  migrateLanStateBetween,
  resolveLanStorageTarget,
  validateLanStorageRoot,
} from "./storage";

function generateDeviceId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let id = "";
  for (let i = 0; i < 16; i++) {
    id += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return id;
}

function generateRandomPort(): number {
  // Random port in the IANA dynamic/private range to avoid same-machine vault conflicts.
  return (
    Math.floor(Math.random() * (WS_PORT_MAX - WS_PORT_MIN + 1)) + WS_PORT_MIN
  );
}

/** How long the notice of another device with this device's ID stays up. */
const DUPLICATE_NOTICE_MS = 60_000;

/**
 * Capacitor passes a whole binary write through its JSON bridge. On a phone a
 * single large Word/PPT becomes a base64 string big enough to exhaust the
 * native heap while `JSONTokener` builds it. Splitting the write into 2MB
 * pieces keeps each bridge message small; the file on disk is unchanged.
 */
const MOBILE_BINARY_CHUNK = 2 * 1024 * 1024;

function installChunkedBinaryWrites(adapter: {
  writeBinary?: (path: string, data: ArrayBuffer, options?: DataWriteOptions) => Promise<void>;
  appendBinary?: (path: string, data: ArrayBuffer, options?: DataWriteOptions) => Promise<void>;
  __chunkedBinaryWrites?: boolean;
}): void {
  if (!Platform.isMobile || adapter.__chunkedBinaryWrites) return;
  const writeBinary = adapter.writeBinary?.bind(adapter);
  const appendBinary = adapter.appendBinary?.bind(adapter);
  if (!writeBinary || !appendBinary) return;
  const chunked = async (path: string, data: ArrayBuffer, options?: DataWriteOptions): Promise<void> => {
    if (data.byteLength <= MOBILE_BINARY_CHUNK) return writeBinary(path, data, options);
    await writeBinary(path, data.slice(0, MOBILE_BINARY_CHUNK), options);
    for (let offset = MOBILE_BINARY_CHUNK; offset < data.byteLength; offset += MOBILE_BINARY_CHUNK) {
      const end = Math.min(offset + MOBILE_BINARY_CHUNK, data.byteLength);
      // The last piece carries the requested mtime.
      await appendBinary(path, data.slice(offset, end), end === data.byteLength ? options : undefined);
    }
  };
  try {
    Object.defineProperty(adapter, "writeBinary", { value: chunked, configurable: true, writable: true });
  } catch {
    adapter.writeBinary = chunked;
  }
  adapter.__chunkedBinaryWrites = true;
}

export default class LANSyncPlugin extends Plugin {
  settings: LANSyncSettings = DEFAULT_SETTINGS;
  private coordinator: SyncCoordinator | null = null;
  private statusBar: StatusBar | null = null;
  private backupService: ConflictBackupService | null = null;
  syncLogService: SyncLogService | null = null;
  private external: ExternalSyncService | null = null;
  private historyService: SyncHistoryService | null = null;
  /**
   * Last notice time per refused device and reason, so retries don't spam
   * notices. By device rather than address: the two connections between
   * two devices (one each way) come from different addresses.
   */
  private authNoticeAt = new Map<string, number>();
  /** Tells an open recovery center that the version store came or went. */
  private recoveryCenter: { storeChanged(): void } | null = null;
  /** Addresses the user was told cannot be reached, until they connect. */
  private unreachableNotified = new Set<string>();
  private startTimer: number | null = null;
  private restartTimer: number | null = null;
  private unloaded = false;
  /** 最近一次同步事件/状态变化，用于判断「此刻是否真的在同步」。 */
  private lastSyncActivityAt = 0;
  /** 虚拟树状态点用的轻量范围过滤器；设置变化后失效重建。 */
  private scopeFilterCache: FileFilter | null = null;

  async onload(): Promise<void> {
    // Sync state lives in the plugin's folder of the vault's config folder.
    setConfigDir(this.app.vault.configDir);
    installChunkedBinaryWrites(this.app.vault.adapter);
    await this.loadSettings();
    if (typeof this.settings.storageRoot !== "string") this.settings.storageRoot = "";

    // Move LAN sync's own state/config files to the per-vault storage root
    // (desktop default E:/HOME/Runtime/<vault name>) before any service
    // touches them. Existing vault-local files are migrated once.
    const storageTarget = configureLanStorage(this.app, this.settings, this.manifest.id);
    await migrateLanStateBetween(
      this.app,
      this.manifest.id,
      { mode: "vault", root: "", configured: "" },
      storageTarget,
    );
    const storageVault = getLanStorageVault(this.app.vault);
    await copyLegacyState(storageVault.adapter);

    // Ensure device has a unique ID
    if (!this.settings.deviceId) {
      this.settings.deviceId = generateDeviceId();
      await this.saveSettings();
    }

    // Default device name
    if (!this.settings.deviceName) {
      this.settings.deviceName = `Device-${this.settings.deviceId.slice(0, 6)}`;
      await this.saveSettings();
    }

    // Only devices that share this key can connect. Every install gets its
    // own random key; pairing copies it to the other devices.
    if (!this.settings.syncKey) {
      this.settings.syncKey = generateSyncKey();
      await this.saveSettings();
    }

    // Assign a random port on first install so multiple vaults on the same machine don't collide
    if (!this.settings.port) {
      this.settings.port = generateRandomPort();
      await this.saveSettings();
    }

    setDebugEnabled(this.settings.enableDebugLog);

    // Initialize services
    this.backupService = new ConflictBackupService(storageVault);
    this.syncLogService = new SyncLogService(
      storageVault,
      this.settings,
      this.backupService,
    );
    await this.syncLogService.loadFromDisk();
    this.external = new ExternalSyncService(storageVault, () => this.settings);
    this.historyService = new SyncHistoryService({
      vault: storageVault,
      external: this.external,
      versionStore: () => this.coordinator?.versionStore ?? null,
    });
    await this.historyService.loadFromDisk();
    await this.historyService.backfillFromLog(this.syncLogService.getEntries());
    this.syncLogService.onEntry((entry) => this.historyService?.record(entry));

    // Register view
    this.registerView(SYNC_VIEW_TYPE, (leaf: WorkspaceLeaf) => {
      return new SyncView(leaf, () => this.getSyncStatus(), {
        resolveHeld: async (id, choice) => {
          return (await this.coordinator?.resolveHeldDeletions(id, choice)) ?? false;
        },
        dismissAlert: (key) => this.coordinator?.health.dismiss(key),
        exportDiagnostics: () => this.exportDiagnostics(),
        openHistory: () => void this.activateSyncHistoryView(),
        openScope: () => void this.activateSyncScopeView(),
        pauseSync: () => this.pauseSync(),
        resumeSync: () => this.resumeSync(),
        openUnsynced: (peerId, path, tooLarge) =>
          this.openUnsyncedFile(peerId, path, tooLarge),
        openUnsyncedList: () => void this.activateUnsyncedView(),
        manualSync: async (onProgress) => {
          if (this.manual?.isRunning()) {
            new Notice(t("view.taskSyncBusy"));
            return;
          }
          await this.manualFullSync((percent, message) => {
            onProgress?.(message, Math.round(percent), 100);
          });
          new Notice(t("notice.manualDone"));
        },
        openTaskSync: () => this.openManualSyncPanel(),
      });
    });
    // A visible entry point: commands alone hid the panel from anyone who did
    // not already know its name.
    this.addRibbonIcon("radio-tower", t("ribbon.openPanel"), () => {
      void this.activateView();
    });

    // Register sync log view
    // Recovery center: old versions kept before sync changed a file.
    this.recoveryCenter = registerRecoveryCenter(this, () => this.coordinator?.versionStore ?? null);

    // Alerts about a file's failed step go once the file is written, or gone
    // (see HealthMonitor.notePathGone).
    const vault = this.app.vault;
    this.registerEvent(vault.on("create", (file: TAbstractFile) => this.coordinator?.health.notePathWritten(file.path)));
    this.registerEvent(vault.on("modify", (file: TAbstractFile) => this.coordinator?.health.notePathWritten(file.path)));
    this.registerEvent(vault.on("delete", (file: TAbstractFile) => this.coordinator?.health.notePathGone(file.path)));
    this.registerEvent(
      vault.on("rename", (_file: TAbstractFile, oldPath: string) => this.coordinator?.health.notePathGone(oldPath)),
    );

    this.registerView(SYNC_LOG_VIEW_TYPE, (leaf: WorkspaceLeaf) => new SyncLogView(leaf, this.syncLogService!));
    this.registerView(
      SYNC_HISTORY_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new SyncHistoryView(leaf, this.historyService!),
    );
    this.registerView(
      SYNC_SCOPE_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new SyncScopeView(leaf, () => this.getSyncScopeTree()),
    );
    this.registerView(
      SYNC_UNSYNCED_VIEW_TYPE,
      (leaf: WorkspaceLeaf) =>
        new UnsyncedView(
          leaf,
          () => this.getUnsyncedGroups(),
          {
            process: (item) =>
              this.openUnsyncedFile(item.peerId, item.path, {
                here: item.tooLargeHere === true,
                there: item.tooLargeThere === true,
              }),
            compare: (item) => this.compareUnsynced(item),
            open: (item) => this._openUnsyncedLocal(item.path),
            batch: (peerId, folder, action, items) =>
              this.batchUnsynced(peerId, folder, action, items),
            applyStrategy: (strategy, items, onProgress) =>
              this.applyUnsyncedStrategy(strategy, items, onProgress),
          },
        ),
    );

    // Status bar
    this.statusBar = new StatusBar(this, () => void this.activateView());

    // Settings tab
    this.addSettingTab(new LANSyncSettingTab(this.app, this));

    // Commands
    this.addCommand({
      id: "toggle-sync",
      name: t("cmd.toggle"),
      callback: async () => {
        this.settings.enabled = !this.settings.enabled;
        await this.saveSettings();
        if (this.settings.enabled) {
          await this.startSync();
        } else {
          await this.stopSync();
        }
      },
    });

    this.addCommand({
      id: "open-sync-panel",
      name: t("cmd.openPanel"),
      callback: () => this.activateView(),
    });

    this.addCommand({
      id: "open-sync-log",
      name: t("cmd.openLog"),
      callback: () => this.activateSyncLogView(),
    });

    this.addCommand({
      id: "open-sync-history",
      name: t("cmd.openHistory"),
      callback: () => this.activateSyncHistoryView(),
    });

    this.addCommand({
      id: "open-sync-scope",
      name: t("cmd.openScope"),
      callback: () => void this.activateSyncScopeView(),
    });

    this.addCommand({
      id: "open-unsynced",
      name: t("cmd.openUnsynced"),
      callback: () => void this.activateUnsyncedView(),
    });

    this.addCommand({
      id: "export-diagnostics",
      name: t("cmd.exportDiagnostics"),
      callback: () => void this.exportDiagnostics(),
    });

    this.addCommand({
      id: "add-device-by-address",
      name: t("cmd.addPeer"),
      callback: async () => {
        const input = await textInputDialog(
          this.app,
          t("pair.addTitle"),
          "192.168.1.20:53712",
          t("common.add"),
        );
        if (!input) return;
        if (await this.addManualPeer(input)) {
          new Notice(t("notice.peerAdded", { address: input }));
        } else {
          new Notice(t("notice.peerInvalid", { address: input }));
        }
      },
    });

    // Protocol handler: obsidian://lan-vault-sync?address=ip:port&key=...
    // Note: Obsidian overwrites params.action with the handler name ("lan-vault-sync"),
    // so we cannot use a custom action parameter — just check for address directly.
    this.registerObsidianProtocolHandler(PLUGIN_ID, async (params) => {
      await this.handleProtocolParams(params);
    });

    // A phone suspends the app in the background and its connections drop.
    // Reconnect as soon as it is back rather than waiting out the backoff.
    const reconnect = () => this.coordinator?.reconnectNow();
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") reconnect();
      // A phone may stop the app in the background without notice.
      else void this.coordinator?.persist();
    });
    this.registerDomEvent(window, "online", reconnect);
    // Obsidian waits for these before it closes; onunload is not waited for.
    this.registerEvent(
      this.app.workspace.on("quit", (tasks) => {
        tasks.add(async () => {
          await this.coordinator?.persist();
        });
      }),
    );

    // Auto-start if enabled
    if (this.settings.enabled && this.settings.paused !== true) {
      // Delay to let Obsidian finish loading
      // Cleared on unload, so disabling the plugin right after enabling it
      // does not leave a sync server running.
      // Wait for the layout: until then Obsidian reports every existing file
      // as newly created, which would be taken for local changes.
      this.app.workspace.onLayoutReady(() => {
        if (this.unloaded) return;
        this.startTimer = window.setTimeout(() => {
          this.startTimer = null;
          void this.startSync();
        }, 2000);
      });
    }
  }

  onunload(): void {
    void this.shutdown();
  }

  /** What onunload does; Obsidian does not wait for it. */
  private async shutdown(): Promise<void> {
    this.unloaded = true;
    setLogSink(null);
    if (this.restartTimer) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.startTimer) {
      window.clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    await this.stopSync();
    await this.syncLogService?.flush();
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<LANSyncSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
    this.settings.allowedExtensions = normalizeAllowedExtensions(
      this.settings.allowedExtensions,
    );
    this.scopeFilterCache = null;
    // A new install leaves out the config folder too, whatever it is named.
    if (!saved?.ignoredPaths) this.settings.ignoredPaths = [`${this.app.vault.configDir}/`, ...DEFAULT_SETTINGS.ignoredPaths];
    // Unused since 0.5: every conflict keeps both versions.
    delete (this.settings as unknown as Record<string, unknown>).conflictStrategy;
  }

  async saveSettings(): Promise<void> {
    this.scopeFilterCache = null;
    await this.saveData(this.settings);
    setDebugEnabled(this.settings.enableDebugLog);
  }

  /** Effective folder shown in settings (resolved default or configured). */
  getEffectiveStorageRoot(): string {
    return describeLanStorageTarget(
      resolveLanStorageTarget(this.app.vault, this.settings.storageRoot ?? ""),
    );
  }

  /**
   * Change where LAN sync keeps its own state/config files. Existing state
   * is migrated to the new location; the sync engine restarts if it was on.
   */
  async setStorageRoot(value: string): Promise<boolean> {
    const checked = validateLanStorageRoot(this.app, value);
    if (!checked.ok) {
      new Notice(checked.error, 8000);
      return false;
    }
    const next = checked.value;
    const current = this.settings.storageRoot ?? "";
    if (next === current) return true;

    const running = !!this.coordinator;
    if (running) await this.stopSync();
    await this.historyService?.flush();
    await this.syncLogService?.flush();

    const oldTarget = resolveLanStorageTarget(this.app.vault, current);
    this.settings.storageRoot = next;
    const newTarget = configureLanStorage(this.app, this.settings, this.manifest.id);
    await migrateLanStateBetween(this.app, this.manifest.id, oldTarget, newTarget);
    await this.saveSettings();
    if (running) await this.startSync();
    return true;
  }

  async addManualPeer(address: string): Promise<boolean> {
    const parsed = parsePeerAddress(address);
    if (!parsed) {
      return false;
    }
    const normalized = `${parsed.ip}:${parsed.port}`;

    if (!this.settings.manualPeers.includes(normalized)) {
      this.settings.manualPeers.push(normalized);
      await this.saveSettings();
    }

    try {
      this.coordinator?.addManualPeer(normalized);
      return true;
    } catch {
      return false;
    }
  }

  private async handleProtocolParams(
    params: Record<string, string>,
  ): Promise<void> {
    if (!params.address) return;
    const address = params.address.trim();
    if (!parsePeerAddress(address)) {
      new Notice(t("notice.peerAddFailed", { address }));
      return;
    }

    // Any web page or message can open an obsidian:// link, so nothing is
    // changed without the user's confirmation.
    const key = params.key ? params.key.trim() : "";
    // The vault the link's device syncs (plan 6.3); links from before 0.5
    // carry none.
    const vault = params.vault && isValidVaultId(params.vault.trim()) ? params.vault.trim() : "";
    const changesVault = !!vault && vault !== this.getVaultId();
    const changesKey =
      !!key && normalizeSyncKey(key) !== normalizeSyncKey(this.settings.syncKey);
    const lines = [t("pair.ask", { address })];
    if (changesKey) {
      lines.push(
        t("pair.keyChange"),
      );
    }
    lines.push(t("pair.onlyYours"));
    const ok = await confirmDialog(this.app, t("pair.title"), lines, t("pair.confirm"));
    if (!ok) return;

    if (changesVault) {
      this.settings.vaultId = vault;
      await this.saveSettings();
      if (!changesKey && this.coordinator) await this.startSync();
    }
    if (changesKey) {
      await this.setSyncKey(key);
    }
    const added = await this.addManualPeer(address);
    if (added) {
      new Notice(t("notice.peerAdded", { address }));
    } else {
      new Notice(t("notice.peerAddFailed", { address }));
    }
  }

  /** This vault's ID as peers know it (see utils/vault-id). */
  getVaultId(): string {
    return this.coordinator?.getVaultId() ?? effectiveVaultId(this.settings, this.app.vault.getName());
  }

  /**
   * A new device ID, for a device that shares its ID with another. The
   * record of files synced so far is cleared with it: it was made under the
   * old ID, and read under the new one it could take files for deleted.
   */
  async regenerateDeviceId(): Promise<void> {
    const running = !!this.coordinator;
    if (running) await this.stopSync();
    this.settings.deviceId = generateDeviceId();
    await this.saveSettings();
    const adapter = getLanStorageAdapter(this.app.vault);
    for (const f of [FILE_INDEX_FILE, `${FILE_INDEX_FILE}.bak`, `${FILE_INDEX_FILE}.tmp`]) {
      if (await adapter.exists(f).catch(() => false)) await adapter.remove(f).catch(() => undefined);
    }
    new Notice(t("notice.idRegenerated", { id: this.settings.deviceId }));
    if (running) await this.startSync();
  }

  /** Change the pairing key and reconnect with it. */
  async setSyncKey(key: string): Promise<boolean> {
    const trimmed = key.trim();
    if (normalizeSyncKey(trimmed).length < 8) return false;
    if (trimmed === this.settings.syncKey) return true;
    this.settings.syncKey = trimmed;
    await this.saveSettings();
    if (this.coordinator) {
      await this.startSync();
    }
    return true;
  }

  private notifyAuthFailure(failure: AuthFailure): void {
    const now = Date.now();
    const key = `${failure.reason}\n${failure.deviceId || failure.deviceName || failure.address}`;
    const last = this.authNoticeAt.get(key) ?? 0;
    if (now - last < 10 * 60_000) return;
    this.authNoticeAt.set(key, now);
    const name = failure.deviceName || failure.address;
    new Notice(
      failure.reason === "outdated"
        ? t("notice.peerOutdated", { name })
        : failure.reason === "newer"
          ? t("notice.peerNewer", { name })
          : failure.reason === "vault-mismatch"
            ? t("notice.peerOtherVault", { name })
            : t("notice.peerBadKey", { name }),
      10000,
    );
  }

  /** Files reported as impossible to sync, waiting to be told in one notice. */
  private unsyncable: Array<{ path: string; reason: string }> = [];
  private unsyncableTimer: number | null = null;

  /**
   * Tell the user about files that cannot be synced (each is reported once
   * per run), in one notice for those reported together: a folder of such
   * files is reported file by file.
   */
  private notifyUnsyncable(path: string, reason: string): void {
    this.unsyncable.push({ path, reason });
    if (this.unsyncableTimer) return;
    this.unsyncableTimer = window.setTimeout(() => {
      this.unsyncableTimer = null;
      const [first, ...rest] = this.unsyncable;
      this.unsyncable = [];
      if (!first || this.unloaded) return;
      const more = rest.length > 0
        ? t("notice.cannotSyncMore", { count: rest.length })
        : "";
      new Notice(t("notice.cannotSync", { path: first.path, reason: first.reason, more }), 15000);
    }, 1000);
  }

  async removeManualPeer(address: string): Promise<void> {
    const normalized = address.trim();
    const nextPeers = this.settings.manualPeers.filter(
      (peer) => peer !== normalized,
    );
    if (nextPeers.length === this.settings.manualPeers.length) {
      return;
    }

    this.settings.manualPeers = nextPeers;
    await this.saveSettings();
    this.coordinator?.removeManualPeer(normalized);
  }

  /**
   * Restart a running sync shortly after a setting it reads at start (device
   * name, port) changed. Waits for typing to stop, so each keystroke does not
   * reconnect.
   */
  restartSyncSoon(): void {
    if (this.restartTimer) window.clearTimeout(this.restartTimer);
    this.restartTimer = window.setTimeout(() => {
      this.restartTimer = null;
      if (this.coordinator && !this.unloaded) void this.startSync();
    }, 1500);
  }

  /** Apply an edited sync check interval to the running sync. */
  applySyncInterval(): void {
    this.coordinator?.setSyncInterval(this.settings.syncIntervalMs);
  }

  /** Push edited ignored paths to the running sync service. */
  applyIgnoredPaths(): void {
    this.coordinator?.updateIgnoredPaths(this.settings.ignoredPaths);
  }

  /** Push an edited send size limit to the running sync service. */
  applyMaxFileSize(): void {
    this.coordinator?.updateMaxFileSizeMB(this.settings.maxFileSizeMB ?? 0);
  }

  /** Push an edited file-type allow-list to the running sync service. */
  applyAllowedExtensions(): void {
    this.coordinator?.updateAllowedExtensions(this.settings.allowedExtensions);
  }

  /** Push an edited hotspot auto-switch toggle to the running sync service. */
  applyAutoNetworkSwitch(): void {
    this.coordinator?.applyAutoNetworkSwitch(this.settings.autoNetworkSwitch !== false);
  }

  /**
   * Whether a vault path belongs to this device's LAN sync scope. Used by the
   * virtual tree's status dots; it never reads file contents or hashes.
   */
  isPathInSyncScope(path: string, isFolder = false, size = 0): boolean {
    const normalized = path.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!normalized) return false;
    if (!this.scopeFilterCache) {
      this.scopeFilterCache = new FileFilter(
        this.settings.ignoredPaths,
        this.settings.syncFolder ?? "",
        this.settings.maxFileSizeMB ?? 0,
        [this.external?.getMobileMountPrefix() ?? ""].filter(Boolean),
        this.settings.allowedExtensions ?? [],
      );
    }
    return isFolder
      ? !this.scopeFilterCache.shouldIgnore(normalized)
      : !this.scopeFilterCache.shouldIgnoreFile(normalized, Math.max(0, size));
  }

  async startSync(): Promise<void> {
    if (this.settings.paused === true) {
      this.settings.paused = false;
      await this.saveSettings();
    }
    if (this.coordinator) {
      await this.stopSync();
    }

    this.coordinator = new SyncCoordinator(getLanStorageVault(this.app.vault), this.settings, {
      backupService: this.backupService!,
      syncLogService: this.syncLogService!,
      workspace: this.app.workspace,
      external: this.external ?? undefined,
      trash: (file) => archiveVaultFile(this.app, file, "局域网同步：对端删除"),
      onAutoSwitched: () => {
        void this.saveSettings();
      },
    });
    setLogSink(this.coordinator.eventLog);
    this.syncLogService?.setVersionStore(this.coordinator.versionStore);

    // A bulk deletion waits for the user: say so once per new batch.
    // The notice stays until those deletions are decided, then goes.
    let heldSeen = new Set<string>();
    const heldNotices: Array<{ ids: string[]; notice: Notice }> = [];
    const health = this.coordinator.health;
    this.coordinator.onHeldDeletionsChange((held) => {
      const fresh = held.filter((h) => !heldSeen.has(h.id));
      heldSeen = new Set(held.map((h) => h.id));
      // The panel's alert of a batch goes with the batch.
      health.keepHeld(heldSeen);
      for (let i = heldNotices.length - 1; i >= 0; i--) {
        if (heldNotices[i].ids.some((id) => heldSeen.has(id))) continue;
        heldNotices[i].notice.hide();
        heldNotices.splice(i, 1);
      }
      if (fresh.length > 0) {
        const count = fresh.reduce((n, h) => n + h.paths.length, 0);
        heldNotices.push({ ids: fresh.map((h) => h.id), notice: new Notice(t("notice.held", { count }), 0) });
      }
      for (const view of this.openSyncViews()) view.refresh();
    });

    this.coordinator.onStateChange(() => {
      this.lastSyncActivityAt = Date.now();
      this.showStatus();
    });

    // Two devices with one ID (settings copied with the vault) cannot sync
    // with each other: offer to give this one a new ID.
    this.coordinator.onDuplicateDevice((name) => {
      const text = t("notice.duplicateDevice", { name: name || "?" });
      // Shown for a minute: told again while the clash lasts (see
      // SyncCoordinator._reportDuplicateDevice), so a notice left from a
      // clash the other device already resolved does not linger.
      if (typeof createFragment !== "function") {
        new Notice(text, DUPLICATE_NOTICE_MS);
        return;
      }
      const notice = new Notice(
        createFragment((f) => {
          f.createDiv({ text });
          const btn = f.createEl("button", { text: t("set.regenerateId") });
          btn.onclick = () => {
            notice.hide();
            void this.regenerateDeviceId();
          };
        }),
        DUPLICATE_NOTICE_MS,
      );
    });

    // Alerts (plan 5.4): a notice at most once per kind per 10 minutes; the
    // sync panel lists them until they are gone. Held deletions have their
    // own notice above.
    this.coordinator.health.onAlert((a) => {
      if (a.kind === "bulk-held") return;
      new Notice(alertText(a), 10000);
    });
    let healthTimer: number | null = null;
    this.coordinator.health.onChange(() => {
      if (healthTimer) return;
      healthTimer = window.setTimeout(() => {
        healthTimer = null;
        this.showStatus();
      }, 500);
    });

    this.coordinator.onAuthFailed((failure) => this.notifyAuthFailure(failure));
    this.coordinator.onUnsyncableFile((path, reason) => this.notifyUnsyncable(path, reason));

    this.coordinator.onSyncEvent((msg: string, detail?: boolean) => {
      this.lastSyncActivityAt = Date.now();
      for (const view of this.openSyncViews()) view.addLog(msg, detail);
    });

    await this.coordinator.start();
    // A recovery center opened before sync started shows the store now.
    this.recoveryCenter?.storeChanged();
    const error = this.coordinator.getStartError();
    if (error) new Notice(t("notice.error", { error }), 15000);
  }

  async stopSync(): Promise<void> {
    if (this.coordinator) {
      await this.coordinator.stop();
      this.coordinator = null;
      this.recoveryCenter?.storeChanged();
    }
    await this.historyService?.flush();
    this.showStatus();
  }

  /** 面板「暂停同步」：停掉服务并记住暂停，重启 Obsidian 也不会自动恢复。 */
  async pauseSync(): Promise<void> {
    this.settings.paused = true;
    await this.saveSettings();
    await this.stopSync();
    this.showStatus();
  }

  /** 面板「继续同步 / 开始同步」：清除暂停并重新启动服务。 */
  async resumeSync(): Promise<void> {
    this.settings.paused = false;
    this.settings.enabled = true;
    await this.saveSettings();
    await this.startSync();
    this.showStatus();
  }

  /** 宿主屏幕常亮判断：是否正在握手/初次同步/近期有同步事件。 */
  isActivelySyncing(): boolean {
    if (!this.coordinator) return false;
    const state = this.coordinator.getState();
    if (state === "discovering" || state === "connecting" || state === "initial-sync") return true;
    return Date.now() - this.lastSyncActivityAt < 15_000;
  }

  /** The tree of files and folders the current settings let LAN Sync take. */
  async getSyncScopeTree(): Promise<SyncScopeTree> {
    return buildSyncScopeTree({
      vault: getLanStorageVault(this.app.vault),
      settings: this.settings,
      external: this.external,
    });
  }

  /** What the status bar and the sync view show, read from the running sync. */
  getSyncStatus(): SyncViewStatus {
    const coordinator = this.coordinator;
    return {
      state: coordinator?.getState() ?? "idle",
      running: coordinator !== null,
      paused: this.settings.paused === true,
      devices: coordinator?.getConnectedPeers() ?? [],
      discovered: coordinator?.getDiscoveredDevices() ?? [],
      lanDevices: coordinator?.getLanDevices() ?? [],
      localVaultId: this.settings.vaultId,
      unreachable: coordinator?.getUnreachablePeers() ?? [],
      held: coordinator?.getHeldDeletions() ?? [],
      health: coordinator?.health.peers() ?? [],
      alerts: coordinator?.health.alerts() ?? [],
      summary: coordinator
        ? coordinator.health.summary(coordinator.getConnectedPeers().map((d) => d.deviceId))
        : undefined,
    };
  }

  /** Files still unresolved, grouped by peer, for the resolution tab. */
  getUnsyncedGroups(): UnsyncedPeerGroup[] {
    const status = this.getSyncStatus();
    const groups: UnsyncedPeerGroup[] = [];
    for (const peer of status.health) {
      const paths =
        peer.unsynced.length > 0 ? peer.unsynced : (peer.differingPaths ?? []);
      if (paths.length === 0) continue;
      const tooLargeHere = new Set(peer.tooLargeHere);
      const tooLargeThere = new Set(peer.tooLargeThere);
      groups.push({
        id: peer.id,
        name: peerName(peer.name),
        items: paths.map((path) => ({
          path,
          peerId: peer.id,
          peerName: peerName(peer.name),
          tooLargeHere: tooLargeHere.has(path),
          tooLargeThere: tooLargeThere.has(path),
        })),
      });
    }
    return groups;
  }

  /**
   * Right-click send state for a vault path: whether realtime sync is running
   * and which connected devices can take this exact file or folder.
   */
  getLanSendState(path: string): LanSendState {
    return {
      running: this.coordinator !== null,
      targets: this.coordinator?.getSendTargets(path) ?? [],
    };
  }

  /** One-shot push of a file or folder to a connected device. */
  async sendPathToDevice(deviceId: string, path: string): Promise<LanSendResult> {
    if (!this.coordinator) {
      return {
        sentFiles: 0,
        sentFolders: 0,
        skipped: 0,
        skippedTooLarge: 0,
        error: "not-running",
      };
    }
    return this.coordinator.sendPathToPeer(deviceId, path);
  }

  /** Open the per-file workflow behind a path the health panel lists. */
  private async openUnsyncedFile(
    peerId: string,
    path: string,
    tooLarge?: { here: boolean; there: boolean },
  ): Promise<void> {
    const coordinator = this.coordinator;
    if (!coordinator) {
      new Notice(t("unsynced.notConnected", { peer: peerId }));
      return;
    }
    const status = this.getSyncStatus();
    const device = status.devices.find((item) => item.deviceId === peerId);
    const health = status.health?.find((item) => item.id === peerId);
    const name = device?.deviceName || health?.name || peerId;
    const local = await this._localFileState(path);
    const isText = coordinator.isTextSyncPath(path);
    const historyItem = this.historyService?.findLatest(path);

    const modal = new UnsyncedFileModal(this.app, {
      path,
      peerName: name,
      localExists: local.exists,
      localSize: local.size,
      localMtime: local.mtime,
      isText,
      tooLargeHere: tooLarge?.here,
      tooLargeThere: tooLarge?.there,
      canCompare: isText && !!historyItem,
      canOpenHistory: !!this.historyService,
      onRetry: async () =>
        this._unsyncedResult(
          await coordinator.retryUnsyncedPath(peerId, path),
          name,
        ),
      onPush: async () =>
        this._unsyncedResult(
          await coordinator.pushUnsyncedPath(peerId, path),
          name,
        ),
      onPull: async () =>
        this._unsyncedResult(
          await coordinator.pullUnsyncedPath(peerId, path),
          name,
        ),
      onKeepBoth: async () =>
        this._keepBothResult(await coordinator.keepBothUnsyncedPath(peerId, path), name),
      onCompare: async () => this._compareUnsyncedWithHistory(path),
      onOpen: () => this._openUnsyncedLocal(path),
      onOpenHistory: () => void this.activateSyncHistoryView(),
      onOpenSettings: () => this._openSyncSettings(),
    });
    modal.open();
  }

  /** Local existence, size and modified time, for the unsynced-file modal. */
  private async _localFileState(
    path: string,
  ): Promise<{ exists: boolean; size?: number; mtime?: number }> {
    if (this.external?.isExternal(path)) {
      const stat = await this.external.stat(path).catch(() => null);
      return stat ? { exists: true, size: stat.size, mtime: stat.mtime } : { exists: false };
    }
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile
      ? { exists: true, size: file.stat.size, mtime: file.stat.mtime }
      : { exists: false };
  }

  private _unsyncedResult(
    result: UnsyncedActionOutcome,
    peer: string,
  ): UnsyncedActionResult {
    switch (result) {
      case "sent":
        return { ok: true, message: t("unsynced.sent", { peer }) };
      case "requested":
        return { ok: true, message: t("unsynced.requested", { peer }) };
      case "missing-local":
        return { ok: false, message: t("unsynced.missingLocal") };
      case "text-existing":
        return { ok: false, message: t("unsynced.textExisting") };
      case "not-in-scope":
        return { ok: false, message: t("unsynced.notInScope") };
      case "not-connected":
        return { ok: false, message: t("unsynced.notConnected", { peer }) };
      case "failed":
        return { ok: false, message: t("unsynced.failedGeneric") };
    }
    return { ok: false, message: t("unsynced.failedGeneric") };
  }

  private _keepBothResult(result: KeepBothOutcome, peer: string): UnsyncedActionResult {
    if (result.kind === "kept-both") {
      return {
        ok: true,
        message: t("unsynced.keptBoth", {
          localPath: result.localPath,
          peerPath: result.peerPath,
          peer: result.peerName,
        }),
      };
    }
    return this._unsyncedResult(result.kind, peer);
  }

  /**
   * The newest history entry for this path is the closest thing to "the last
   * version both devices had"; open it beside the current file in VS Code.
   */
  private async _compareUnsyncedWithHistory(
    path: string,
  ): Promise<UnsyncedActionResult> {
    const history = this.historyService;
    const item = history?.findLatest(path);
    if (!history || !item) {
      return { ok: false, message: t("unsynced.noHistory") };
    }
    const before = item.beforePath ? history.absolutePath(item.beforePath) : null;
    const after = history.absolutePath(item.afterPath ?? item.path);
    const result = await openDiffInVSCode(before, after);
    if (result.ok) return { ok: true, message: t("unsynced.diffOpened") };
    const message =
      result.reason === "unsupported"
        ? t("history.vscodeUnsupported")
        : result.reason === "missing"
          ? t("history.vscodeMissing")
          : t("history.vscodeLaunchFailed");
    return { ok: false, message };
  }

  /**
   * Compare this device's copy against the peer's current copy. Text goes to
   * VS Code's diff; other types get a side-by-side preview. If the peer's bytes
   * cannot be fetched, fall back to the newest history entry.
   */
  private async compareUnsynced(item: UnsyncedViewItem): Promise<void> {
    const coordinator = this.coordinator;
    if (!coordinator) {
      new Notice(t("unsynced.noCoordinator"));
      return;
    }
    const remote = await coordinator.previewPeerFile(item.peerId, item.path);
    if (coordinator.isTextSyncPath(item.path)) {
      if (remote) {
        const local = await this._readLocalBytes(item.path);
        const localText = local ? new TextDecoder().decode(local) : "";
        const remoteText = new TextDecoder().decode(remote);
        const name = item.path.split("/").pop() ?? item.path;
        const result = await openTextDiffInVSCode(remoteText, localText, name);
        new Notice(
          result.ok
            ? t("unsynced.diffOpened")
            : t("unsynced.diffUnavailable"),
        );
        return;
      }
      const fallback = await this._compareUnsyncedWithHistory(item.path);
      new Notice(fallback.message);
      return;
    }
    const localState = await this._localFileState(item.path);
    const localBytes = await this._readLocalBytes(item.path);
    new BinaryCompareModal(this.app, {
      path: item.path,
      local: {
        label: t("compare.local"),
        bytes: localBytes,
        size: localState.size,
        mtime: localState.mtime,
        error: localBytes ? undefined : t("compare.unavailable"),
      },
      peer: {
        label: `${t("compare.peer")} · ${item.peerName}`,
        bytes: remote,
        size: remote?.byteLength,
        error: remote ? undefined : t("compare.unavailable"),
      },
    }).open();
  }

  /** Read a vault or external file as bytes, without creating a copy. */
  private async _readLocalBytes(path: string): Promise<Uint8Array | null> {
    if (this.external?.isExternal(path)) {
      const data = await this.external.read(path).catch(() => null);
      return data?.bytes ?? null;
    }
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;
    return this.app.vault.readBinary(file);
  }

  /**
   * Apply one action to every file under a folder. Pulling replaces local
   * files, so it confirms first; text notes are skipped because they merge
   * instead of being overwritten.
   */
  private async batchUnsynced(
    peerId: string,
    folderPath: string,
    action: UnsyncedBatchAction,
    items: UnsyncedViewItem[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<string> {
    const coordinator = this.coordinator;
    if (!coordinator) return t("unsynced.noCoordinator");
    if (items.length === 0) return t("unsyncedView.nothingToDo");
    const peer = items[0]?.peerName ?? peerId;
    const label = folderPath || t("unsyncedView.wholeVault");
    if (action === "pull") {
      const ok = await confirmDialog(
        this.app,
        t("unsyncedView.pullTitle"),
        [
          t("unsyncedView.pullConfirm", {
            count: items.length,
            folder: label,
            peer,
          }),
        ],
        t("unsyncedView.pullAction"),
      );
      if (!ok) return t("unsyncedView.cancelled");
    }
    if (action === "both") {
      const ok = await confirmDialog(
        this.app,
        t("unsyncedView.bothTitle"),
        [
          t("unsyncedView.bothConfirm", {
            count: items.length,
            folder: label,
            peer,
          }),
        ],
        t("unsyncedView.bothAction"),
      );
      if (!ok) return t("unsyncedView.cancelled");
    }

    let sent = 0;
    let requested = 0;
    let skipped = 0;
    let failed = 0;
    let kept = 0;
    let done = 0;
    const run = async (
      item: UnsyncedViewItem,
    ): Promise<"kept-both" | UnsyncedActionOutcome> => {
      if (action === "push") return coordinator.pushUnsyncedPath(peerId, item.path);
      if (action === "pull") return coordinator.pullUnsyncedPath(peerId, item.path);
      if (action === "both") {
        const result = await coordinator.keepBothUnsyncedPath(peerId, item.path);
        return result.kind;
      }
      return coordinator.retryUnsyncedPath(peerId, item.path);
    };

    const size = action === "both" ? 1 : action === "pull" ? 4 : 8;
    for (let start = 0; start < items.length; start += size) {
      const chunk = items.slice(start, start + size);
      const results = await Promise.all(
        chunk.map(async (item) => {
          try {
            return await run(item);
          } catch {
            return "failed" as const;
          }
        }),
      );
      for (const result of results) {
        if (result === "sent") sent += 1;
        else if (result === "requested") requested += 1;
        else if (result === "kept-both") kept += 1;
        else if (result === "text-existing" || result === "not-in-scope") skipped += 1;
        else failed += 1;
      }
      done += chunk.length;
      onProgress?.(done, items.length);
    }
    return t("unsyncedView.batchDone", {
      folder: label,
      peer,
      sent,
      requested,
      kept,
      skipped,
      failed,
    });
  }

  /**
   * Apply one overwrite rule to every file that still differs. Text notes
   * keep the normal merge path: a peer copy is not pulled over a local note.
   */
  private async applyUnsyncedStrategy(
    strategy: UnsyncedStrategy,
    items: UnsyncedViewItem[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<string> {
    const coordinator = this.coordinator;
    if (!coordinator) return t("unsynced.noCoordinator");
    if (items.length === 0) return t("unsyncedView.nothingToDo");
    const label = t(`unsyncedView.strategy.${strategy}`);
    const ok = await confirmDialog(
      this.app,
      t("unsyncedView.strategyTitle"),
      [
        t("unsyncedView.strategyConfirm", { strategy: label, count: items.length }),
        t("unsyncedView.strategyTextNote"),
      ],
      t("unsyncedView.strategyApply"),
    );
    if (!ok) return t("unsyncedView.cancelled");

    let localWins = 0;
    let peerWins = 0;
    let skipped = 0;
    let unknown = 0;
    let failed = 0;
    let done = 0;
    const run = async (item: UnsyncedViewItem): Promise<"local" | "peer" | "skip" | "unknown" | "failed"> => {
      try {
        const local = await this._localFileState(item.path);
        const remote = coordinator.peerFileRecord(item.peerId, item.path);
        if ((strategy === "newer" || strategy === "larger") && !remote.known) {
          return "unknown";
        }
        const peerState = {
          exists: remote.known ? !!remote.meta : true,
          size: remote.meta?.size,
          mtime: remote.meta?.mtime,
        };
        if (strategy === "peer" && remote.known && !remote.meta) return "skip";
        const side = chooseStrategySide(strategy, local, peerState);
        if (side === "skip" || side === "unknown") return side;
        // Pulling a note is a CRDT merge, not a replacement; leave it for the
        // normal merge path instead of claiming an overwrite.
        if (side === "peer" && coordinator.isTextSyncPath(item.path)) return "skip";
        const result =
          side === "local"
            ? await coordinator.pushUnsyncedPath(item.peerId, item.path)
            : await coordinator.pullUnsyncedPath(item.peerId, item.path);
        if (result === "sent") return "local";
        if (result === "requested") return "peer";
        if (result === "text-existing" || result === "not-in-scope") return "skip";
        return "failed";
      } catch {
        return "failed";
      }
    };

    for (let start = 0; start < items.length; start += 4) {
      const chunk = items.slice(start, start + 4);
      const results = await Promise.all(chunk.map(run));
      for (const result of results) {
        if (result === "local") localWins += 1;
        else if (result === "peer") peerWins += 1;
        else if (result === "unknown") unknown += 1;
        else if (result === "skip") skipped += 1;
        else failed += 1;
      }
      done += chunk.length;
      onProgress?.(done, items.length);
    }
    return t("unsyncedView.strategyDone", {
      local: localWins,
      peer: peerWins,
      skipped,
      unknown,
      failed,
    });
  }

  private _openUnsyncedLocal(path: string): void {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      void this.app.workspace.getLeaf(false).openFile(file);
      return;
    }
    if (this.external?.isExternal(path)) {
      const abs = this.external.absolutePath(path);
      try {
        const req = eval("require") as (name: string) => { shell?: { openPath(p: string): Promise<string> } };
        const electron = req("electron");
        if (abs && electron.shell) void electron.shell.openPath(abs);
      } catch {
        new Notice(t("history.fileMissing", { path }));
      }
    }
  }

  private _openSyncSettings(): void {
    const setting = (
      this.app as unknown as {
        setting?: { open(): void; openTabById(id: string): void };
      }
    ).setting;
    if (!setting) {
      new Notice(t("unsynced.openSettings"));
      return;
    }
    setting.open();
    setting.openTabById(this.manifest.id);
  }

  /**
   * Writes a diagnostics file (plan 5.2) into the vault's
   * .lan-vault-sync/diagnostics folder and copies it to the clipboard where
   * that works. The sync key is masked.
   */
  async exportDiagnostics(): Promise<string | null> {
    const adapter = getLanStorageAdapter(this.app.vault);
    const coordinator = this.coordinator;
    try {
      const log = await (coordinator?.eventLog ?? new EventLog(adapter)).readAll(5000);
      const status = this.getSyncStatus();
      const text = buildDiagnostics({
        pluginVersion: this.manifest.version,
        platform: Platform.isMobile ? (Platform.isIosApp ? "ios" : "android") : Platform.isMacOS ? "darwin" : Platform.isWin ? "win32" : Platform.isLinux ? "linux" : "desktop",
        settings: this.settings,
        state: status.state,
        peers: status.devices.map((d) => ({ deviceId: d.deviceId, deviceName: d.deviceName, ip: d.ip, port: d.port })),
        health: status.health ?? [],
        alerts: status.alerts ?? [],
        held: (status.held ?? []).map((h) => ({ id: h.id, kind: h.kind, count: h.paths.length, peer: h.peer })),
        history: coordinator?.versionStore ? await coordinator.versionStore.usage().catch(() => null) : null,
        tombstones: coordinator?.getTombstoneCount(),
        log,
      });
      const file = diagnosticsFileName();
      await ensureDirectory(adapter, DIAGNOSTICS_DIR);
      await adapter.write(file, text);
      let copied = false;
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        /* no clipboard: the file is enough */
      }
      new Notice(t(copied ? "notice.diagnosticsCopied" : "notice.diagnostics", { path: file }), 10000);
      return file;
    } catch (err) {
      new Notice(t("notice.error", { error: err instanceof Error ? err.message : String(err) }), 10000);
      return null;
    }
  }

  private showStatus(): void {
    const status = this.getSyncStatus();
    this.statusBar?.update(status.state, status.devices.length, status.unreachable, status.summary);
    for (const view of this.openSyncViews()) view.refresh();
    this.notifyUnreachable(status.unreachable);
  }

  /**
   * One notice per address and stretch of failures; the status bar and the
   * sync view show it for as long as it lasts. Phones have no status bar.
   */
  private notifyUnreachable(addresses: string[]): void {
    for (const address of this.unreachableNotified) {
      if (!addresses.includes(address)) this.unreachableNotified.delete(address);
    }
    const fresh = addresses.filter((address) => !this.unreachableNotified.has(address));
    if (fresh.length === 0) return;
    for (const address of fresh) this.unreachableNotified.add(address);
    new Notice(
      t("notice.unreachable", { addresses: fresh.join(", ") }) +
        // In testing this was a phone without local network permission:
        // every connection failed at once.
        (canUseNodeRuntime()
          ? ""
          : t("notice.localNetworkHint")),
      15000,
    );
  }

  async manualFullSync(
    onProgress: (percent: number, message: string) => void,
  ): Promise<void> {
    if (!this.coordinator) {
      onProgress(100, t("progress.not-running"));
      return;
    }
    await this.coordinator.manualFullSync(onProgress);
  }

  private async activateView(): Promise<void> {
    const { workspace } = this.app;

    let leaf = findLeafOfType(workspace, SYNC_VIEW_TYPE);
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (rightLeaf) {
        leaf = rightLeaf;
        await leaf.setViewState({ type: SYNC_VIEW_TYPE, active: true });
      }
    }

    if (leaf) {
      await workspace.revealLeaf(leaf);
    }
  }

  /** The sync panels open in the workspace. */
  private openSyncViews(): SyncView[] {
    return findLeavesOfType(this.app.workspace, SYNC_VIEW_TYPE)
      .map((leaf) => leaf.view)
      .filter((view): view is SyncView => view instanceof SyncView);
  }

  async activateSyncLogView(): Promise<void> {
    const { workspace } = this.app;

    let leaf = findLeafOfType(workspace, SYNC_LOG_VIEW_TYPE);
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (rightLeaf) {
        leaf = rightLeaf;
        await leaf.setViewState({ type: SYNC_LOG_VIEW_TYPE, active: true });
      }
    }

    if (leaf) {
      await workspace.revealLeaf(leaf);
    }
  }

  async activateRecoveryCenter(): Promise<void> {
    await openRecoveryCenter(this);
  }

  async activateSyncHistoryView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = findLeafOfType(workspace, SYNC_HISTORY_VIEW_TYPE);
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (rightLeaf) {
        leaf = rightLeaf;
        await leaf.setViewState({ type: SYNC_HISTORY_VIEW_TYPE, active: true });
      }
    }
    if (leaf) await workspace.revealLeaf(leaf);
  }

  async activateSyncScopeView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = findLeafOfType(workspace, SYNC_SCOPE_VIEW_TYPE);
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (rightLeaf) {
        leaf = rightLeaf;
        await leaf.setViewState({ type: SYNC_SCOPE_VIEW_TYPE, active: true });
      }
    }
    if (leaf) await workspace.revealLeaf(leaf);
  }

  /** The resolution tab opens in the main area, not the narrow side panel. */
  async activateUnsyncedView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = findLeafOfType(workspace, SYNC_UNSYNCED_VIEW_TYPE);
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: SYNC_UNSYNCED_VIEW_TYPE, active: true });
    }
    if (leaf) {
      await workspace.revealLeaf(leaf);
      if (leaf.view instanceof UnsyncedView) leaf.view.refresh();
    }
  }

  /** Overridden by the merged module to open the manual task panel. */
  openManualSyncPanel(): void {
    // Standalone upstream has no manual three-way engine.
  }
}
