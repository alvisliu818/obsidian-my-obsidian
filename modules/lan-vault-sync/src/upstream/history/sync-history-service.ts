/**
 * 局域网同步历史。
 *
 * 与「版本历史/恢复中心」分开：这里按一次同步的时间段分组，记录本设备在这次
 * 同步里新增、修改、删除了哪些文件，并把修改前/删除前的旧内容、修改后/新增
 * 后的新内容复制到专用归档目录，方便直接查看和做前后差异。
 *
 * 归档位置：
 *   库内文件  .obsidian/plugins/<插件>/history/archive/<会话>/<原目录>/
 *   库外文件  <库外根>/.lan-vault-sync-history/<会话>/<根内目录>/
 *
 * 归档目录以点开头，且库外扫描器会跳过 `.lan-vault-sync-history`，所以不会
 * 再被局域网同步发出去。每个设备各自保留自己的归档。
 */

import { TFile, type Vault } from "obsidian";
import type { ExternalSyncService } from "../external/external-sync-service";
import { archiveFileName, archiveStamp } from "../external/external-sync-service";
import type { VersionStore } from "./version-store";
import type {
  SyncHistoryItem,
  SyncHistoryOp,
  SyncHistorySession,
  SyncLogEntry,
} from "../types";
import {
  MAX_SYNC_HISTORY_SESSIONS,
  SYNC_HISTORY_ARCHIVE_DIR,
  SYNC_HISTORY_BACKFILL_FILE,
  SYNC_HISTORY_FILE_PATH,
  SYNC_HISTORY_SESSION_GAP_MS,
} from "../constants";
import { ensureParentDirectory } from "../utils/path-utils";
import { logger } from "../logger";

export interface SyncHistoryDeps {
  vault: Vault;
  external: ExternalSyncService;
  versionStore: () => VersionStore | null;
}

type Side = "before" | "after";

export class SyncHistoryService {
  private sessions: SyncHistorySession[] = [];
  private saveTimer: number | null = null;
  private onChangeCb: (() => void) | null = null;
  private sequence = 0;
  private sessionCounter = 0;
  /** Old sync-log entries were already folded into the history once. */
  private backfillDone = false;

  constructor(private readonly deps: SyncHistoryDeps) {}

  onChange(cb: () => void): void {
    this.onChangeCb = cb;
  }

  getSessions(): SyncHistorySession[] {
    return this.sessions;
  }

  /** The newest history entry for a path, or one of its earlier copies. */
  findLatest(path: string): SyncHistoryItem | undefined {
    for (const session of this.sessions) {
      for (let i = session.items.length - 1; i >= 0; i--) {
        const item = session.items[i];
        if (item.path === path || item.beforePath === path || item.afterPath === path) {
          return item;
        }
      }
    }
    return undefined;
  }

  /** A vault or external history path as a real path for desktop apps. */
  absolutePath(path: string): string | null {
    if (this.deps.external.isExternal(path)) {
      return this.deps.external.absolutePath(path);
    }
    const adapter = this.deps.vault.adapter as {
      getBasePath?: () => string;
      lanResolveAbsolute?: (p: string) => string | null;
    };
    const routed = adapter.lanResolveAbsolute?.(path);
    if (routed) return routed;
    const base = adapter.getBasePath?.();
    if (!base) return null;
    return `${base.replace(/[\\/]+$/, "")}/${path.replace(/^[/\\]+/, "")}`;
  }

