/**
 * Pure helpers behind the "同步到 OneDrive" context-menu action exposed to
 * the virtual-tree module. They compute the smallest EasySync settings patch
 * that lets one vault path take part in sync, using exactly the same matchers
 * as the scanner. Runtime concerns (vault lookup, size gate, persistence) stay
 * in EasySyncPlugin.
 */
import { isPathExcludedByFolders } from "./local-scanner";
import { isPathMatchedByPatterns } from "./path-pattern-filter";

export interface VaultPathScopeSettings {
  excludedFolders: readonly string[];
  pathBlacklist: readonly string[];
  pathWhitelist: readonly string[];
}

export interface VaultPathScopePatch {
  excludedFolders: string[];
  pathBlacklist: string[];
  pathWhitelist: string[];
}

/** Normalize a vault-relative path supplied by another module's menu. */
export function normalizeVaultPathForSyncApi(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

/** Scope-only inclusion check (the scanner remains the runtime authority). */
export function isVaultPathInSyncScope(
  path: string,
  settings: VaultPathScopeSettings,
): boolean {
  return !isPathExcludedByFolders(path, settings.excludedFolders)
    && !isPathMatchedByPatterns(path, settings.pathBlacklist)
    && (
      settings.pathWhitelist.length === 0
      || isPathMatchedByPatterns(path, settings.pathWhitelist)
    );
}

/**
 * Build the patch that removes every scope rule blocking `path`.
 *
 * Ancestor folder exclusions have to be removed outright — `isExcluded`
 * checks them before any whitelist/includePaths resurrection, so there is no
 * narrower way to admit a descendant. Regex blacklist entries that happen to
 * match the path are also removed: leaving them would keep the path hidden.
 * A non-empty whitelist gains the exact path, never a broad pattern.
 */
export function buildVaultPathInclusionPatch(
  path: string,
  settings: VaultPathScopeSettings,
): VaultPathScopePatch {
  const pathWhitelist = [...settings.pathWhitelist];
  if (
    pathWhitelist.length > 0
    && !isPathMatchedByPatterns(path, pathWhitelist)
  ) {
    pathWhitelist.push(path);
  }
  return {
    excludedFolders: settings.excludedFolders.filter(
      (folder) => !isPathExcludedByFolders(path, [folder]),
    ),
    pathBlacklist: settings.pathBlacklist.filter(
      (entry) => !isPathMatchedByPatterns(path, [entry]),
    ),
    pathWhitelist,
  };
}
