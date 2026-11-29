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
  pathScopeExceptions: readonly string[];
}

export interface VaultPathScopePatch {
  pathScopeExceptions: string[];
}

/** Normalize a vault-relative path supplied by another module's menu. */
export function normalizeVaultPathForSyncApi(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

/** Scope-only inclusion check (the scanner remains the runtime authority).
 *  A range-whitelist exception wins before any other scope rule. */
export function isVaultPathInSyncScope(
  path: string,
  settings: VaultPathScopeSettings,
): boolean {
  if (isPathMatchedByPatterns(path, settings.pathScopeExceptions)) return true;
  return !isPathExcludedByFolders(path, settings.excludedFolders)
    && !isPathMatchedByPatterns(path, settings.pathBlacklist)
    && (
      settings.pathWhitelist.length === 0
      || isPathMatchedByPatterns(path, settings.pathWhitelist)
    );
}

/**
 * Build the smallest patch: append the exact path to the range-whitelist
 * exception list, idempotently. Existing blacklist/whitelist/folder exclusions
 * stay untouched — the scanner consults exceptions before all of them.
 */
export function buildVaultPathInclusionPatch(
  path: string,
  settings: VaultPathScopeSettings,
): VaultPathScopePatch {
  const pathScopeExceptions = [...settings.pathScopeExceptions];
  if (!isPathMatchedByPatterns(path, pathScopeExceptions)) {
    pathScopeExceptions.push(path);
  }
  return { pathScopeExceptions };
}
