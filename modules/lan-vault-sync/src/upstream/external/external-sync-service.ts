/**
 * 库外文件同步（局域网）。
 *
 * 同步路径空间仍然只有「库相对路径」一维：库外目录通过 easy-sync 相同的
 * `_external/...` 保留前缀映射进来。桌面端直接读写绝对路径；移动端把
 * `_external/...` 落到设置里的库内挂载文件夹（storage="vault"），因此同一份
 * 远端布局可以跨设备使用，行为与 OneDrive 的库外根/移动端挂载一致。
 *
 * 这里只做路径映射、扫描和读写；同步决策仍在 SyncCoordinator / binary-sync。
 */

import { Platform, type Vault } from "obsidian";
import { LocalIoRouter } from "../../../../easy-sync/src/sync/local-io-router";
import {
  EXTERNAL_ROOT_PREFIX,
  isPathInExternalRootScope,
  normalizeExternalMobileFolder,
  normalizeExternalSyncRoots,
  type ExternalSyncRoot,
} from "../../../../easy-sync/src/sync/external-roots";
import type { FileMeta, LANExternalRoot, LANSyncSettings, SyncScopeFolderNode, SyncScopeNode } from "../types";
import { computeFileHash } from "../binary-sync/file-hash";
import { normalizeAllowedExtensions } from "../watcher/file-filter";
import { logger } from "../logger";

export const EXTERNAL_HISTORY_DIR_NAME = ".lan-vault-sync-history";
const MAX_DEPTH = 64;

/** Same rule as FileFilter.isAllowedFileType: empty = every type. */
export function isAllowedByExtensions(name: string, allowed: Set<string>): boolean {
  if (allowed.size === 0) return true;
  const lower = name.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  return (!!ext && allowed.has(ext)) || allowed.has(lower);
}

function allowedExtensionSet(settings: LANSyncSettings): Set<string> {
  return new Set(normalizeAllowedExtensions(settings.allowedExtensions));
}

function maxFileSizeBytes(settings: LANSyncSettings): number {
  return settings.maxFileSizeMB > 0
    ? Math.round(settings.maxFileSizeMB * 1024 * 1024)
    : 0;
}

export interface ExternalHashCacheEntry {
  mtime: number;
  size: number;
  hash: string;
  plain?: boolean;
}

export interface ExternalFileData {
  bytes: Uint8Array;
  size: number;
  mtime: number;
}

/** A phone's mount root is synthesized from settings and never persisted as a device root. */
export function mobileExternalRoot(settings: LANSyncSettings): ExternalSyncRoot | null {
  if (!Platform.isMobileApp) return null;
  const folder = normalizeExternalMobileFolder(settings.mobileExternalFolder || "");
  if (!folder) return null;
  return {
    id: "mobile-external",
    absPath: folder,
    label: folder.split("/").filter(Boolean).pop() || "external",
    remoteSubpath: EXTERNAL_ROOT_PREFIX,
    includePaths: [],
    enabled: true,
    storage: "vault",
    vaultFolder: folder,
  };
}

export class ExternalSyncService {
  private readonly router: LocalIoRouter;

  constructor(
    private readonly vault: Vault,
    private readonly getSettings: () => LANSyncSettings,
  ) {
    this.router = new LocalIoRouter(vault, () => this.getRoots());
  }

  /** Desktop roots from settings; on a phone one synthetic mount root. */
  getRoots(): ExternalSyncRoot[] {
    const settings = this.getSettings();
    const mobile = mobileExternalRoot(settings);
    if (mobile) return [mobile];
    const roots = normalizeExternalSyncRoots(settings.externalRoots as LANExternalRoot[] | undefined);
    return roots as ExternalSyncRoot[];
  }

  hasRoots(): boolean {
    return this.getRoots().some((root) => root.enabled);
  }

  /** The vault folder a phone uses as the external mount, if any. */
  getMobileMountPrefix(): string | null {
    const root = mobileExternalRoot(this.getSettings());
    return root ? `${root.absPath.replace(/\/+$/, "")}/` : null;
  }

  isExternal(path: string): boolean {
    return this.router.resolveExternal(path) !== null;
  }

  /** The real local path behind an external path, for opening apps. */
  absolutePath(path: string): string | null {
    return this.resolveEnabled(path)?.absPath ?? null;
  }

  /** Resolve a path only when its root is enabled; disabled roots are not read. */
  private resolveEnabled(path: string): ReturnType<LocalIoRouter["resolveExternal"]> {
    const resolved = this.router.resolveExternal(path);
    return resolved?.root.enabled ? resolved : null;
  }

