/**
 * LAN sync data model.
 *
 * This is deliberately separate from EasySync's OneDrive state: a LAN task
 * has its own id, its own baseline scope and its own persisted baseline map.
 * Nothing here is read by the OneDrive planner/executor.
 */

export const LAN_SYNC_DATA_KEY = "lanSync";
export const LAN_SYNC_BASELINE_FILE = "lan-sync-baseline.json";
export const LAN_SYNC_RUNS_FILE = "lan-sync-runs.json";
export const LAN_SYNC_DEFAULT_PORT = 39277;
export const LAN_SYNC_DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;
export const LAN_SYNC_MAX_RUNS_PER_TASK = 100;

export type LanDirection = "both" | "push" | "pull";

/**
 * What to do when both sides changed since the last agreed baseline.
 *
 * `keepLocal` and `keepRemote` keep the losing version as a conflict copy;
 * `keepBoth` leaves both originals alone and writes a labelled copy on each
 * side; `skip` writes nothing and leaves the item for a later run.
 * `newer` / `larger` pick the winning side from the file metadata, matching
 * the SiYuan panel's "newer wins / larger wins" bulk strategy.
 */
export type LanConflictPolicy =
  | "keepLocal"
  | "keepRemote"
  | "keepBoth"
  | "skip"
  | "newer"
  | "larger";

/** One plan item's explicit override (SiYuan-style per-item choice). */
export type LanPlanChoice = LanConflictPolicy | "deleteLocal";

export type LanRunTrigger = "manual" | "auto" | "resume" | "live";
export type LanRunOutcome = "success" | "paused" | "cancelled" | "failed";

export interface LanRunItem {
  kind: LanPlanKind;
  path: string;
  size?: number;
  remoteSize?: number;
  reason?: string;
}

export interface LanRunCounts {
  pushed: number;
  pulled: number;
  deletedRemote: number;
  remoteDeleted: number;
  deletedLocal: number;
  conflicts: number;
  conflictCopies: number;
  skipped: number;
}

/** One actual run (preview is never recorded). */
export interface LanRunRecord {
  id: string;
  taskId: string;
  taskName: string;
  trigger: LanRunTrigger;
  outcome: LanRunOutcome;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  counts: LanRunCounts;
  items: LanRunItem[];
  /** 结构化跳过明细（老记录可能没有，用 skipped 字符串反解）。 */
  skippedDetail?: import("./skip-reason").LanSkipDetail[];
  error?: string;
}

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
  /** Minutes between automatic runs; 0/undefined turns the scheduler off. */
  autoMinutes?: number;
  /** 实时同步：监听本端库事件并轮询对端 revision，变化后增量同步。 */
  liveSync?: boolean;
  /** Encrypt request bodies and responses with the token-derived AES-GCM key. */
  encryptTransport?: boolean;
  /** Conflict handling for this task; defaults to keeping the local version. */
  conflictPolicy?: LanConflictPolicy;
  lastSyncTs?: number;
  /** When the scheduler last started a run (successful or not). */
  lastAutoSyncTs?: number;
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
  | "deleteLocal"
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
  deletedLocal: string[];
  conflicts: string[];
  conflictCopies: string[];
  skipped: string[];
  /** 每个跳过路径一条（去重后），原因分类与展示都用它。 */
  skippedDetail: import("./skip-reason").LanSkipDetail[];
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
    deletedLocal: [],
    conflicts: [],
    conflictCopies: [],
    skipped: [],
    skippedDetail: [],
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

function asConflictPolicy(value: unknown): LanConflictPolicy {
  return value === "keepRemote"
    || value === "keepBoth"
    || value === "skip"
    || value === "newer"
    || value === "larger"
    ? value
    : "keepLocal";
}

function asAutoMinutes(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 0;
  return Math.max(0, Math.min(24 * 60, n));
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
        autoMinutes: asAutoMinutes(record.autoMinutes),
        liveSync: record.liveSync === true,
        encryptTransport: record.encryptTransport === true,
        conflictPolicy: asConflictPolicy(record.conflictPolicy),
        ...(typeof record.maxFileBytes === "number" && record.maxFileBytes > 0
          ? { maxFileBytes: record.maxFileBytes }
          : {}),
        ...(typeof record.lastSyncTs === "number" ? { lastSyncTs: record.lastSyncTs } : {}),
        ...(typeof record.lastAutoSyncTs === "number"
          ? { lastAutoSyncTs: record.lastAutoSyncTs }
          : {}),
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

export function emptyRunCounts(): LanRunCounts {
  return {
    pushed: 0,
    pulled: 0,
    deletedRemote: 0,
    remoteDeleted: 0,
    deletedLocal: 0,
    conflicts: 0,
    conflictCopies: 0,
    skipped: 0,
  };
}

/** A task is due when its interval elapsed since the last run it started. */
export function isLanTaskDue(task: LanTask, now = Date.now()): boolean {
  const minutes = asAutoMinutes(task.autoMinutes);
  if (minutes <= 0) return false;
  const last = Math.max(task.lastAutoSyncTs ?? 0, task.lastSyncTs ?? 0);
  return last <= 0 || now - last >= minutes * 60_000;
}
