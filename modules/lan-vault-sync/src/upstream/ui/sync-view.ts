import { ItemView, Notice, WorkspaceLeaf } from 'obsidian';
import { SYNC_VIEW_TYPE } from '../constants';
import { SyncState, DeviceInfo } from '../types';
import { canUseNodeRuntime } from '../utils/runtime';
import { t, formatTime, formatWhen } from '../i18n';
import type { HeldDeletion } from '../sync/delete-breaker';
import type { Alert, HealthSummary, PeerHealth } from '../diagnostics/health';
import { alertText, peerName } from '../diagnostics/health';
import { buildDeviceRows, type LanDeviceRow } from './device-list';

export interface SyncViewStatus {
  state: SyncState;
  /** Sync service is running (not paused). */
  running: boolean;
  /** The user paused it from the panel; resume starts it again. */
  paused: boolean;
  /** Devices connected now. */
  devices: DeviceInfo[];
  /** Same-vault devices heard on the LAN, connected or not. */
  discovered: DeviceInfo[];
  /** Every device heard on the LAN, including other vaults. */
  lanDevices: DeviceInfo[];
  /** The vault these lists belong to; marks other-vault devices. */
  localVaultId: string;
  /** Addresses added by hand that cannot be reached; still retried. */
  unreachable: string[];
  /** Deletions held until the user confirms them. */
  held?: HeldDeletion[];
  /** How each peer's files compared at the last exchange. */
  health?: PeerHealth[];
  alerts?: Alert[];
  summary?: HealthSummary;
}

export interface SyncViewActions {
  /** False when the group no longer waits (it was already answered). */
  resolveHeld(id: string, choice: 'delete' | 'keep'): Promise<boolean | void>;
  dismissAlert?(key: string): void;
  exportDiagnostics?(): Promise<unknown>;
  openHistory?(): void;
  openScope?(): void;
  /** Stop the running service and remember the pause (OneDrive-style). */
  pauseSync?(): Promise<void>;
  /** Start it again after a pause, or when it is stopped. */
  resumeSync?(): Promise<void>;
  /** Open the per-file workflow for one path that is still different. */
  openUnsynced?(peerId: string, path: string, tooLarge?: { here: boolean; there: boolean }): Promise<void>;
  /** Open the tab that lists every file still to resolve, with a folder tree. */
  openUnsyncedList?(): void;
  /** Run one explicit full sync pass and report progress to the panel. */
  manualSync?(onProgress?: (message: string, completed: number, total: number) => void): Promise<void>;
  /** Open the task-based LAN sync panel. */
  openTaskSync?(): void;
}

/** How long new log lines wait to be shown, so that they are drawn together. */
const RENDER_DELAY_MS = 250;

export class SyncView extends ItemView {
  private logs: Array<{ text: string; detail: boolean }> = [];
  private renderTimer: number | null = null;
  /** Detailed log mode shows per-file lines; normal mode hides them. */
  private detailed = false;
  /** How many of a peer's unsynced files are listed; the rest wait behind a button. */
  private healthShown = new Map<string, number>();
  private manualBusy = false;
  private manualProgress: { completed: number; total: number } | null = null;

  /**
   * The status is read when the view renders rather than kept from events:
   * a view opened while sync runs has missed every event before it.
   */
  constructor(
    leaf: WorkspaceLeaf,
    private getStatus: () => SyncViewStatus,
    private actions?: SyncViewActions,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return SYNC_VIEW_TYPE;
  }

  getDisplayText(): string {
    return 'LAN Sync';
  }