  async scan(
    cache?: Map<string, ExternalHashCacheEntry>,
    onCacheChange?: () => void,
  ): Promise<FileMeta[]> {
    const out: FileMeta[] = [];
    const settings = this.getSettings();
    const allowed = allowedExtensionSet(settings);
    const maxBytes = maxFileSizeBytes(settings);
    for (const root of this.getRoots()) {
      if (!root.enabled) continue;
      try {
        await this._walk(root, root.remoteSubpath, 0, out, cache, onCacheChange, allowed, maxBytes);
      } catch (error) {
        logger.debug(`External root scan failed (${root.remoteSubpath}):`, error);
      }
    }
    return out;
  }

  /**
   * The external roots as a folder tree, for the sync-scope panel. Unlike
   * scan() this does not hash file contents: opening the tree must not read
   * every external file.
   */
  async listTree(): Promise<SyncScopeNode[]> {
    const roots: SyncScopeNode[] = [];
    const settings = this.getSettings();
    const allowed = allowedExtensionSet(settings);
    const maxBytes = maxFileSizeBytes(settings);
    for (const root of this.getRoots()) {
      if (!root.enabled) continue;
      try {
        const node = await this._tree(root, root.remoteSubpath, 0, allowed, maxBytes);
        if (node) roots.push(node);
      } catch (error) {
        logger.debug(`Cannot list external root ${root.remoteSubpath}:`, error);
      }
    }
    return roots;
  }

