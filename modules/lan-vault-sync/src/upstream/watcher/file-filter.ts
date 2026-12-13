import { TEXT_EXTENSIONS } from '../constants';
import { inScope, normalizeSyncFolder, type SyncScope } from '../sync/sync-scope';

export class FileFilter {
  private ignoredPaths: string[];
  /** A phone's external mount is inside the vault; it is scanned separately. */
  private extraIgnored: string[] = [];
  /** See settings.syncFolder; null (an invalid folder) ignores everything. */
  private scope: SyncScope;
  /** See settings.maxFileSizeMB; 0 for no limit. */
  private maxFileSizeBytes = 0;

  /** `syncFolder`: sync only this folder (settings.syncFolder); "" for the whole vault. */
  constructor(
    ignoredPaths: string[],
    syncFolder: string = '',
    maxFileSizeMB: number = 0,
    extraIgnored: string[] = [],
  ) {
    this.ignoredPaths = ignoredPaths;
    this.extraIgnored = extraIgnored;
    this.scope = normalizeSyncFolder(syncFolder);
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

  /** False when the file is over settings.maxFileSizeMB (0 = no limit). */
  isWithinMaxFileSize(size: number): boolean {
    return this.maxFileSizeBytes === 0 || size <= this.maxFileSizeBytes;
  }

  /** Ignored path or scope, or too large to send. */
  shouldIgnoreFile(filePath: string, size: number): boolean {
    return this.shouldIgnore(filePath) || !this.isWithinMaxFileSize(size);
  }

  /** The folder this device syncs, as a scope (see sync-scope). */
  getScope(): SyncScope {
    return this.scope;
  }

  /** Ignored: in an ignored path, or outside the folder this device syncs. */
  shouldIgnore(filePath: string): boolean {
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
