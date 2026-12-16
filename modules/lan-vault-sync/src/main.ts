/**
 * LAN Vault Sync — merged module.
 *
 * The upstream real-time Yjs engine (senjanson/lan-vault-sync, MIT) owns the
 * sync panel, history, recovery center and transport. The manual three-way
 * engine from the earlier LAN sync work is mounted alongside it as an explicit
 * task panel for folder-to-folder runs; it keeps its own sidecar settings and
 * never touches the upstream CRDT state.
 */

import { Notice, Platform, getLanguage } from "obsidian";
import UpstreamPlugin from "./upstream/main";
import { SYNC_VIEW_TYPE } from "./upstream/constants";
import { LanSyncController, type LanSyncHost } from "./manual/controller";
import { LanSyncView, MANUAL_SYNC_VIEW_TYPE } from "./manual/ui";
import { LanManualSettingsStore } from "./manual/settings-store";
import {
  defaultLanSyncSettings,
  parseLanSyncSettings,
  type LanSyncSettings,
} from "./manual/types";
import { lanText } from "./manual/text";
import { findLeavesOfType } from "./view-leaves";
import { getLanStorageAdapter } from "./upstream/storage";

function hasLanSettings(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LanSyncSettings>;
  return (
    typeof candidate.serverEnabled === "boolean" ||
    typeof candidate.serverPort === "number" ||
    typeof candidate.serverToken === "string" ||
    Array.isArray(candidate.shares) ||
    Array.isArray(candidate.tasks)
  );
}

/** Runtime-only guard so the manual HTTP engine and EasySync's OneDrive
 *  executor never write the vault at the same time. */
function isEasySyncBusy(app: unknown): boolean {
  const plugins = (app as {
    plugins?: {
      plugins?: Record<
        string,
        {
          moduleInstance?: (id: string) => {
            syncExecutor?: { isRunning?: boolean };
            hasSideActionsInFlight?: boolean;
          } | null;
        }
      >;
    };
  }).plugins?.plugins;
  const host = plugins?.["obsidian-my-obsidian"];
  const easy = host?.moduleInstance?.("easy-sync");
  return (
    easy?.syncExecutor?.isRunning === true ||
    easy?.hasSideActionsInFlight === true
  );
}

export default class LanVaultSyncModule extends UpstreamPlugin {
  private manual: LanSyncController | null = null;
  private manualStore: LanManualSettingsStore | null = null;

  async onload(): Promise<void> {
    await super.onload();

    if (Platform.isMobileApp) {
      this.app.workspace.onLayoutReady(() => this.ensureMobileDrawerTab());
    }

    this.manualStore = new LanManualSettingsStore(
      this.app,
      this.manifest.id,
      undefined,
      getLanStorageAdapter(this.app.vault),
    );
    await this.migrateManualSettings();

    const language = detectLanguage();
    const t = lanText(language);
    const host: LanSyncHost = {
      app: this.app,
      manifest: this.manifest,
      isDesktop: Platform.isDesktopApp,
      isMobile: Platform.isMobileApp,
      language,
      dataAdapter: getLanStorageAdapter(this.app.vault),
      readSettings: async () => {
        const stored = await this.manualStore?.load();
        return stored ?? defaultLanSyncSettings();
      },
      writeSettings: async (settings) => {
        await this.manualStore?.save(settings);
      },
      notify: (message, duration) => new Notice(message, duration),
      // "watching" is the normal resting state: the engine listens but is not
      // exchanging state. Only the handshake/full-state phases count as busy,
      // otherwise the manual task panel could never run while realtime sync is
      // enabled (its default).
      isOneDriveBusy: () =>
        this.isRealtimeBusy() || isEasySyncBusy(this.app),
    };
    this.manual = new LanSyncController(host);
    this.registerView(MANUAL_SYNC_VIEW_TYPE, (leaf) =>
      new LanSyncView(leaf, this.manual!),
    );

    this.addRibbonIcon("list-checks", t.manualRibbon, () => {
      this.openManualSyncPanel();
    });
    this.addCommand({
      id: "open-manual-sync",
      name: t.manualCommand,
      callback: () => this.openManualSyncPanel(),
    });

    void this.manual.load().catch((error: unknown) => {
      new Notice(
        `${t.manualTitle}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  onunload(): void {
    this.manual?.dispose();
    this.manual = null;
    super.onunload();
  }

  override openManualSyncPanel(): void {
    this.manual?.openPanel();
  }

  /**
   * Mobile hides the side ribbon, so a registered view that is only reachable
   * through the command palette looks like a missing panel. Keep one LAN tab in
   * the left drawer so it appears in the drawer's tab list.
   */
  private ensureMobileDrawerTab(): void {
    if (!Platform.isMobileApp) return;
    const workspace = this.app.workspace;
    // Check every leaf, including tabs Obsidian restored in the background
    // but has not instantiated yet: getLeavesOfType misses those, so each
    // launch added another "LAN Sync" tab to the phone's sidebar.
    const leaves = findLeavesOfType(workspace, SYNC_VIEW_TYPE);
    if (leaves.some((leaf) => leaf.parent === workspace.leftSplit)) return;
    // Open somewhere else already (main area or the other sidebar): reuse that
    // panel rather than creating a second one with the same title.
    if (leaves.length > 0) return;
    const leaf = workspace.getLeftLeaf(true);
    if (!leaf) return;
    void leaf.setViewState({ type: SYNC_VIEW_TYPE, active: false });
  }

  /** Used by EasySync's start guard: only a manual task is a vault writer. */
  isRunning(): boolean {
    return this.manual?.isRunning() === true;
  }

  /** The upstream engine must not start while a manual task is writing. */
  override async startSync(): Promise<void> {
    if (this.manual?.isRunning()) {
      new Notice("手动三方同步正在进行，请等它结束后再启动实时同步");
      return;
    }
    await super.startSync();
  }

  private isRealtimeBusy(): boolean {
    const state = this.getSyncStatus().state;
    return (
      state === "discovering" ||
      state === "connecting" ||
      state === "initial-sync"
    );
  }

  /** One-time import from the earlier EasySync-embedded/manual module data. */
  private async migrateManualSettings(): Promise<void> {
    if (!this.manualStore) return;
    if (await this.manualStore.load()) return;
    try {
      const plugins = (this.app as unknown as {
        plugins?: {
          plugins?: Record<
            string,
            {
              loadData?: () => Promise<unknown>;
              moduleInstance?: (id: string) => unknown;
            }
          >;
        };
      }).plugins?.plugins;
      const whole = await plugins?.["obsidian-my-obsidian"]?.loadData?.();
      const modules = (whole as {
        modules?: Record<string, { data?: Record<string, unknown> }>;
      } | undefined)?.modules;
      const legacy =
        modules?.["easy-sync"]?.data?.lanSync ??
        modules?.["lan-sync"]?.data ??
        null;
      if (hasLanSettings(legacy)) {
        await this.manualStore.save(parseLanSyncSettings(legacy));
      }
    } catch {
      // A missing/old host data file just means no migration.
    }
  }
}

function detectLanguage(): string {
  try {
    return getLanguage();
  } catch {
    return "en";
  }
}