  private async _tree(
    root: ExternalSyncRoot,
    dir: string,
    depth: number,
    allowed: Set<string>,
    maxBytes: number,
  ): Promise<SyncScopeFolderNode | null> {
    if (depth > MAX_DEPTH) return null;
    let entries;
    try {
      entries = await this.router.readDir(dir);
    } catch (error) {
      logger.debug(`Cannot list external folder ${dir}:`, error);
      return null;
    }

    const children: SyncScopeNode[] = [];
    let fileCount = 0;
    let folderCount = 0;

    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith(".")) continue;
      if (entry.name === EXTERNAL_HISTORY_DIR_NAME) continue;
      if (entry.isSymbolicLink) continue;
      const child = `${dir}/${entry.name}`;
      if (!isPathInExternalRootScope(root, child)) continue;
      if (entry.isDirectory) {
        const sub = await this._tree(root, child, depth + 1, allowed, maxBytes);
        if (sub) {
          children.push(sub);
          folderCount += sub.folderCount;
        }
        continue;
      }
      if (!entry.isFile) continue;
      if (!isAllowedByExtensions(entry.name, allowed)) continue;
      try {
        const stat = await this.router.stat(child);
        if (!stat || stat.type !== "file") continue;
        if (maxBytes > 0 && stat.size > maxBytes) continue;
        children.push({
          kind: "file",
          name: entry.name,
          path: child,
          size: stat.size,
          external: true,
        });
        fileCount++;
      } catch (error) {
        logger.debug(`Cannot stat external file ${child}:`, error);
      }
    }

    children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const name = dir === root.remoteSubpath
      ? (root.label || dir)
      : (dir.slice(dir.lastIndexOf("/") + 1) || root.label || root.remoteSubpath);
    return {
      kind: "folder",
      name,
      path: dir,
      children,
      fileCount,
      folderCount: folderCount + 1,
      external: true,
    };
  }

  private async _walk(
    root: ExternalSyncRoot,
    dir: string,
    depth: number,
    out: FileMeta[],
    cache: Map<string, ExternalHashCacheEntry> | undefined,
    onCacheChange: (() => void) | undefined,
    allowed: Set<string>,
    maxBytes: number,
  ): Promise<void> {
    if (depth > MAX_DEPTH) return;
    let entries;
    try {
      entries = await this.router.readDir(dir);
    } catch (error) {
      logger.debug(`Cannot list external folder ${dir}:`, error);
      return;
    }
    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith(".")) continue;
      if (entry.name === EXTERNAL_HISTORY_DIR_NAME) continue;
      if (entry.isSymbolicLink) continue;
      const child = `${dir}/${entry.name}`;
      if (!isPathInExternalRootScope(root, child)) continue;
      if (entry.isDirectory) {
        await this._walk(root, child, depth + 1, out, cache, onCacheChange, allowed, maxBytes);
        continue;
      }
      if (!entry.isFile) continue;
      if (!isAllowedByExtensions(entry.name, allowed)) continue;
      try {
        const stat = await this.router.stat(child);
        if (!stat || stat.type !== "file") continue;
        if (maxBytes > 0 && stat.size > maxBytes) continue;
        let hash = "";
        const cached = cache?.get(child);
        if (cached && cached.mtime === stat.mtime && cached.size === stat.size) {
          hash = cached.hash;
        } else {
          const bytes = new Uint8Array(await this.router.readBinary(child));
          hash = await computeFileHash(bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer);
          cache?.set(child, { mtime: stat.mtime, size: stat.size, hash });
          onCacheChange?.();
        }
        out.push({
          path: child,
          hash,
          mtime: stat.mtime,
          size: stat.size,
          // 库外文件一律走二进制通道；文本也按原字节同步，避免跨库 CRDT
          // 路径与 Obsidian 的 vault 文件对象耦合。
          isTextFile: false,
        });
      } catch (error) {
        logger.debug(`Cannot read external file ${child}:`, error);
      }
    }
  }

  async stat(path: string): Promise<{ size: number; mtime: number } | null> {
    if (!this.resolveEnabled(path)) return null;
    const stat = await this.router.stat(path);
    return stat && stat.type === "file"
      ? { size: stat.size, mtime: stat.mtime }
      : null;
  }

  async read(path: string): Promise<ExternalFileData | null> {
    if (!this.resolveEnabled(path)) return null;
    const stat = await this.stat(path);
    if (!stat) return null;
    const buffer = await this.router.readBinary(path);
    return { bytes: new Uint8Array(buffer), size: stat.size, mtime: stat.mtime };
  }

  async exists(path: string): Promise<boolean> {
    if (!this.resolveEnabled(path)) return false;
    return this.router.exists(path);
  }

  async write(path: string, bytes: Uint8Array): Promise<void> {
    if (!this.resolveEnabled(path)) throw new Error(`Not an enabled external path: ${path}`);
    await this.ensureParent(path);
    await this.router.writeBinary(path, bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer);
  }

  async remove(path: string): Promise<void> {
    if (!this.resolveEnabled(path)) return;
    await this.router.remove(path);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    if (!this.resolveEnabled(oldPath) || !this.resolveEnabled(newPath)) {
      throw new Error(`Not an enabled external path: ${oldPath} -> ${newPath}`);
    }
    await this.ensureParent(newPath);
    await this.router.rename(oldPath, newPath);
  }

  private async ensureParent(path: string): Promise<void> {
    const parts = path.split("/");
    parts.pop();
    if (parts.length === 0) return;
    // mkdir is recursive for device roots; for a phone's adapter the original
    // path may not exist yet, so create each level in order.
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (!dir) continue;
      try {
        await this.router.mkdir(dir);
      } catch {
        // Existing folders are fine; a real failure surfaces on write.
      }
    }
  }

  /**
   * Where a historical copy of `path` goes. The archive is a dot folder, so
   * it is never part of either vault or external sync. On a phone the mount
   * folder is inside the vault, and its `.lan-vault-sync-history` child is
   * skipped by the scanner above.
   */
  archivePath(
    path: string,
    sessionId: string,
    label: "added" | "modified-before" | "modified-after" | "deleted",
    timestamp: number,
  ): string | null {
    const resolved = this.resolveEnabled(path);
    if (!resolved) return null;
    const relDir = resolved.relativePath.includes("/")
      ? resolved.relativePath.slice(0, resolved.relativePath.lastIndexOf("/"))
      : "";
    return `${resolved.root.remoteSubpath}/${EXTERNAL_HISTORY_DIR_NAME}/${sessionId}/${relDir ? `${relDir}/` : ""}${archiveFileName(path, label, timestamp)}`;
  }

  /** A readable absolute-ish description for the UI. */
  describe(path: string): string {
    const resolved = this.resolveEnabled(path);
    if (!resolved) return path;
    return `${resolved.root.label}/${resolved.relativePath}`.replace(/\/+$/, "");
  }
}

export function archiveFileName(
  path: string,
  label: "added" | "modified-before" | "modified-after" | "deleted",
  timestamp: number,
): string {
  const name = path.split("/").pop() || "file";
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  const labels: Record<typeof label, string> = {
    added: "新增",
    "modified-before": "修改前",
    "modified-after": "修改后",
    deleted: "删除",
  };
  return `${base}.${labels[label]}.${archiveStamp(timestamp)}${ext}`;
}

export function archiveStamp(timestamp: number): string {
  const d = new Date(timestamp);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function isExternalPath(path: string): boolean {
  const normalized = path.trim().replace(/\\/g, "/").toLowerCase();
  return normalized === EXTERNAL_ROOT_PREFIX || normalized.startsWith(`${EXTERNAL_ROOT_PREFIX}/`);
}
