/**
 * LAN sync data model.
 *
 * This is deliberately separate from EasySync's OneDrive state: a LAN task
 * has its own id, its own baseline scope and its own persisted baseline map.
 * Nothing here is read by the OneDrive planner/executor.
 */

export const LAN_SYNC_DATA_KEY = "lanSync";
export const LAN_SYNC_BASELINE_FILE = "lan-sync-baseline.json";
export const LAN_SYNC_DEFAULT_PORT = 39277;
export const LAN_SYNC_DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;

export type LanDirection = "both" | "push" | "pull";

export interface LanShare {
  id: string;
  name: string;
  /** Vault-relative folder, "" = vault root. */
  root: string;
}

export interface LanTask {
  id: string;
  name: string;
  /** Vault-relative folder, "" = vault root. */
  localRoot: string;
  /** e.g. http://192.168.1.10:39277 */
  remoteUrl: string;
  remoteToken: string;
  /** Root id returned by the remote /ping endpoint. */
  remoteRootId: string;
  direction: LanDirection;
  /** One regex per line, matched against the relative path. */
  includeRules: string;
  /** One regex per line; exclude wins over include. */
  excludeRules: string;
  maxFileBytes?: number;
  lastSyncTs?: number;
}

export interface LanSyncSettings {
  version: 1;
  serverEnabled: boolean;
  serverPort: number;
  serverToken: string;
  shares: LanShare[];
  tasks: LanTask[];
}

export interface LanFileMeta {
  size: number;
  mtimeMs: number;
}

export interface LanBaselineEntry {
  size: number;
  localMtime: number;
  remoteSize: number;
  remoteMtime: number;
}

export type LanPlanKind =
  | "push"
  | "pull"
  | "deleteRemote"
  | "remoteDeleted"
  | "conflict"
  | "skip";

export interface LanPlanItem {
  path: string;
  kind: LanPlanKind;
  size?: number;
  remoteSize?: number;
  reason?: string;
}

export interface LanSyncReport {
  pushed: string[];
  pulled: string[];
  deletedRemote: string[];
  remoteDeleted: string[];
  conflicts: string[];
  conflictCopies: string[];
  skipped: string[];
  plan: LanPlanItem[];
  cancelled?: boolean;
}

export interface LanRemoteRoot {
  id: string;
  name: string;
  chunked?: boolean;
}

export interface LanPingResult {
  device: string;
  roots: LanRemoteRoot[];
}

export function emptyLanSyncReport(): LanSyncReport {
  return {
    pushed: [],
    pulled: [],
    deletedRemote: [],
    remoteDeleted: [],
    conflicts: [],
    conflictCopies: [],
    skipped: [],
    plan: [],
  };
}

export function defaultLanSyncSettings(): LanSyncSettings {
  return {
    version: 1,
    serverEnabled: false,
    serverPort: LAN_SYNC_DEFAULT_PORT,
    serverToken: "",
    shares: [],
    tasks: [],
  };
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asDirection(value: unknown): LanDirection {
  return value === "push" || value === "pull" ? value : "both";
}

/** Tolerant parser for data written by older builds or hand-edited JSON. */
export function parseLanSyncSettings(raw: unknown): LanSyncSettings {
  const base = defaultLanSyncSettings();
  if (!raw || typeof raw !== "object") return base;
  const source = raw as Record<string, unknown>;
  const shares: LanShare[] = [];
  if (Array.isArray(source.shares)) {
    for (const item of source.shares) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const id = asString(record.id).trim();
      const root = asString(record.root).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      if (!id) continue;
      shares.push({ id, name: asString(record.name, id), root });
    }
  }
  const tasks: LanTask[] = [];
  if (Array.isArray(source.tasks)) {
    for (const item of source.tasks) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const id = asString(record.id).trim();
      const remoteUrl = asString(record.remoteUrl).trim();
      const remoteRootId = asString(record.remoteRootId).trim();
      if (!id || !remoteUrl || !remoteRootId) continue;
      tasks.push({
        id,
        name: asString(record.name, id),
        localRoot: asString(record.localRoot).replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""),
        remoteUrl,
        remoteToken: asString(record.remoteToken),
        remoteRootId,
        direction: asDirection(record.direction),
        includeRules: asString(record.includeRules),
        excludeRules: asString(record.excludeRules),
        ...(typeof record.maxFileBytes === "number" && record.maxFileBytes > 0
          ? { maxFileBytes: record.maxFileBytes }
          : {}),
        ...(typeof record.lastSyncTs === "number" ? { lastSyncTs: record.lastSyncTs } : {}),
      });
    }
  }
  return {
    version: 1,
    serverEnabled: source.serverEnabled === true,
    serverPort: Math.max(1, Math.min(65535, Math.floor(asNumber(source.serverPort, base.serverPort)))),
    serverToken: asString(source.serverToken),
    shares,
    tasks,
  };
}

export function cloneLanSyncSettings(settings: LanSyncSettings): LanSyncSettings {
  return JSON.parse(JSON.stringify(settings)) as LanSyncSettings;
}
