/**
 * Local vault access for LAN sync.
 *
 * Uses Obsidian's DataAdapter, so the same code runs on desktop and mobile.
 * Only vault-relative folders are supported; external absolute paths are
 * intentionally out of scope for the first LAN release.
 */

import { normalizePath, type App, type DataAdapter, type TFile } from "obsidian";
import { arrayBufferToBase64, base64ToArrayBuffer } from "./bytes";
import { isPathInsideRoot, relativeToRoot } from "./paths";
import type { LanFileMeta } from "./types";

export interface LanLocalFs {
  scan(root: string, allow: (rel: string) => boolean): Promise<Record<string, LanFileMeta>>;
  read(root: string, rel: string): Promise<{ dataBase64: string; size: number }>;
  write(root: string, rel: string, dataBase64: string, mtimeMs: number): Promise<void>;
  stat(root: string, rel: string): Promise<LanFileMeta | null>;
  remove(root: string, rel: string): Promise<void>;
  exists(root: string, rel: string): Promise<boolean>;
}

export class ObsidianLanLocalFs implements LanLocalFs {
  private readonly app: App;
  private readonly adapter: DataAdapter;

  constructor(app: App) {
    this.app = app;
    this.adapter = app.vault.adapter;
  }

  async scan(
    root: string,
    allow: (rel: string) => boolean,
  ): Promise<Record<string, LanFileMeta>> {
    const out: Record<string, LanFileMeta> = {};
    for (const file of this.app.vault.getFiles()) {
      const path = normalizePath(file.path);
      if (!isPathInsideRoot(path, root)) continue;
      const rel = relativeToRoot(path, root);
      if (!rel) continue;
      if (!allow(rel)) continue;
      out[rel] = this.metaOf(file);
    }
    return out;
  }

  async read(root: string, rel: string): Promise<{ dataBase64: string; size: number }> {
    const buffer = await this.adapter.readBinary(this.fullPath(root, rel));
    return {
      dataBase64: arrayBufferToBase64(buffer),
      size: buffer.byteLength,
    };
  }

  async write(root: string, rel: string, dataBase64: string, _mtimeMs: number): Promise<void> {
    const full = this.fullPath(root, rel);
    await this.ensureParent(full);
    await this.adapter.writeBinary(full, base64ToArrayBuffer(dataBase64));
  }

  async stat(root: string, rel: string): Promise<LanFileMeta | null> {
    try {
      const stat = await this.adapter.stat(this.fullPath(root, rel));
      if (!stat || stat.type !== "file") return null;
      return { size: stat.size, mtimeMs: stat.mtime };
    } catch {
      return null;
    }
  }

  async remove(root: string, rel: string): Promise<void> {
    await this.adapter.remove(this.fullPath(root, rel));
  }

  async exists(root: string, rel: string): Promise<boolean> {
    try {
      return (await this.adapter.stat(this.fullPath(root, rel))) !== null;
    } catch {
      return false;
    }
  }

  private metaOf(file: TFile): LanFileMeta {
    return {
      size: file.stat.size,
      mtimeMs: file.stat.mtime,
    };
  }

  private fullPath(root: string, rel: string): string {
    return normalizePath(root ? `${root}/${rel}` : rel);
  }

  private async ensureParent(full: string): Promise<void> {
    const parts = full.split("/");
    parts.pop();
    let current = "";
    for (const part of parts) {
      if (!part) continue;
      current = current ? `${current}/${part}` : part;
      try {
        if (!(await this.adapter.exists(current))) {
          await this.adapter.mkdir(current);
        }
      } catch {
        // Concurrent directory creation is harmless; writeBinary will report
        // a real failure if the directory still does not exist.
      }
    }
  }
}

/** Desktop vault root, or null on mobile / adapters without a filesystem path. */
export function getVaultBasePath(app: App): string | null {
  const adapter = app.vault.adapter as DataAdapter & { getBasePath?: () => string };
  if (typeof adapter.getBasePath !== "function") return null;
  try {
    const base = adapter.getBasePath();
    return typeof base === "string" && base.length > 0 ? base : null;
  } catch {
    return null;
  }
}