  getIcon(): string {
    return 'refresh-cw';
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  /** Show the current status. */
  refresh(): void {
    this.render();
  }

  addLog(message: string, detail = false): void {
    const timestamp = formatTime(Date.now());
    this.logs.unshift({ text: `[${timestamp}] ${message}`, detail });
    // Detailed mode can hold more lines; the normal view still shows the last 20.
    if (this.logs.length > 200) this.logs.pop();
    // A bulk change logs an event per file; the view is drawn again at most
    // a few times a second, not once for each.
    if (this.renderTimer) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      this.render();
    }, RENDER_DELAY_MS);
  }

  private render(): void {
    const container = this.containerEl.children[1];
    if (!container) return;
    container.empty();
    const {
      state,
      running = true,
      paused = false,
      devices,
      discovered = [],
      lanDevices = [],
      localVaultId = '',
      unreachable,
      held = [],
      health = [],
      alerts = [],
      summary,
    } = this.getStatus();

    // Status section
    const statusSection = container.createDiv({ cls: 'lan-sync-section' });
    const statusHead = statusSection.createDiv({ cls: 'lan-sync-section-head' });
    statusHead.createEl('h4', { text: t('view.status') });
    if (this.actions?.pauseSync || this.actions?.resumeSync) {
      const button = statusHead.createEl('button', {
        text: running ? t('view.pauseSync') : paused ? t('view.resumeSync') : t('view.startSync'),
        cls: 'lan-sync-section-action',
      });
      button.onclick = () => {
        button.disabled = true;
        const action = running
          ? this.actions?.pauseSync?.()
          : this.actions?.resumeSync?.();
        void Promise.resolve(action).finally(() => this.render());
      };
    }
    if (this.actions?.openScope) {
      const scopeBtn = statusHead.createEl('button', {
        text: t('scope.open'),
        cls: 'lan-sync-section-action',
      });
      scopeBtn.addEventListener('click', () => this.actions?.openScope?.());
    }
    if (this.actions?.manualSync) {
      const syncBtn = statusHead.createEl('button', {
        text: this.manualBusy ? t('view.syncing') : t('view.syncNow'),
        cls: 'lan-sync-section-action',
      });
      syncBtn.disabled = this.manualBusy;
      syncBtn.addEventListener('click', () => {
        if (this.manualBusy) return;
        this.manualBusy = true;
        this.manualProgress = null;
        this.render();
        void this.actions?.manualSync?.((message, completed, total) => {
          this.manualProgress = total > 0 ? { completed, total } : null;
          if (message) this.addLog(message, true);
          this.refresh();
        }).finally(() => {
          this.manualBusy = false;
          this.manualProgress = null;
          this.render();
        });
      });
    }
    if (this.actions?.openTaskSync) {
      const taskBtn = statusHead.createEl('button', {
        text: t('view.taskSync'),
        cls: 'lan-sync-section-action',
      });
      taskBtn.addEventListener('click', () => this.actions?.openTaskSync?.());
    }
    if (this.actions?.openHistory) {
      const historyBtn = statusHead.createEl('button', {
        text: t('history.title'),
        cls: 'lan-sync-section-action',
      });
      historyBtn.addEventListener('click', () => this.actions?.openHistory?.());
    }
    const statusBadge = statusSection.createDiv({ cls: 'lan-sync-status-badge' });
    const statusInfo = this._statusInfo(state, running, paused, devices, summary);
    statusBadge.createSpan({ text: statusInfo.text, cls: `lan-sync-state-${statusInfo.cls}` });
    if (statusInfo.detail) {
      statusSection.createEl('p', { text: statusInfo.detail, cls: 'lan-sync-muted' });
    }
    if (this.manualBusy) {
      statusSection.createEl('p', { text: t('view.syncing'), cls: 'lan-sync-muted' });
      const progress = statusSection.createDiv({ cls: 'lan-sync-manual-progress' });
      const bar = progress.createDiv({ cls: 'lan-sync-manual-progress-bar' });
      if (this.manualProgress && this.manualProgress.total > 0) {
        bar.style.width = `${Math.round((this.manualProgress.completed / this.manualProgress.total) * 100)}%`;
      }
    }
    for (const address of unreachable) {
      statusSection.createEl('p', {
        text: t('view.cannotReach', { address }),
        cls: 'lan-sync-state-error',
      });
    }
    if (unreachable.length > 0 && !canUseNodeRuntime()) {
      statusSection.createEl('p', {
        text: t('view.localNetworkHint'),
        cls: 'lan-sync-muted',
      });
    }

    if (held.length > 0) this._renderHeld(container as HTMLElement, held);

    // Same-vault devices: what this device can pair and sync with.
    const sameVaultRows = buildDeviceRows(discovered, devices, localVaultId);
    const sameSection = container.createDiv({ cls: 'lan-sync-section' });
    sameSection.createEl('h4', { text: t('view.sameVaultDevices', { count: sameVaultRows.length }) });
    if (sameVaultRows.length === 0) {
      sameSection.createEl('p', { text: t('view.noSameVaultDevices'), cls: 'lan-sync-muted' });
    } else {
      this._renderDeviceRows(sameSection, sameVaultRows, false);
    }

    // Every device heard on the LAN, including other vaults. Other-vault
    // devices are display-only: discovery never connects to them.
    const lanRows = buildDeviceRows(lanDevices, devices, localVaultId);
    const lanSection = container.createDiv({ cls: 'lan-sync-section' });
    lanSection.createEl('h4', { text: t('view.lanDevices', { count: lanRows.length }) });
    if (lanRows.length === 0) {
      lanSection.createEl('p', { text: t('view.noLanDevices'), cls: 'lan-sync-muted' });
    } else {
      this._renderDeviceRows(lanSection, lanRows, true);
    }

    this._renderHealth(container as HTMLElement, devices, health, alerts);

    // Logs section: normal mode is a summary; the button switches to the
    // most detailed log (per-file send/receive/difference lines included).
    const logsSection = container.createDiv({ cls: 'lan-sync-section' });
    const logsHead = logsSection.createDiv({ cls: 'lan-sync-section-head' });
    logsHead.createEl('h4', { text: t('view.events') });
    const detailBtn = logsHead.createEl('button', {
      text: this.detailed ? t('view.eventsSimple') : t('view.eventsDetailed'),
      cls: 'lan-sync-section-action',
    });
    detailBtn.onclick = () => {
      this.detailed = !this.detailed;
      this.render();
    };
    const logContainer = logsSection.createDiv({ cls: 'lan-sync-logs' });

    const shown = this.detailed ? this.logs : this.logs.filter((entry) => !entry.detail);
    if (shown.length === 0) {
      logContainer.createEl('p', { text: t('view.noEvents'), cls: 'lan-sync-muted' });
    } else {
      for (const entry of shown.slice(0, this.detailed ? 200 : 20)) {
        logContainer.createDiv({
          text: entry.text,
          cls: entry.detail ? 'lan-sync-log-entry is-detailed' : 'lan-sync-log-entry',
        });
      }
    }
  }

  /** One row per device: name and address, then its state badges. */
  private _renderDeviceRows(container: HTMLElement, rows: LanDeviceRow[], showVault: boolean): void {
    const list = container.createEl('ul', { cls: 'lan-sync-device-list' });
    for (const row of rows) {
      const item = list.createEl('li', { cls: 'lan-sync-device-row' });
      const main = item.createDiv({ cls: 'lan-sync-device-main' });
      main.createSpan({ text: row.deviceName || row.deviceId, cls: 'lan-sync-device-name' });
      if (row.address) main.createSpan({ text: row.address, cls: 'lan-sync-device-addr' });

      const badges = item.createDiv({ cls: 'lan-sync-device-badges' });
      badges.createSpan({
        text: row.connected ? t('view.deviceConnected') : t('view.deviceWaiting'),
        cls: `lan-sync-device-badge ${row.connected ? 'is-connected' : 'is-pending'}`,
      });
      if (showVault) {
        badges.createSpan({
          text: row.sameVault ? t('view.sameVaultBadge') : t('view.otherVaultBadge'),
          cls: `lan-sync-device-badge ${row.sameVault ? 'is-same-vault' : 'is-other-vault'}`,
        });
      }
      if (row.manual) {
        badges.createSpan({ text: t('view.deviceManual'), cls: 'lan-sync-device-badge is-manual' });
      }
    }
  }

  /** Plan 5.3/5.4: per-peer comparison and the alerts still standing. */
  private _renderHealth(container: HTMLElement, devices: DeviceInfo[], health: PeerHealth[], alerts: Alert[]): void {
    const section = container.createDiv({ cls: 'lan-sync-section' });
    const head = section.createDiv({ cls: 'lan-sync-section-head' });
    head.createEl('h4', { text: t('health.title') });
    if (this.actions?.openUnsyncedList) {
      const all = head.createEl('button', {
        text: t('health.openUnsyncedTab'),
        cls: 'lan-sync-section-action',
      });
      all.onclick = () => this.actions?.openUnsyncedList?.();
    }
    const connected = new Set(devices.map((d) => d.deviceId));
    // A device that is away stays listed as disconnected, with when its
    // files last all matched (see HealthMonitor.forgetPeerAfterMs), without
    // its old comparison. Connected devices first.
    const away = (p: PeerHealth) => !connected.has(p.id) || p.connected === false;
    const shown = health
      .filter((p) => p.lastExchange !== undefined || p.connected === false)
      .sort((a, b) => Number(away(a)) - Number(away(b)));
    if (shown.length === 0) {
      section.createEl('p', { text: t('health.noPeers'), cls: 'lan-sync-muted' });
    } else {
      const list = section.createEl('ul', { cls: 'lan-sync-device-list' });
      for (const p of shown) {
        const name = devices.find((d) => d.deviceId === p.id)?.deviceName || peerName(p.name ?? p.id);
        if (away(p)) {
          const text = p.lastConsistent !== undefined
            ? t('health.disconnected', { name, time: formatWhen(p.lastConsistent) })
            : t('health.disconnectedNever', { name });
          list.createEl('li', { text, cls: 'lan-sync-muted' });
          continue;
        }
        const time = formatWhen(p.lastExchange!);
        const parts = [
          p.unsynced.length > 0
            ? t('health.differing', { name, count: p.unsynced.length, time })
            : p.differing > 0
              ? t('health.pending', { name, time })
              : t('health.consistent', { name, time }),
        ];
        // The connection is limited to one folder (this side's or the peer's).
        if (p.only) parts.push(t('health.only', { folder: p.only }));
        // Apart by design: one side does not take files that large.
        const here = p.tooLargeHere ?? [];
        const there = p.tooLargeThere ?? [];
        if (here.length > 0) parts.push(t('health.tooLargeHere', { count: here.length }));
        if (there.length > 0) parts.push(t('health.tooLargeThere', { count: there.length, name }));
        if (p.waiting > 0) parts.push(t('health.waiting', { count: p.waiting }));
        if (p.clockOffsetMs !== undefined && Math.abs(p.clockOffsetMs) > 30000) {
          parts.push(t('health.clock', { secs: Math.round(Math.abs(p.clockOffsetMs) / 1000) }));
        }
        const item = list.createEl('li', { text: parts.join(' · ') });
        if (p.unsynced.length > 0) {
          item.addClass('lan-sync-state-error');
          const files = item.createEl('ul', { cls: 'lan-sync-unsynced-list' });
          const shownCount = Math.max(5, this.healthShown.get(p.id) ?? 5);
          for (const path of p.unsynced.slice(0, shownCount)) {
            const row = files.createEl('li', { cls: 'lan-sync-unsynced-row' });
            row.createSpan({ text: path, cls: 'lan-sync-unsynced-path' });
            if (this.actions?.openUnsynced) {
              const resolve = row.createEl('button', {
                text: t('health.process'),
                cls: 'lan-sync-section-action lan-sync-unsynced-action',
              });
              resolve.onclick = () =>
                void this.actions?.openUnsynced?.(p.id, path, {
                  here: (p.tooLargeHere ?? []).includes(path),
                  there: (p.tooLargeThere ?? []).includes(path),
                });
            }
          }
          if (shownCount < p.unsynced.length) {
            const more = item.createEl('button', {
              text: t('health.showMore', {
                count: Math.min(50, p.unsynced.length - shownCount),
                shown: shownCount,
                total: p.unsynced.length,
              }),
              cls: 'lan-sync-section-action lan-sync-unsynced-more',
            });
            more.onclick = () => {
              this.healthShown.set(p.id, shownCount + 50);
              this.render();
            };
          }
        }
        if (here.length + there.length > 0) {
          const files = item.createEl('ul', { cls: 'lan-sync-muted' });
          for (const f of [...here, ...there].slice(0, 5)) files.createEl('li', { text: f });
        }
      }
    }
    if (alerts.length > 0) {
      section.createEl('h5', { text: t('health.alerts') });
      for (const a of alerts) {
        const row = section.createDiv({ cls: 'lan-sync-alert' });
        const time = formatWhen(a.last);
        row.createSpan({
          text: `${time} ${alertText(a)}${a.count > 1 ? ` (×${a.count})` : ''}`,
          cls: 'lan-sync-state-error',
        });
        if (this.actions?.dismissAlert) {
          const btn = row.createEl('button', { text: t('health.dismiss') });
          btn.onclick = () => {
            this.actions?.dismissAlert?.(a.key);
            this.render();
          };
        }
      }
    }
    if (this.actions?.exportDiagnostics) {
      const btn = section.createEl('button', { text: t('health.export') });
      btn.onclick = () => void this.actions?.exportDiagnostics?.();
    }
  }

  private _renderHeld(container: HTMLElement, held: HeldDeletion[]): void {
    const section = container.createDiv({ cls: 'lan-sync-section' });
    section.createEl('h4', { text: t('view.held', { count: held.length }) });
    for (const h of held) {
      const box = section.createDiv({ cls: 'lan-sync-held' });
      box.createEl('p', {
        text: h.kind === 'inferred'
          ? t('view.heldInferred', { count: h.paths.length })
          : t('view.heldIncoming', { count: h.paths.length, peer: peerName(h.peer ?? h.deviceId) }),
        cls: 'lan-sync-state-error',
      });
      const list = box.createEl('ul');
      for (const p of h.paths.slice(0, 5)) list.createEl('li', { text: p });
      if (h.paths.length > 5) list.createEl('li', { text: t('view.heldMore', { count: h.paths.length - 5 }) });
      const row = box.createDiv({ cls: 'lan-sync-held-actions' });
      // Keeping, the safe answer, comes first.
      const keep = row.createEl('button', { text: t('view.heldKeep'), cls: 'mod-cta' });
      const del = row.createEl('button', { text: t('view.heldDelete'), cls: 'mod-warning' });
      const act = (choice: 'delete' | 'keep') => async () => {
        del.disabled = true;
        keep.disabled = true;
        const done = await this.actions?.resolveHeld(h.id, choice);
        if (done === false) new Notice(t('view.heldGone'));
        this.render();
      };
      del.onclick = act('delete');
      keep.onclick = act('keep');
    }
  }

  /**
   * The engine's `watching` state only means "connected and waiting"; it does
   * not say whether the last file-list exchange matched. Use the health
   * summary so the badge reads 已同步 / 未同步 instead of a permanent 同步中.
   */
  private _statusInfo(
    state: SyncState,
    running: boolean,
    paused: boolean,
    devices: DeviceInfo[],
    summary?: HealthSummary,
  ): { text: string; cls: 'idle' | 'watching' | 'error'; detail?: string } {
    if (!running) {
      return paused
        ? { text: t('state.paused'), cls: 'idle' }
        : { text: t('state.idle'), cls: 'idle' };
    }
    if (state !== 'watching') {
      return {
        text: this._stateLabel(state),
        cls: state === 'error' ? 'error' : 'watching',
      };
    }
    if (devices.length === 0) {
      return { text: t('state.waitingForPeer'), cls: 'idle', detail: t('view.syncWaitingDetail') };
    }
    if (summary && summary.unsynced > 0) {
      return {
        text: t('state.unsynced', { count: summary.unsynced }),
        cls: 'error',
        detail: t('view.syncUnsyncedDetail', { count: summary.unsynced }),
      };
    }
    if (summary && summary.consistent === devices.length && summary.since) {
      return {
        text: t('state.synced'),
        cls: 'watching',
        detail: t('view.syncChecked', { time: formatWhen(summary.since) }),
      };
    }
    return { text: t('state.checking'), cls: 'watching' };
  }

  private _stateLabel(state: SyncState): string {
    switch (state) {
      case 'idle': return t('state.idle');
      case 'discovering': return t('state.discovering');
      case 'connecting': return t('state.connecting');
      case 'initial-sync': return t('state.initial-sync');
      case 'watching': return t('state.watching');
      case 'error': return t('state.error');
    }
  }
}
