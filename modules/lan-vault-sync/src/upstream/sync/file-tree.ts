import { Vault } from 'obsidian';
import { FileMeta } from '../types';
import { FileFilter } from '../watcher/file-filter';
import { computeFileHash } from '../binary-sync/file-hash';
import { isPlainUtf8 } from '../utils/utf8';
import type { ExternalSyncService } from '../external/external-sync-service';
import { TEXT_CRDT_MAX_BYTES } from '../constants';

export interface FileTreeSnapshot {
  files: Map<string, FileMeta>;
  timestamp: number;
}

/**
 * Hashes from earlier builds, reused while a file's size and mtime stay the
 * same; for text files also whether they are plain UTF-8 (see isPlainUtf8).
 */
export type FileHashCache = Map<string, { mtime: number; size: number; hash: string; plain?: boolean }>;

export async function buildFileTree(
  vault: Vault,
  filter: FileFilter,
  cache?: FileHashCache,
  onCacheChange?: () => void,
  external?: ExternalSyncService | null,
): Promise<FileTreeSnapshot> {
  const files = new Map<string, FileMeta>();
  const allFiles = vault.getFiles();

  for (const file of allFiles) {
    if (filter.shouldIgnoreFile(file.path, file.stat.size)) continue;

    // Text only up to TEXT_CRDT_MAX_BYTES: a bigger text file (an SVG or CSV
    // of tens of MB) syncs as bytes in chunks, like an attachment.
    let isText = filter.isTextFile(file.path) && file.stat.size <= TEXT_CRDT_MAX_BYTES;
    let hash = '';
    const cached = cache?.get(file.path);

    if (cached && cached.mtime === file.stat.mtime && cached.size === file.stat.size && (!isText || cached.plain !== undefined)) {
      hash = cached.hash;
      if (isText) isText = cached.plain === true;
    } else {
      try {
        const data = await vault.readBinary(file);
        hash = await computeFileHash(data);
        // Synced as bytes, like an attachment, when it is not plain UTF-8.
        if (isText) isText = isPlainUtf8(new Uint8Array(data));
      } catch {
        // File may have been deleted between listing and reading
        continue;
      }
      cache?.set(file.path, { mtime: file.stat.mtime, size: file.stat.size, hash, plain: filter.isTextFile(file.path) ? isText : undefined });
      onCacheChange?.();
    }

    files.set(file.path, {
      path: file.path,
      hash,
      mtime: file.stat.mtime,
      size: file.stat.size,
      isTextFile: isText,
    });
  }

  if (external) {
    for (const meta of await external.scan(cache as unknown as Map<string, { mtime: number; size: number; hash: string; plain?: boolean }> | undefined, onCacheChange)) {
      if (!filter.isWithinMaxFileSize(meta.size)) continue;
      files.set(meta.path, meta);
    }
  }

  if (cache) {
    for (const path of cache.keys()) if (!files.has(path)) {
      cache.delete(path);
      onCacheChange?.();
    }
  }

  return { files, timestamp: Date.now() };
}

export interface FileTreeDiff {
  /** Files that exist locally but not on remote */
  localOnly: FileMeta[];
  /** Files that exist on remote but not locally */
  remoteOnly: FileMeta[];
  /** Files that exist on both but have different content */
  conflicting: Array<{ local: FileMeta; remote: FileMeta }>;
}

export function diffFileTrees(
  local: Map<string, FileMeta>,
  remote: Map<string, FileMeta>
): FileTreeDiff {
  const localOnly: FileMeta[] = [];
  const remoteOnly: FileMeta[] = [];
  const conflicting: Array<{ local: FileMeta; remote: FileMeta }> = [];

  for (const [path, localMeta] of local) {
    const remoteMeta = remote.get(path);
    if (!remoteMeta) {
      localOnly.push(localMeta);
    } else if (localMeta.hash !== remoteMeta.hash) {
      conflicting.push({ local: localMeta, remote: remoteMeta });
    }
  }

  for (const [path, remoteMeta] of remote) {
    if (!local.has(path)) {
      remoteOnly.push(remoteMeta);
    }
  }

  return { localOnly, remoteOnly, conflicting };
}
