/**
 * Per-task run history for the manual three-way LAN sync.
 *
 * A record is written for every real run, including paused/cancelled/failed
 * ones. Preview scans are never recorded. The newest 100 runs of each task are
 * kept; the file lives next to the baseline so it does not inflate data.json.
 */

import type { DataAdapter } from "obsidian";
import {
  LAN_SYNC_MAX_RUNS_PER_TASK,
  LAN_SYNC_RUNS_FILE,
  type LanRunCounts,
  type LanRunItem,
  type LanRunOutcome,
  type LanRunRecord,
  type LanRunTrigger,
} from "./types";

interface LanRunHistoryDocument {
  version: 1;
  tasks: Record<string, LanRunRecord[]>;
}

function emptyDocument(): LanRunHistoryDocument {
  return { version: 1, tasks: {} };
}

export class LanRunHistoryStore {
  private readonly adapter: DataAdapter;
  private readonly path: string;
  private document: LanRunHistoryDocument = emptyDocument();
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;

  constructor(adapter: DataAdapter, configDir: string, pluginId: string) {
    this.adapter = adapter;
    const dir = configDir.replace(/\\/g, "/").replace(/\/+$/, "");
    this.path = `${dir}/plugins/${pluginId}/${LAN_SYNC_RUNS_FILE}`;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loadPromise ??= this.loadOnce();
    await this.loadPromise;
  }

  get(taskId: string): LanRunRecord[] {
    return [...(this.document.tasks[taskId] ?? [])];
  }

  getLatest(taskId: string): LanRunRecord | undefined {
    return this.document.tasks[taskId]?.[0];
  }

  append(record: LanRunRecord): void {
    const list = (this.document.tasks[record.taskId] ??= []);
    list.unshift(record);
    if (list.length > LAN_SYNC_MAX_RUNS_PER_TASK) {
      list.length = LAN_SYNC_MAX_RUNS_PER_TASK;
    }
    this.dirty = true;
    this.scheduleSave();
  }

  clear(taskId?: string): void {
    if (taskId) delete this.document.tasks[taskId];
    else this.document.tasks = {};
    this.dirty = true;
    this.scheduleSave();
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    const body = JSON.stringify(this.document);
    const temp = `${this.path}.tmp`;
    try {
      await this.adapter.write(temp, body);
      await this.adapter.rename(temp, this.path);
    } catch {
      try {
        await this.adapter.write(this.path, body);
      } catch (error) {
        this.dirty = true;
        throw error;
      }
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush().catch(() => undefined);
    }, 500);
  }

  private async loadOnce(): Promise<void> {
    this.loaded = true;
    try {
      if (!(await this.adapter.exists(this.path))) return;
      const raw = await this.adapter.read(this.path);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      this.document = sanitizeDocument(parsed);
    } catch {
      this.document = emptyDocument();
    }
  }
}

function sanitizeDocument(raw: unknown): LanRunHistoryDocument {
  const document = emptyDocument();
  if (!raw || typeof raw !== "object") return document;
  const source = raw as { tasks?: unknown };
  if (!source.tasks || typeof source.tasks !== "object") return document;
  for (const [taskId, value] of Object.entries(source.tasks as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue;
    const runs: LanRunRecord[] = [];
    for (const item of value) {
      const record = sanitizeRecord(item, taskId);
      if (record) runs.push(record);
    }
    runs.sort((a, b) => b.startedAt - a.startedAt);
    document.tasks[taskId] = runs.slice(0, LAN_SYNC_MAX_RUNS_PER_TASK);
  }
  return document;
}

function sanitizeRecord(raw: unknown, taskId: string): LanRunRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== "string" || typeof value.startedAt !== "number") return null;
  const startedAt = value.startedAt;
  const finishedAt = typeof value.finishedAt === "number" ? value.finishedAt : startedAt;
  return {
    id: value.id,
    taskId,
    taskName: typeof value.taskName === "string" ? value.taskName : "",
    trigger: asTrigger(value.trigger),
    outcome: asOutcome(value.outcome),
    startedAt,
    finishedAt,
    durationMs:
      typeof value.durationMs === "number" && value.durationMs >= 0
        ? value.durationMs
        : Math.max(0, finishedAt - startedAt),
    counts: asCounts(value.counts),
    items: asItems(value.items),
    ...(Array.isArray(value.skippedDetail) ? { skippedDetail: asSkipDetails(value.skippedDetail) } : {}),
    ...(typeof value.error === "string" && value.error ? { error: value.error } : {}),
  };
}

function asSkipDetails(value: unknown[]): Array<{ rel: string; reason: string }> {
  const out: Array<{ rel: string; reason: string }> = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as { rel?: unknown; reason?: unknown };
    const rel = typeof item.rel === "string" ? item.rel : "";
    if (!rel) continue;
    out.push({ rel, reason: typeof item.reason === "string" ? item.reason : "" });
  }
  return out;
}

function asTrigger(value: unknown): LanRunTrigger {
  return value === "auto" || value === "resume" || value === "live" ? value : "manual";
}

function asOutcome(value: unknown): LanRunOutcome {
  return value === "paused" || value === "cancelled" || value === "failed"
    ? value
    : "success";
}

function numberField(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function asCounts(value: unknown): LanRunCounts {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    pushed: numberField(source.pushed),
    pulled: numberField(source.pulled),
    deletedRemote: numberField(source.deletedRemote),
    remoteDeleted: numberField(source.remoteDeleted),
    deletedLocal: numberField(source.deletedLocal),
    conflicts: numberField(source.conflicts),
    conflictCopies: numberField(source.conflictCopies),
    skipped: numberField(source.skipped),
  };
}

function asItems(value: unknown): LanRunItem[] {
  if (!Array.isArray(value)) return [];
  const items: LanRunItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.path !== "string") continue;
    items.push({
      kind: asKind(item.kind),
      path: item.path,
      ...(typeof item.size === "number" ? { size: item.size } : {}),
      ...(typeof item.remoteSize === "number" ? { remoteSize: item.remoteSize } : {}),
      ...(typeof item.reason === "string" && item.reason ? { reason: item.reason } : {}),
    });
  }
  return items;
}

function asKind(value: unknown): LanRunItem["kind"] {
  return value === "push"
    || value === "pull"
    || value === "deleteRemote"
    || value === "remoteDeleted"
    || value === "deleteLocal"
    || value === "conflict"
    ? value
    : "skip";
}