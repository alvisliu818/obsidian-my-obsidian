/**
 * Per-task three-way baseline stored outside data.json.
 *
 * The baseline can grow to tens of thousands of entries; keeping it in the
 * plugin settings blob would rewrite the whole EasySync state on every file.
 * It lives next to the plugin data instead, with a small scope guard so a
 * changed local/remote root never reuses a stale baseline.
 */

import type { DataAdapter } from "obsidian";
import { normalizePath } from "obsidian";
import { LAN_SYNC_BASELINE_FILE, type LanBaselineEntry } from "./types";

export interface LanBaselineScope {
  localRoot: string;
  remoteIdentity: string;
}

interface LanBaselineDocument {
  version: 1;
  scopes: Record<string, LanBaselineScope>;
  tasks: Record<string, Record<string, LanBaselineEntry>>;
}

function emptyDocument(): LanBaselineDocument {
  return { version: 1, scopes: {}, tasks: {} };
}

export class LanBaselineStore {
  private readonly adapter: DataAdapter;
  private readonly path: string;
  private document: LanBaselineDocument = emptyDocument();
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;

  constructor(adapter: DataAdapter, configDir: string, pluginId: string) {
    this.adapter = adapter;
    this.path = normalizePath(
      `${configDir}/plugins/${pluginId}/${LAN_SYNC_BASELINE_FILE}`,
    );
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loadPromise ??= this.loadOnce();
    await this.loadPromise;
  }

  get(taskId: string): Record<string, LanBaselineEntry> {
    return this.document.tasks[taskId] ?? {};
  }

  setEntry(taskId: string, rel: string, entry: LanBaselineEntry): void {
    const task = (this.document.tasks[taskId] ??= {});
    task[rel] = entry;
    this.dirty = true;
    this.scheduleSave();
  }

  deleteEntry(taskId: string, rel: string): void {
    const task = this.document.tasks[taskId];
    if (!task || !(rel in task)) return;
    delete task[rel];
    this.dirty = true;
    this.scheduleSave();
  }

  /** Returns false and clears the task baseline when its scope changed. */
  ensureScope(taskId: string, scope: LanBaselineScope): boolean {
    const previous = this.document.scopes[taskId];
    if (
      previous
      && (previous.localRoot !== scope.localRoot
        || previous.remoteIdentity !== scope.remoteIdentity)
    ) {
      delete this.document.tasks[taskId];
      this.document.scopes[taskId] = scope;
      this.dirty = true;
      this.scheduleSave();
      return false;
    }
    if (!previous) {
      this.document.scopes[taskId] = scope;
      this.dirty = true;
      this.scheduleSave();
    }
    return true;
  }

  reset(taskId: string): void {
    delete this.document.tasks[taskId];
    delete this.document.scopes[taskId];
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
      // Fall back to a direct write if rename is unavailable on the adapter.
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
    }, 800);
  }

  private async loadOnce(): Promise<void> {
    this.loaded = true;
    try {
      if (!(await this.adapter.exists(this.path))) return;
      const raw = await this.adapter.read(this.path);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (parsed && typeof parsed === "object") {
        const source = parsed as Partial<LanBaselineDocument>;
        this.document = sanitizeDocument(source);
      }
    } catch {
      this.document = emptyDocument();
    }
  }
}

function sanitizeDocument(source: Partial<LanBaselineDocument>): LanBaselineDocument {
  const document = emptyDocument();
  if (source.scopes && typeof source.scopes === "object") {
    for (const [taskId, scope] of Object.entries(source.scopes)) {
      if (!scope || typeof scope !== "object") continue;
      const value = scope as Partial<LanBaselineScope>;
      if (typeof value.localRoot !== "string" || typeof value.remoteIdentity !== "string") continue;
      document.scopes[taskId] = {
        localRoot: value.localRoot,
        remoteIdentity: value.remoteIdentity,
      };
    }
  }
  if (source.tasks && typeof source.tasks === "object") {
    for (const [taskId, entries] of Object.entries(source.tasks)) {
      if (!entries || typeof entries !== "object") continue;
      const task: Record<string, LanBaselineEntry> = {};
      for (const [rel, entry] of Object.entries(entries)) {
        if (!entry || typeof entry !== "object") continue;
        const value = entry as Partial<LanBaselineEntry>;
        if (
          typeof value.size !== "number"
          || typeof value.localMtime !== "number"
          || typeof value.remoteSize !== "number"
          || typeof value.remoteMtime !== "number"
        ) {
          continue;
        }
        task[rel] = {
          size: value.size,
          localMtime: value.localMtime,
          remoteSize: value.remoteSize,
          remoteMtime: value.remoteMtime,
        };
      }
      document.tasks[taskId] = task;
    }
  }
  return document;
}
