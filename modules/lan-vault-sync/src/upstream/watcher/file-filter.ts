import { TEXT_EXTENSIONS } from '../constants';
import { inScope, normalizeSyncFolder, type SyncScope } from '../sync/sync-scope';

/** Normalize a user-entered extension list: no dots, lower case, no duplicates. */
export function normalizeAllowedExtensions(values: readonly unknown[] | undefined): string[] {
  const unique = new Set<string>();
  for (const value of values ?? []) {
    if (typeof value !== 'string') continue;
    const normalized = value.trim().toLowerCase().replace(/^\.+/, '');
    if (normalized) unique.add(normalized);
  }
  return [...unique];
}

export class FileFilter {
  private ignoredPaths: string[];
  /** A phone's external mount is inside the vault; it is scanned separately. */
  private extraIgnored: string[] = [];
  /** See settings.syncFolder; null (an invalid folder) ignores everything. */
  private scope: SyncScope;
  /** See settings.maxFileSizeMB; 0 for no limit. */
  private maxFileSizeBytes = 0;
  /** Empty means every file type; otherwise only these extensions are sent. */
  private allowedExtensions: Set<string>;

  /** `syncFolder`: sync only this folder (settings.syncFolder); "" for the whole vault. */
  constructor(
    ignoredPaths: string[],
    syncFolder: string = '',
    maxFileSizeMB: number = 0,
    extraIgnored: string[] = [],
    allowedExtensions: readonly string[] = [],
  ) {
    this.ignoredPaths = ignoredPaths;
    this.extraIgnored = extraIgnored;
    this.scope = normalizeSyncFolder(syncFolder);
    this.allowedExtensions = new Set(normalizeAllowedExtensions(allowedExtensions));
    this.updateMaxFileSizeMB(maxFileSizeMB);
  }

  updateIgnoredPaths(paths: string[]): void {
    this.ignoredPaths = paths;
  }

  updateExtraIgnored(paths: string[]): void {
    this.extraIgnored = paths;
  }

  updateMaxFileSizeMB(mb: number): void {
    this.maxFileSizeBytes = mb > 0 ? Math.round(mb * 1024 * 1024) : 0;
  }

  updateAllowedExtensions(extensions: readonly string[]): void {
    this.allowedExtensions = new Set(normalizeAllowedExtensions(extensions));
  }

  /** Whether a file's extension (or its bare name, for files like `Dockerfile`)
   *  is in the optional allow-list. Empty list = every file type. */
  isAllowedFileType(filePath: string): boolean {
    if (this.allowedExtensions.size === 0) return true;
    const name = filePath.split('/').pop()?.toLowerCase() ?? '';
    if (!name) return false;
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
    return (!!ext && this.allowedExtensions.has(ext))
      || this.allowedExtensions.has(name);
  }

  /** False when the file is over settings.maxFileSizeMB (0 = no limit). */
  isWithinMaxFileSize(size: number): boolean {
    return this.maxFileSizeBytes === 0 || size <= this.maxFileSizeBytes;
  }

  /** Ignored path or scope, disallowed file type, or too large to send. */
  shouldIgnoreFile(filePath: string, size: number): boolean {
    return this.shouldIgnore(filePath)
      || !this.isAllowedFileType(filePath)
      || !this.isWithinMaxFileSize(size);
  }

  /** The folder this device syncs, as a scope (see sync-scope). */
  getScope(): SyncScope {
    return this.scope;
  }

  /** Ignored: in an ignored path, or outside the folder this device syncs. */
  shouldIgnore(filePath: string): boolean {
    // 插件回收站永远不同步：删文件是搬进 `_trash`，不能再传给对端。
    if (filePath === '_trash' || filePath.startsWith('_trash/')) return true;
    if (!inScope(filePath, this.scope)) return true;
    if (this.extraIgnored.some((prefix) => filePath === prefix || filePath.startsWith(prefix))) return true;
    return this.ignoredPaths.some(pattern => {
      if (pattern.endsWith('/')) {
        return filePath.startsWith(pattern) || filePath.startsWith(pattern.slice(0, -1));
      }
      return filePath === pattern || filePath.startsWith(pattern + '/');
    });
  }

  isTextFile(filePath: string): boolean {
    const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
    return TEXT_EXTENSIONS.has(ext);
  }
}