  async loadFromDisk(): Promise<void> {
    const adapter = this.deps.vault.adapter;
    if (!adapter?.read) return;
    try {
      const raw = await adapter.read(SYNC_HISTORY_FILE_PATH);
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.sessions = parsed as SyncHistorySession[];
        this.sessions.sort((a, b) => b.startedAt - a.startedAt);
      }
    } catch {
      this.sessions = [];
    }
    try {
      this.backfillDone = await adapter.exists(SYNC_HISTORY_BACKFILL_FILE);
    } catch {
      this.backfillDone = false;
    }
  }

  /**
   * History arrived after the sync log had already recorded changes. Fold the
   * existing log in once, so a fresh install does not look as if nothing ever
   * synced. A history the user cleared stays cleared: the marker file survives
   * that and stops this from running again.
   */
  async backfillFromLog(entries: SyncLogEntry[]): Promise<void> {
    if (this.backfillDone) return;
    if (this.sessions.length === 0 && entries.length > 0) {
      const ordered = [...entries].sort((a, b) => a.timestamp - b.timestamp);
      for (const entry of ordered) {
        // Entries saved with a session ID already belong to a history that
        // was written before this history file was lost; do not repeat them.
        if (entry.historySessionId) continue;
        this.record(entry);
      }
    }
    await this._markBackfilled();
    await this.flush();
  }

  private async _markBackfilled(): Promise<void> {
    this.backfillDone = true;
    const adapter = this.deps.vault.adapter;
    if (!adapter?.write) return;
    try {
      await ensureParentDirectory(adapter, SYNC_HISTORY_BACKFILL_FILE);
      await adapter.write(SYNC_HISTORY_BACKFILL_FILE, "1");
    } catch (error) {
      logger.debug("Could not write the history backfill marker:", error);
    }
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.saveToDisk();
  }

  private async saveToDisk(): Promise<void> {
    const adapter = this.deps.vault.adapter;
    if (!adapter?.write) return;
    try {
      await ensureParentDirectory(adapter, SYNC_HISTORY_FILE_PATH);
      await adapter.write(SYNC_HISTORY_FILE_PATH, JSON.stringify(this.sessions));
    } catch (error) {
      logger.error("Failed to save LAN sync history:", error);
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.saveToDisk();
    }, 1200);
  }

  /** Called by SyncLogService for every entry; never blocks sync. */
  record(entry: SyncLogEntry): void {
    const op = this._opOf(entry);
    if (!op) return;
    const existingSession = this.sessions[0];
    const canJoin =
      existingSession &&
      entry.timestamp - existingSession.finishedAt <= SYNC_HISTORY_SESSION_GAP_MS;
    const session = canJoin
      ? existingSession
      : this._newSession(entry.timestamp, entry.deviceName);
    if (canJoin) {
      session.finishedAt = Math.max(session.finishedAt, entry.timestamp);
      if (!session.deviceName && entry.deviceName) session.deviceName = entry.deviceName;
    }
    entry.historySessionId = session.id;

    const item: SyncHistoryItem = {
      id: `${entry.id}-${++this.sequence}`,
      timestamp: entry.timestamp,
      path: entry.path,
      op,
      deviceName: entry.deviceName,
      isText: entry.details?.isText ?? this._guessText(entry.path),
      sizeBefore: undefined,
      sizeAfter: undefined,
      // Git-like behavior: only a real conflict keeps both versions in the
      // conflict folder. A fast-forward change is listed, but not archived.
      conflict: entry.details?.conflict === true,
    };
    session.items.push(item);
    this.sessions.sort((a, b) => b.startedAt - a.startedAt);
    this._trim();
    this.scheduleSave();
    this.onChangeCb?.();
    void this._materialize(session, item, entry).catch((error) => {
      logger.debug(`Could not archive history item ${entry.path}:`, error);
    });
  }

  private _newSession(startedAt: number, deviceName?: string): SyncHistorySession {
    const id = `${archiveStamp(startedAt)}-${++this.sessionCounter}`;
    const session: SyncHistorySession = {
      id,
      startedAt,
      finishedAt: startedAt,
      deviceName,
      items: [],
    };
    this.sessions.unshift(session);
    return session;
  }

  private _trim(): void {
    if (this.sessions.length <= MAX_SYNC_HISTORY_SESSIONS) return;
    this.sessions = this.sessions.slice(0, MAX_SYNC_HISTORY_SESSIONS);
  }

  private _opOf(entry: SyncLogEntry): SyncHistoryOp | null {
    if (entry.type === "conflict-backup") {
      // The visible conflict copy is itself the record of a text conflict;
      // ordinary backups (no conflict flag) are not history entries.
      return entry.details?.conflict === true ? "modified" : null;
    }
    if (entry.type === "remote-delete") return "deleted";
    if (entry.type === "remote-overwrite") return "modified";
    if (entry.type === "initial-sync-receive") return "added";
    if (entry.type === "local-send") {
      const op = entry.details?.op;
      if (op === "added" || op === "modified" || op === "deleted") return op;
      if (entry.details?.reason === "delete") return "deleted";
      // Older callers did not say whether a local send was a create or an
      // edit; it still belongs in the history as a modification.
      return "modified";
    }
    return null;
  }

  private _guessText(path: string): boolean {
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    return ["md", "txt", "markdown", "json", "yaml", "yml", "csv", "html", "css", "js", "ts", "py"].includes(ext);
  }

  private async _materialize(
    session: SyncHistorySession,
    item: SyncHistoryItem,
    entry: SyncLogEntry,
  ): Promise<void> {
    if (!item.conflict) {
      // Fast-forward: one side changed only, so there is nothing to weigh.
      // The history still lists it, but no file enters the conflict folder.
      if (item.op === "deleted") item.deleted = true;
      this.scheduleSave();
      this.onChangeCb?.();
      return;
    }
    if (item.op === "deleted" || item.op === "modified") {
      const before = await this._readBefore(entry, item.path);
      if (before) {
        item.beforePath = await this._writeArchive(session, item, "before", before);
        item.sizeBefore = before.byteLength;
      }
    }
    if (item.op === "added" || item.op === "modified") {
      const after = await this._readCurrent(item.path);
      if (after) {
        item.afterPath = await this._writeArchive(session, item, "after", after);
        item.sizeAfter = after.byteLength;
      }
    }
    // A delete/edit conflict keeps the local file, so only a settled
    // deletion marks the path as gone.
    if (item.op === "deleted" && !item.conflict) item.deleted = true;
    this.scheduleSave();
    this.onChangeCb?.();
  }

  private async _readBefore(entry: SyncLogEntry, path: string): Promise<Uint8Array | null> {
    const copy = entry.details?.conflictCopy;
    if (copy) {
      const bytes = await this._readCurrent(copy);
      if (bytes) return bytes;
    }
    const store = this.deps.versionStore();
    if (entry.snapshotId && store) {
      const bytes = await store.read(entry.snapshotId).catch(() => null);
      if (bytes) return bytes;
    }
    // Some local-send entries carry no snapshot. The newest kept version of
    // the same path is the best available "before" copy.
    if (!store) return null;
    const entries = await store.list({ path, limit: 1 }).catch(() => []);
    if (entries.length === 0) return null;
    return store.read(entries[0].hash).catch(() => null);
  }

  private async _readCurrent(path: string): Promise<Uint8Array | null> {
    const external = this.deps.external;
    if (external.isExternal(path)) {
      return (await external.read(path).catch(() => null))?.bytes ?? null;
    }
    const file = this.deps.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;
    return new Uint8Array(await this.deps.vault.readBinary(file));
  }

  private async _writeArchive(
    session: SyncHistorySession,
    item: SyncHistoryItem,
    side: Side,
    bytes: Uint8Array,
  ): Promise<string | undefined> {
    const label = side === "before"
      ? (item.op === "deleted" ? "deleted" : "modified-before")
      : (item.op === "added" ? "added" : "modified-after");
    const externalPath = this.deps.external.archivePath(item.path, session.id, label, item.timestamp);
    let archivePath = externalPath;
    if (!archivePath) {
      archivePath = `${SYNC_HISTORY_ARCHIVE_DIR}/${session.id}/${this._relativeDir(item.path)}${archiveFileName(item.path, label, item.timestamp)}`;
    }
    archivePath = await this._uniquePath(archivePath);
    try {
      if (this.deps.external.isExternal(archivePath)) {
        await this.deps.external.write(archivePath, bytes);
      } else {
        const adapter = this.deps.vault.adapter;
        await ensureParentDirectory(adapter, archivePath);
        await adapter.writeBinary(archivePath, toArrayBuffer(bytes));
      }
      return archivePath;
    } catch (error) {
      logger.debug(`Could not write history archive ${archivePath}:`, error);
      return undefined;
    }
  }

  private _relativeDir(path: string): string {
    const normalized = path.replace(/^_external\/[^/]+\//, "");
    const index = normalized.lastIndexOf("/");
    return index >= 0 ? `${normalized.slice(0, index)}/` : "";
  }

  private async _uniquePath(path: string): Promise<string> {
    if (!(await this._exists(path))) return path;
    const dot = path.lastIndexOf(".");
    const stem = dot > 0 ? path.slice(0, dot) : path;
    const ext = dot > 0 ? path.slice(dot) : "";
    for (let i = 2; i < 1000; i++) {
      const candidate = `${stem}-${i}${ext}`;
      if (!(await this._exists(candidate))) return candidate;
    }
    return `${stem}-${Date.now()}${ext}`;
  }

  private async _exists(path: string): Promise<boolean> {
    if (this.deps.external.isExternal(path)) {
      return this.deps.external.exists(path).catch(() => false);
    }
    try {
      return await this.deps.vault.adapter.exists(path);
    } catch {
      return false;
    }
  }

  async readSide(item: SyncHistoryItem, side: Side): Promise<Uint8Array | null> {
    const archive = side === "before" ? item.beforePath : item.afterPath;
    if (archive) {
      if (this.deps.external.isExternal(archive)) {
        return (await this.deps.external.read(archive).catch(() => null))?.bytes ?? null;
      }
      try {
        return new Uint8Array(await this.deps.vault.adapter.readBinary(archive));
      } catch {
        return null;
      }
    }
    if (side === "after") return this._readCurrent(item.path);
    return null;
  }

  async restore(item: SyncHistoryItem): Promise<boolean> {
    const bytes = await this.readSide(item, "before");
    if (!bytes) return false;
    try {
      if (this.deps.external.isExternal(item.path)) {
        await this.deps.external.write(item.path, bytes);
        return true;
      }
      const file = this.deps.vault.getAbstractFileByPath(item.path);
      if (file instanceof TFile) {
        await this.deps.vault.modifyBinary(file, toArrayBuffer(bytes));
      } else {
        await this.deps.vault.createBinary(item.path, toArrayBuffer(bytes));
      }
      return true;
    } catch (error) {
      logger.error(`Failed to restore history item ${item.path}:`, error);
      return false;
    }
  }

  async clear(): Promise<void> {
    this.sessions = [];
    await this._markBackfilled();
    this.scheduleSave();
    this.onChangeCb?.();
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
