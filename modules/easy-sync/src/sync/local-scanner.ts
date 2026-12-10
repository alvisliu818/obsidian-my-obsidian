/**
 * LocalScanner — Vault file enumeration and snapshot building
 *
 * Uses Obsidian Vault API for cross-platform file access.
 * Generates LocalFileEntry snapshots with path, size, mtime, full SHA-256,
 * and an optional OneDrive-compatible QuickXor fingerprint from the same read.
 */

import { EASY_SYNC_RECOVERY_SUFFIX } from "./local-replacement-writer";
import { TFolder, type Vault } from "obsidian";
import { quickXorHashBase64, sha256Hex } from "../crypto";
import {
  compatSetTimeout,
  DEFAULT_CONFIG_DIR,
  getConfigDir,
  getEasySyncPaths,
  getEasySyncLegacyPaths,
  hostPlatformFacts,
  isEasySyncSelfSyncFilePath,
  isRecord,
} from "../obsidian-compat";
import {
  type LocalFileEntry,
  type LocalFolderEntry,
  type ScanConfig,
  DEFAULT_SCAN_CONFIG,
} from "./types";
import {
  isPluginDataSelected,
  isPluginSelected,
  normalizePluginScopeSelection,
  type PluginScopeSelection,
} from "./community-plugin-sync-policy";
import {
  isFolderExcludedByPatterns,
  isFolderPathKeptByWhitelist,
  isPathExcludedByPatterns,
  isPathIncludedByWhitelist,
  isPathMatchedByPatterns,
  normalizePathPatterns,
} from "./path-pattern-filter";
import type { DiagnosticLogger } from "./diagnostic-logger";
import {
  EXTERNAL_ROOT_PREFIX,
  EXTERNAL_TMP_DIR_NAME,
  MAX_EXTERNAL_SYNC_PATH_LENGTH,
  buildExternalSyncPath,
  isExternalPrefixPath,
  isPathInExternalRootScope,
  isPathProtectedByRetiredPrefix,
  resolveExternalSyncPath,
  type ExternalSyncRoot,
} from "./external-roots";
import { LocalIoRouter } from "./local-io-router";
import { findOneDriveInvalidNameIssue } from "../onedrive/types";
const SCAN_CACHE_FORMAT = 2;
const SCAN_CACHE_LEGACY_FORMAT = 1;
const SCAN_CACHE_HISTORY_LIMIT = 16;
/** Aggregate bounds across every path's history. The per-path cap alone
 *  cannot bound deleted/renamed paths, whose histories are kept by design. */
const SCAN_CACHE_HISTORY_GLOBAL_ENTRY_LIMIT = 20_000;
const SCAN_CACHE_HISTORY_GLOBAL_BYTE_LIMIT = 8 * 1024 * 1024;
/** Drain to this fraction of each global cap so one append at the hard limit
 *  does not trigger the full cross-path prune again on the next append. */
const SCAN_CACHE_HISTORY_GLOBAL_LOW_WATER = 0.9;
const SCAN_SLEEP_EVERY = 50;

interface ScanCacheEntry {
  mtime: number;
  size: number;
  hash: string;
  quickXorHash?: string;
  binary: boolean;
}

/** One prior per-path scan observation (the local change history seed). */
interface ScanCacheHistoryEntry extends ScanCacheEntry {
  observedAt: number;
}

type ScanCache = {
  format: number;
  entries: Record<string, ScanCacheEntry>;
  histories: Record<string, ScanCacheHistoryEntry[]>;
};

/** Deterministic approximation of one history entry's persisted footprint. */
function scanCacheHistoryEntryBytes(entry: ScanCacheHistoryEntry): number {
  return JSON.stringify(entry).length;
}

interface LocalScanResult {
  entries: LocalFileEntry[];
  /** Read-only folder topology. It does not authorize folder mutations. */
  folders: LocalFolderEntry[];
  /** Folder completeness is separate so V1 file sync stays unchanged in F0. */
  folderScanComplete: boolean;
  folderScanFailures: string[];
  skippedLarge: string[];
  failedPaths: string[];
  skippedCount: number;
  complete: boolean;
  /** Orphaned `${target}.easy-sync-recovery` copies encountered during the
   *  scan (target-side download-replacement backups whose journal intent is
   *  already gone). They are excluded from sync; the executor clears them in
   *  the same round after the ordinary journal recovery already ran. */
  recoveryCopies: string[];
}
export type LocalFileInspection =
  | { status: "missing" }
  | { status: "present"; entry?: LocalFileEntry }
  | { status: "uncertain"; reason: "excluded" | "stat" | "too-large" | "read" };
/** Content-free probe for last-instant gates (`inspectFileStat`). Same status
 *  vocabulary as `LocalFileInspection` minus content facts, so an unreadable
 *  stat can still fail closed instead of being mistaken for a changed file. */
export type LocalFileStatInspection =
  | { status: "missing" }
  | { status: "present"; size: number; mtime: number }
  | { status: "uncertain"; reason: "excluded" | "stat" | "too-large" };
const COMMUNITY_PLUGIN_CODE_FILES = new Set([
  "main.js",
  "manifest.json",
  "styles.css",
]);

function normalizeVaultRelativePath(value: string): string {
  return value
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

/** Normalize the persisted device-local folder scope.
 *  Invalid/root/config paths are ignored; parent folders subsume descendants. */
export function normalizeExcludedFolders(
  values: readonly unknown[],
  configDir = DEFAULT_CONFIG_DIR,
): string[] {
  const normalizedConfigDir = normalizeVaultRelativePath(configDir).toLowerCase();
  const unique = new Map<string, string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const path = normalizeVaultRelativePath(value);
    if (!path || path === ".") continue;
    const segments = path.split("/");
    if (segments.some((segment) => segment === "." || segment === "..")) continue;
    const key = path.toLowerCase();
    if (
      normalizedConfigDir
      && (key === normalizedConfigDir || key.startsWith(`${normalizedConfigDir}/`))
    ) continue;
    if (!unique.has(key)) unique.set(key, path);
  }

  const byParentFirst = [...unique.values()].sort((left, right) =>
    left.split("/").length - right.split("/").length
    || left.length - right.length
    || left.localeCompare(right),
  );
  const collapsed: string[] = [];
  for (const path of byParentFirst) {
    const key = path.toLowerCase();
    if (collapsed.some((parent) => {
      const parentKey = parent.toLowerCase();
      return key === parentKey || key.startsWith(`${parentKey}/`);
    })) continue;
    collapsed.push(path);
  }
  return collapsed.sort((left, right) => left.localeCompare(right));
}

export function isPathExcludedByFolders(
  path: string,
  excludedFolders: readonly string[] | undefined,
): boolean {
  if (!excludedFolders?.length) return false;
  const normalizedPath = normalizeVaultRelativePath(path).toLowerCase();
  return excludedFolders.some((folder) => {
    const normalizedFolder = normalizeVaultRelativePath(folder).toLowerCase();
    return normalizedPath === normalizedFolder
      || normalizedPath.startsWith(`${normalizedFolder}/`);
  });
}

function isEasySyncInternalPathForPaths(
  path: string,
  paths: ReturnType<typeof getEasySyncPaths>,
): boolean {
  return path.endsWith(EASY_SYNC_RECOVERY_SUFFIX)
    || path === paths.dataFile
    || (
      path.startsWith(`${paths.pluginDirPrefix}data.sync-conflict-`)
      && path.endsWith(".json")
    )
    || path === paths.remoteStateFile
    || path === paths.stateV2File
    || path === paths.stateV2NextFile
    || path === paths.stateV2PreviousFile
    || path === paths.stateV2RecoveryFile
    || path === paths.stateV2ManifestFile
    || path === paths.stateV2ManifestNextFile
    || path === paths.stateV2AuthorityWitnessFile
    || path === paths.stateV2AuthorityWitnessNextFile
    || path === paths.stateV2IndexedDbRecoveryDir
    || path.startsWith(`${paths.stateV2IndexedDbRecoveryDir}/`)
    || path === paths.stateV2RetiredManifestFile
    || path === paths.stateV2RollbackFile
    || path === paths.stateV2MigrationHoldFile
    || path === paths.stateV2MigrationHoldNextFile
    || path === paths.stateV2ScopeTransitionFile
    || path === paths.stateV2ScopeTransitionNextFile
    || (
      path.startsWith(paths.stateV2CorruptSourcePrefix)
      && (path.endsWith(".json") || path.endsWith(".json.next"))
    )
    || path === paths.stateV2CorruptRecoveryFile
    || path === paths.stateV2CorruptRecoveryNextFile
    || path === paths.stateV2CorruptPublicationFile
    || path === paths.stateV2CorruptPublicationNextFile
    || (
      path.startsWith(paths.stateV2ReactivationArchivePrefix)
      && (path.endsWith(".json") || path.endsWith(".json.next"))
    )
    || path === paths.stateV1BackupFile
    || path === paths.baseContentFile
    || path === paths.deletionLedgerFile
    || path === `${paths.deletionLedgerFile}.next`
    || path === paths.ancestorManifestV2File
    || path === paths.ancestorManifestV2NextFile
    || path === paths.ancestorsV2Dir
    || path.startsWith(`${paths.ancestorsV2Dir}/`)
    || path === paths.scanCacheFile
    || path === paths.logsDir
    || path.startsWith(`${paths.logsDir}/`)
    || path === paths.tmpDir
    || path.startsWith(`${paths.tmpDir}/`);
}

export function isEasySyncInternalPath(
  path: string,
  configDir = DEFAULT_CONFIG_DIR,
  pluginId = "easy-sync",
): boolean {
  return isEasySyncInternalPathForPaths(
    path,
    getEasySyncPaths(configDir, pluginId),
  ) || isEasySyncInternalPathForPaths(
    path,
    getEasySyncLegacyPaths(configDir, pluginId),
  );
}

/** Heuristic binary detection: check for null bytes in the first 8KB */
function isBinary(content: ArrayBuffer): boolean {
  const bytes = new Uint8Array(content.slice(0, 8192));
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

/** File-name-level default exclusions that apply anywhere in the vault.
 *  Office owner/lock files (~$report.docx) exist only while the document is
 *  open and vanish on close, so syncing them produces upload/delete churn;
 *  .DS_Store / Thumbs.db / *.tmp are the same class of OS noise. Unlike
 *  excludePaths (full-path prefixes) these match the basename in every
 *  directory. Directories are intentionally not affected. */
const DEFAULT_EXCLUDED_FILE_BASENAMES = new Set([".ds_store", "thumbs.db"]);

function isDefaultExcludedFileName(fileName: string): boolean {
  const name = fileName.toLowerCase();
  if (name.startsWith("~$")) return true;
  if (name.endsWith(".tmp")) return true;
  return DEFAULT_EXCLUDED_FILE_BASENAMES.has(name);
}

/** Check if a path should be excluded based on config.
 *  includePaths override excludePaths — a path matching any includePath is never excluded,
 *  except for plugin data.json files which would cause self-referential sync writes.
 *
 *  User pattern filters (obsidian-my-obsidian extension): the blacklist is
 *  checked right after excludedFolders — a match excludes outright, winning
 *  over the whitelist below; the whitelist only narrows vault content and
 *  sits after the internal includePaths resurrection so plugin/config files
 *  keep being governed by their own sync-scope switches. */
function isExcluded(
  path: string,
  config: ScanConfig,
  configDir: string,
  pluginId: string,
): boolean {
  const paths = getEasySyncPaths(configDir, pluginId);
  if (isEasySyncInternalPath(path, configDir, pluginId)) return true;
  // 范围白名单例外：命中即放行，越过排除文件夹/黑名单/白名单等范围规则。
  // 插件目录由自己的同步范围开关管辖，不被例外绕过。
  if (
    !path.startsWith(paths.pluginRoot)
    && isPathMatchedByPatterns(path, config.pathScopeExceptions)
  ) return false;
  if (isPathExcludedByFolders(path, config.excludedFolders)) return true;
  if (isPathExcludedByPatterns(path, config.pathBlacklist)) return true;

  if (path === paths.pluginDir || path.startsWith(paths.pluginDirPrefix)) {
    return config.includeOwnPluginCode !== true
      || !isEasySyncSelfSyncFilePath(path, configDir, pluginId);
  }

  if (
    path.startsWith(paths.pluginRoot)
    && path !== paths.pluginDir
    && !path.startsWith(paths.pluginDirPrefix)
  ) {
    const parts = path.slice(paths.pluginRoot.length).split("/");
    if (parts.length !== 2) return true;
    const communityPluginId = parts[0];
    const fileName = parts[1];
    const pluginCodeSelection = normalizePluginScopeSelection(
      config.pluginCodeSelection,
      config.includePluginCode,
      pluginId,
    );
    const pluginDataSelection = normalizePluginScopeSelection(
      config.pluginDataSelection,
      config.includePluginData,
      pluginId,
    );
    if (fileName === "data.json") {
      return !isPluginDataSelected(
        pluginCodeSelection,
        pluginDataSelection,
        communityPluginId,
      );
    }
    return !isPluginSelected(
      pluginCodeSelection,
      communityPluginId,
    )
      || !COMMUNITY_PLUGIN_CODE_FILES.has(fileName);
  }

  for (const prefix of config.includePaths) {
    if (path.startsWith(prefix)) {
      return false;
    }
  }
  if (!isPathIncludedByWhitelist(path, config.pathWhitelist)) return true;
  for (const prefix of config.excludePaths) {
    if (path.startsWith(prefix)) return true;
  }
  if (isDefaultExcludedFileName(path.slice(path.lastIndexOf("/") + 1))) return true;
  return false;
}

function isExcludedDirectory(
  path: string,
  config: ScanConfig,
  configDir: string,
  pluginId: string,
): boolean {
  const paths = getEasySyncPaths(configDir, pluginId);
  const legacyPaths = getEasySyncLegacyPaths(configDir, pluginId);
  const isInternalDirectory = (candidate: ReturnType<typeof getEasySyncPaths>): boolean =>
    path === candidate.logsDir
    || path.startsWith(`${candidate.logsDir}/`)
    || path === candidate.tmpDir
    || path.startsWith(`${candidate.tmpDir}/`)
    || path === candidate.ancestorsV2Dir
    || path.startsWith(`${candidate.ancestorsV2Dir}/`)
    || path === candidate.stateV2IndexedDbRecoveryDir
    || path.startsWith(`${candidate.stateV2IndexedDbRecoveryDir}/`);
  if (isInternalDirectory(paths) || isInternalDirectory(legacyPaths)) return true;
  // 目录也要按「可能包含命中例外」保守放行，否则祖先目录会在走到文件之前
  // 被排除文件夹/黑名单剪掉。空列表不能走这条分支，否则所有排除都失效。
  if (
    !path.startsWith(paths.pluginRoot)
    && config.pathScopeExceptions?.length
    && isFolderPathKeptByWhitelist(path, config.pathScopeExceptions)
  ) return false;
  if (isPathExcludedByFolders(path, config.excludedFolders)) return true;
  if (isFolderExcludedByPatterns(path, config.pathBlacklist)) return true;

  if (path === paths.pluginDir) {
    return config.includeOwnPluginCode !== true;
  }
  if (path.startsWith(paths.pluginDirPrefix)) return true;

  if (
    path.startsWith(paths.pluginRoot)
    && path !== paths.pluginDir
    && !path.startsWith(paths.pluginDirPrefix)
  ) {
    const parts = path.slice(paths.pluginRoot.length).split("/");
    if (parts.length > 1) return true;
    const communityPluginId = parts[0];
    const pluginCodeSelection = normalizePluginScopeSelection(
      config.pluginCodeSelection,
      config.includePluginCode,
      pluginId,
    );
    const pluginDataSelection = normalizePluginScopeSelection(
      config.pluginDataSelection,
      config.includePluginData,
      pluginId,
    );
    return !isPluginSelected(pluginCodeSelection, communityPluginId)
      && !isPluginDataSelected(
        pluginCodeSelection,
        pluginDataSelection,
      communityPluginId,
    );
  }

  const prefix = `${path.replace(/\/+$/, "")}/`;
  const relatedInclude = config.includePaths.some(
    (include) => include.startsWith(prefix) || prefix.startsWith(include),
  );
  if (relatedInclude) return false;

  if (!isFolderPathKeptByWhitelist(path, config.pathWhitelist)) return true;

  return config.excludePaths.some((exclude) => prefix.startsWith(exclude));
}

export interface FolderSyncScopeSnapshotV1 {
  version: 1;
  configDir: string;
  pluginId: string;
  excludePaths: string[];
  excludedFolders: string[];
  /** User blacklist patterns (obsidian-my-obsidian extension). Snapshots
   *  written before the extension lack this field; readers default to []. */
  pathBlacklist?: string[];
  /** User whitelist patterns (obsidian-my-obsidian extension). Optional for
   *  the same backward-compatibility reason as pathBlacklist. */
  pathWhitelist?: string[];
  /** Range-whitelist exceptions that override all scope filters. */
  pathScopeExceptions?: string[];
  includePaths: string[];
  includeOwnPluginCode: boolean;
  includePluginCode: boolean;
  includePluginData: boolean;
  pluginCodeSelection: PluginScopeSelection;
  pluginDataSelection: PluginScopeSelection;
}

/**
 * Persistable, capability-free folder-range facts for one settings revision.
 * The snapshot is only used by the source-bound scope-expansion transaction;
 * normal scanning continues to read the live LocalScanner config.
 */
export function createFolderSyncScopeSnapshotV1(
  config: Partial<ScanConfig>,
  configDir = DEFAULT_CONFIG_DIR,
  pluginId = "easy-sync",
): FolderSyncScopeSnapshotV1 {
  const normalizedConfigDir = normalizeVaultRelativePath(configDir);
  const normalizedPluginId = pluginId.trim() || "easy-sync";
  const includePluginCode = config.includePluginCode === true;
  const includePluginData = config.includePluginData === true;
  return {
    version: 1,
    configDir: normalizedConfigDir,
    pluginId: normalizedPluginId,
    excludePaths: [...(
      config.excludePaths
      ?? [`${normalizedConfigDir}/`, ...DEFAULT_SCAN_CONFIG.excludePaths]
    )],
    excludedFolders: normalizeExcludedFolders(
      config.excludedFolders ?? [],
      normalizedConfigDir,
    ),
    pathBlacklist: normalizePathPatterns(config.pathBlacklist ?? []),
    pathWhitelist: normalizePathPatterns(config.pathWhitelist ?? []),
    pathScopeExceptions: normalizePathPatterns(config.pathScopeExceptions ?? []),
    includePaths: [...(config.includePaths ?? [])],
    includeOwnPluginCode: config.includeOwnPluginCode === true,
    includePluginCode,
    includePluginData,
    pluginCodeSelection: normalizePluginScopeSelection(
      config.pluginCodeSelection,
      includePluginCode,
      normalizedPluginId,
    ),
    pluginDataSelection: normalizePluginScopeSelection(
      config.pluginDataSelection,
      includePluginData,
      normalizedPluginId,
    ),
  };
}

export function readFolderSyncScopeSnapshotV1(
  value: unknown,
): FolderSyncScopeSnapshotV1 | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (
    typeof value.configDir !== "string"
    || !normalizeVaultRelativePath(value.configDir)
    || typeof value.pluginId !== "string"
    || !value.pluginId.trim()
    || !Array.isArray(value.excludePaths)
    || !value.excludePaths.every((path) => typeof path === "string")
    || !Array.isArray(value.excludedFolders)
    || !value.excludedFolders.every((path) => typeof path === "string")
    || !Array.isArray(value.includePaths)
    || !value.includePaths.every((path) => typeof path === "string")
    || typeof value.includeOwnPluginCode !== "boolean"
    || typeof value.includePluginCode !== "boolean"
    || typeof value.includePluginData !== "boolean"
    || !isRecord(value.pluginCodeSelection)
    || !isRecord(value.pluginDataSelection)
    // User pattern filters are additive v1 fields (obsidian-my-obsidian
    // extension): absent in older snapshots, present-and-string[] when set.
    || (value.pathBlacklist !== undefined
      && (
        !Array.isArray(value.pathBlacklist)
        || !value.pathBlacklist.every((path) => typeof path === "string")
      ))
    || (value.pathWhitelist !== undefined
      && (
        !Array.isArray(value.pathWhitelist)
        || !value.pathWhitelist.every((path) => typeof path === "string")
      ))
    || (value.pathScopeExceptions !== undefined
      && (
        !Array.isArray(value.pathScopeExceptions)
        || !value.pathScopeExceptions.every((path) => typeof path === "string")
      ))
  ) return null;
  return createFolderSyncScopeSnapshotV1({
    excludePaths: value.excludePaths,
    excludedFolders: value.excludedFolders,
    pathBlacklist: value.pathBlacklist ?? [],
    pathWhitelist: value.pathWhitelist ?? [],
    pathScopeExceptions: value.pathScopeExceptions ?? [],
    includePaths: value.includePaths,
    includeOwnPluginCode: value.includeOwnPluginCode,
    includePluginCode: value.includePluginCode,
    includePluginData: value.includePluginData,
    pluginCodeSelection: normalizePluginScopeSelection(
      value.pluginCodeSelection,
      value.includePluginCode,
      value.pluginId,
    ),
    pluginDataSelection: normalizePluginScopeSelection(
      value.pluginDataSelection,
      value.includePluginData,
      value.pluginId,
    ),
  }, value.configDir, value.pluginId);
}

export function isFolderPathInSyncScopeSnapshot(
  snapshot: Readonly<FolderSyncScopeSnapshotV1>,
  path: string,
): boolean {
  const normalized = normalizeVaultRelativePath(path);
  if (!normalized) return false;
  return !isExcludedDirectory(normalized, {
    excludePaths: [...snapshot.excludePaths],
    excludedFolders: [...snapshot.excludedFolders],
    pathBlacklist: snapshot.pathBlacklist ?? [],
    pathWhitelist: snapshot.pathWhitelist ?? [],
    pathScopeExceptions: snapshot.pathScopeExceptions ?? [],
    includePaths: [...snapshot.includePaths],
    maxFileSize: DEFAULT_SCAN_CONFIG.maxFileSize,
    includeOwnPluginCode: snapshot.includeOwnPluginCode,
    includePluginCode: snapshot.includePluginCode,
    includePluginData: snapshot.includePluginData,
    pluginCodeSelection: snapshot.pluginCodeSelection,
    pluginDataSelection: snapshot.pluginDataSelection,
  }, snapshot.configDir, snapshot.pluginId);
}

export class LocalScanner {
  /** Public accessor for SyncExecutor file I/O (readBinary, writeBinary, remove, mkdir) */
  readonly vault: Vault;
  private readonly configDir: string;
  private config: ScanConfig;
  private diag?: DiagnosticLogger;
  /** Included single paths whose stat-null warning already fired this session
   *  (F14: a configured-but-absent bookmarks.json warned every scan cycle).
   *  First warning per path is kept; the entry re-arms when the file is
   *  observed again so a later absence warns fresh. */
  private statNullSinglePathWarned = new Set<string>();
  private scanCache: ScanCache = {
    format: SCAN_CACHE_FORMAT,
    entries: {},
    histories: {},
  };
  private scanCacheLoaded = false;
  private scanCacheDirty = false;
  /** Running totals for the global history caps (bytes are approximate). */
  private historyEntryCount = 0;
  private historyApproxBytes = 0;
  /** 库外同步根（配置中的全部根，含停用；停用根只用于范围门禁）。 */
  private externalRoots: ExternalSyncRoot[] = [];
  /** 已移除根留下的保护前缀：路径不参与计划，远端数据不删。 */
  private retiredExternalPrefixes: string[] = [];
  /** 库外同步总开关；关闭后所有 `_external/` 路径不参与计划。 */
  private externalSyncEnabled = true;
  /** 本地 IO 分流（库内 adapter / 库外 Node fs）。 */
  readonly io: LocalIoRouter;
  /** 已警告过的库外非法名，避免大目录每轮刷屏。 */
  private readonly externalInvalidNameWarned = new Set<string>();

  constructor(
    vault: Vault,
    config: Partial<ScanConfig> = {},
    private pluginId = "easy-sync",
    io?: LocalIoRouter,
  ) {
    this.vault = vault;
    this.configDir = getConfigDir(vault);
    this.io = io ?? new LocalIoRouter(vault, () => this.externalRoots);
    this.config = {
      ...DEFAULT_SCAN_CONFIG,
      ...config,
      includePaths: [...(config.includePaths ?? DEFAULT_SCAN_CONFIG.includePaths)],
      excludedFolders: normalizeExcludedFolders(
        config.excludedFolders ?? DEFAULT_SCAN_CONFIG.excludedFolders ?? [],
        this.configDir,
      ),
      pathBlacklist: normalizePathPatterns(
        config.pathBlacklist ?? DEFAULT_SCAN_CONFIG.pathBlacklist ?? [],
      ),
      pathWhitelist: normalizePathPatterns(
        config.pathWhitelist ?? DEFAULT_SCAN_CONFIG.pathWhitelist ?? [],
      ),
      pathScopeExceptions: normalizePathPatterns(
        config.pathScopeExceptions
        ?? DEFAULT_SCAN_CONFIG.pathScopeExceptions
        ?? [],
      ),
      largeFileExceptions: normalizePathPatterns(
        config.largeFileExceptions
        ?? DEFAULT_SCAN_CONFIG.largeFileExceptions
        ?? [],
      ),
    };
    this.config.excludePaths = [
      ...(config.excludePaths
        ?? [`${this.configDir}/`, ...DEFAULT_SCAN_CONFIG.excludePaths]),
    ];
  }

  setDiag(diag: DiagnosticLogger): void {
    this.diag = diag;
  }

  setConfig(config: Partial<ScanConfig>): void {
    this.config = {
      ...this.config,
      ...config,
      ...(config.includePaths ? { includePaths: [...config.includePaths] } : {}),
      ...(config.excludePaths ? { excludePaths: [...config.excludePaths] } : {}),
      ...(config.excludedFolders
        ? {
            excludedFolders: normalizeExcludedFolders(
              config.excludedFolders,
              this.configDir,
            ),
          }
        : {}),
      ...(config.pathBlacklist
        ? { pathBlacklist: normalizePathPatterns(config.pathBlacklist) }
        : {}),
      ...(config.pathWhitelist
        ? { pathWhitelist: normalizePathPatterns(config.pathWhitelist) }
        : {}),
      ...(config.pathScopeExceptions
        ? {
            pathScopeExceptions: normalizePathPatterns(
              config.pathScopeExceptions,
            ),
          }
        : {}),
      ...(config.largeFileExceptions
        ? {
            largeFileExceptions: normalizePathPatterns(
              config.largeFileExceptions,
            ),
          }
        : {}),
    };
  }

  getMaxFileSize(): number {
    return this.config.maxFileSize;
  }

  /** Device-local range-whitelist exceptions (already normalized). */
  getPathScopeExceptions(): readonly string[] {
    return this.config.pathScopeExceptions ?? [];
  }

  /** Device-local size-exemption patterns (already normalized). */
  getLargeFileExceptions(): readonly string[] {
    return this.config.largeFileExceptions ?? [];
  }

  /** True only when the size gate actually applies. Both the dedicated
   *  large-file exceptions and the range-whitelist exceptions lift the
   *  ceiling; scope rules are handled separately by isExcluded. */
  isLargeFile(path: string, size: number): boolean {
    return size > this.config.maxFileSize
      && !isPathMatchedByPatterns(path, this.config.largeFileExceptions)
      && !isPathMatchedByPatterns(path, this.config.pathScopeExceptions);
  }

  shouldSyncPath(path: string): boolean {
    if (this.isPathInMobileMountFolder(path)) return false;
    const gate = this.externalPathGate(path);
    if (gate === "deny") return false;
    // 库外根与库内文件走同一套范围规则（含白名单/黑名单/排除文件夹）。
    return !isExcluded(path, this.config, this.configDir, this.pluginId);
  }

  shouldSyncFolderPath(path: string): boolean {
    const normalized = normalizeVaultRelativePath(path);
    if (!normalized) return false;
    if (this.isPathInMobileMountFolder(normalized)) return false;
    const gate = this.externalPathGate(normalized);
    if (gate === "deny") return false;
    return !isExcludedDirectory(
      normalized,
      this.config,
      this.configDir,
      this.pluginId,
    );
  }

  /** 更新库外根、退休前缀与总开关；配置热更新后由宿主调用。 */
  setExternalRoots(
    roots: readonly ExternalSyncRoot[],
    retiredPrefixes: readonly string[] = [],
    enabled = true,
  ): void {
    this.externalRoots = [...roots];
    this.retiredExternalPrefixes = [...retiredPrefixes];
    this.externalSyncEnabled = enabled;
  }

  getExternalRoots(): readonly ExternalSyncRoot[] {
    return this.externalRoots;
  }

  /**
   * 库外前缀的三态门：
   * - neutral：不是 `_external/` 路径，或本设备根本没有库外根配置；
   * - allow：命中一个启用中的根且平台支持；
   * - deny：命中停用根 / 退休前缀 / 未知的保留前缀路径，或移动端。
   *
   * deny 会同时作用在本地扫描和计划的 includeFilePath/includeFolderPath 上，
   * 因此不会把「不参与」误判成「本地删除」。
   */
  private externalPathGate(path: string): "allow" | "deny" | "neutral" {
    if (!isExternalPrefixPath(path)) return "neutral";
    if (!hostPlatformFacts.isDesktopApp) {
      // 移动端不再「跳过」：`_external/...` 映射到库内挂载文件夹后参与
      // 双向同步。没有挂载根、总开关关闭或命中退休前缀时一律 deny，
      // 避免远端库外路径被误当成普通库内文件。
      if (!this.externalSyncEnabled) return "deny";
      if (isPathProtectedByRetiredPrefix(path, this.retiredExternalPrefixes)) {
        return "deny";
      }
      const mobile = resolveExternalSyncPath(path, this.externalRoots);
      if (!mobile || mobile.root.storage !== "vault") return "deny";
      if (!mobile.root.enabled) return "deny";
      return isPathInExternalRootScope(mobile.root, path) ? "allow" : "deny";
    }
    if (
      this.externalRoots.length === 0
      && this.retiredExternalPrefixes.length === 0
    ) return "neutral";
    if (!this.externalSyncEnabled) return "deny";
    if (isPathProtectedByRetiredPrefix(path, this.retiredExternalPrefixes)) {
      return "deny";
    }
    const resolved = resolveExternalSyncPath(path, this.externalRoots);
    if (!resolved) return "deny";
    if (!resolved.root.enabled) return "deny";
    return isPathInExternalRootScope(resolved.root, path) ? "allow" : "deny";
  }

  /**
   * 移动端挂载文件夹的普通库路径不参与普通库同步；同一个文件夹的内容
   * 会以 `_external/...` 路径单独扫描，避免重复上传/重复计划。停用同步
   * 时也保持排除，防止该目录突然改走普通库路径。
   */
  private isPathInMobileMountFolder(path: string): boolean {
    if (hostPlatformFacts.isDesktopApp) return false;
    const root = this.externalRoots.find(
      (candidate) => candidate.storage === "vault",
    );
    const folder = root?.vaultFolder ?? root?.absPath;
    if (!folder) return false;
    const normalizedFolder = normalizeVaultRelativePath(folder);
    const normalizedPath = normalizeVaultRelativePath(path);
    if (!normalizedFolder || !normalizedPath) return false;
    return normalizedPath === normalizedFolder
      || normalizedPath.startsWith(`${normalizedFolder}/`);
  }

  /** Scanner 内部的统一范围判断（文件/文件夹）。 */
  private isPathExcludedByScope(path: string, kind: "file" | "folder"): boolean {
    if (this.isPathInMobileMountFolder(path)) return true;
    if (this.externalPathGate(path) === "deny") return true;
    return kind === "folder"
      ? isExcludedDirectory(path, this.config, this.configDir, this.pluginId)
      : isExcluded(path, this.config, this.configDir, this.pluginId);
  }

  // ---- Scan Cache ----

  private async loadScanCache(): Promise<void> {
    if (this.scanCacheLoaded) return;
    const { scanCacheFile } = getEasySyncPaths(this.configDir, this.pluginId);
    const legacyScanCacheFile = getEasySyncLegacyPaths(
      this.configDir,
      this.pluginId,
    ).scanCacheFile;
    try {
      let json: string;
      try {
        json = await this.vault.adapter.read(scanCacheFile);
      } catch {
        // Public 1.1.3 cache is valid migration input until the state loader
        // has had a chance to copy it into the new runtime tree.
        json = await this.vault.adapter.read(legacyScanCacheFile);
      }
      const parsed: unknown = JSON.parse(json);
      if (
        isRecord(parsed)
        && (
          parsed.format === SCAN_CACHE_FORMAT
          || parsed.format === SCAN_CACHE_LEGACY_FORMAT
        )
        && isRecord(parsed.entries)
      ) {
        this.scanCache = {
          format: SCAN_CACHE_FORMAT,
          entries: Object.fromEntries(
            Object.entries(parsed.entries).filter((entry): entry is [string, ScanCacheEntry] => {
              const value = entry[1];
              return isRecord(value)
                && typeof value.mtime === "number"
                && typeof value.size === "number"
                && typeof value.hash === "string"
                && (value.quickXorHash === undefined || typeof value.quickXorHash === "string")
                && typeof value.binary === "boolean";
            }),
          ),
          histories: parsed.format === SCAN_CACHE_LEGACY_FORMAT
            ? {}
            : this.parseScanCacheHistories(parsed),
        };
      }
    } catch {
      this.scanCache = {
        format: SCAN_CACHE_FORMAT,
        entries: {},
        histories: {},
      };
    }
    this.scanCacheLoaded = true;
    this.scanCacheDirty = false;
    // An already-oversized cache shrinks on load; the dirty flag makes the
    // next successful scan persist the bounded shape.
    this.recountHistoryTotals();
    this.pruneScanCacheHistoriesGlobally();
  }

  private async saveScanCache(): Promise<void> {
    if (!this.scanCacheDirty) return;
    const { scanCacheFile } = getEasySyncPaths(this.configDir, this.pluginId);
    try {
      await this.vault.adapter.write(scanCacheFile, JSON.stringify(this.scanCache));
      this.scanCacheDirty = false;
    } catch {
      // Best-effort — losing the cache is a perf regression, not data loss
    }
  }

  async clearScanCache(): Promise<void> {
    this.scanCache = {
      format: SCAN_CACHE_FORMAT,
      entries: {},
      histories: {},
    };
    this.historyEntryCount = 0;
    this.historyApproxBytes = 0;
    this.scanCacheLoaded = true;
    this.scanCacheDirty = false;
    const { scanCacheFile } = getEasySyncPaths(this.configDir, this.pluginId);
    try { await this.vault.adapter.remove(scanCacheFile); } catch { /* ok */ }
  }

  /**
   * Prior per-path scan observations (newest last). This is the local change
   * history seed: self-computed hash/size/mtime snapshots across sync rounds.
   * History entries survive entry pruning so deleted files keep their last
   * known facts. The chain is bounded per path and append-only across rounds.
   */
  pathHistory(path: string): readonly ScanCacheHistoryEntry[] {
    return this.scanCache.histories[path] ?? [];
  }

  private parseScanCacheHistories(
    parsed: Record<string, unknown>,
  ): Record<string, ScanCacheHistoryEntry[]> {
    const raw = parsed.histories;
    if (!isRecord(raw)) return {};
    const out: Record<string, ScanCacheHistoryEntry[]> = {};
    for (const [path, list] of Object.entries(raw)) {
      if (!Array.isArray(list)) continue;
      const valid: ScanCacheHistoryEntry[] = [];
      for (const value of list) {
        if (
          isRecord(value)
          && typeof value.mtime === "number"
          && typeof value.size === "number"
          && typeof value.hash === "string"
          && (value.quickXorHash === undefined
            || typeof value.quickXorHash === "string")
          && typeof value.binary === "boolean"
          && typeof value.observedAt === "number"
        ) {
          valid.push({
            mtime: value.mtime,
            size: value.size,
            hash: value.hash,
            quickXorHash: value.quickXorHash,
            binary: value.binary,
            observedAt: value.observedAt,
          });
        }
      }
      if (valid.length > 0) {
        out[path] = valid.slice(-SCAN_CACHE_HISTORY_LIMIT);
      }
    }
    return out;
  }

  /** Rebuild the running global history totals from the current cache. */
  private recountHistoryTotals(): void {
    let entryCount = 0;
    let approxBytes = 0;
    for (const history of Object.values(this.scanCache.histories)) {
      for (const entry of history) {
        entryCount += 1;
        approxBytes += scanCacheHistoryEntryBytes(entry);
      }
    }
    this.historyEntryCount = entryCount;
    this.historyApproxBytes = approxBytes;
  }

  /**
   * Bound the aggregate history across all paths.
   *
   * Deleted paths keep their histories (entry-level `cachePrune` must not
   * erase the last known facts), so the number of retained paths has no
   * natural ceiling. Once either global cap is crossed, entries are evicted
   * oldest-first by `observedAt` down to a low-water mark of both caps so the
   * following appends stay O(1) until the headroom is used up.
   */
  private pruneScanCacheHistoriesGlobally(): void {
    if (
      this.historyEntryCount <= SCAN_CACHE_HISTORY_GLOBAL_ENTRY_LIMIT
      && this.historyApproxBytes <= SCAN_CACHE_HISTORY_GLOBAL_BYTE_LIMIT
    ) {
      return;
    }

    const entryTarget = Math.floor(
      SCAN_CACHE_HISTORY_GLOBAL_ENTRY_LIMIT
        * SCAN_CACHE_HISTORY_GLOBAL_LOW_WATER,
    );
    const byteTarget = Math.floor(
      SCAN_CACHE_HISTORY_GLOBAL_BYTE_LIMIT
        * SCAN_CACHE_HISTORY_GLOBAL_LOW_WATER,
    );

    const ordered: Array<{
      path: string;
      index: number;
      entry: ScanCacheHistoryEntry;
    }> = [];
    for (const [path, history] of Object.entries(this.scanCache.histories)) {
      for (let index = 0; index < history.length; index += 1) {
        ordered.push({ path, index, entry: history[index] });
      }
    }
    // Stable sort: equal timestamps evict earlier per-path positions first.
    ordered.sort((left, right) => left.entry.observedAt - right.entry.observedAt);

    let remainingEntries = this.historyEntryCount;
    let remainingBytes = this.historyApproxBytes;
    let evicted = 0;
    for (const candidate of ordered) {
      if (
        remainingEntries <= entryTarget
        && remainingBytes <= byteTarget
      ) {
        break;
      }
      remainingEntries -= 1;
      remainingBytes -= scanCacheHistoryEntryBytes(candidate.entry);
      evicted += 1;
    }
    if (evicted === 0) return;

    const evictedIndexes = new Map<string, Set<number>>();
    for (const victim of ordered.slice(0, evicted)) {
      let indexes = evictedIndexes.get(victim.path);
      if (!indexes) {
        indexes = new Set<number>();
        evictedIndexes.set(victim.path, indexes);
      }
      indexes.add(victim.index);
    }

    const nextHistories: Record<string, ScanCacheHistoryEntry[]> = {};
    for (const [path, history] of Object.entries(this.scanCache.histories)) {
      const indexes = evictedIndexes.get(path);
      if (!indexes) {
        nextHistories[path] = history;
        continue;
      }
      const kept = history.filter((_entry, index) => !indexes.has(index));
      if (kept.length > 0) nextHistories[path] = kept;
    }

    this.scanCache.histories = nextHistories;
    this.historyEntryCount = remainingEntries;
    this.historyApproxBytes = Math.max(0, remainingBytes);
    this.scanCacheDirty = true;
  }

  private cacheProbe(path: string, mtime: number, size: number): ScanCacheEntry | null {
    const entry = this.scanCache.entries[path];
    if (entry && entry.mtime === mtime && entry.size === size) return entry;
    return null;
  }

  private cacheSet(
    path: string,
    mtime: number,
    size: number,
    hash: string,
    quickXorHash: string | undefined,
    binary: boolean,
  ): void {
    const current = this.scanCache.entries[path];
    if (
      current
      && current.mtime === mtime
      && current.size === size
      && current.hash === hash
      && current.quickXorHash === quickXorHash
      && current.binary === binary
    ) {
      return;
    }
    if (current) {
      const history = this.scanCache.histories[path] ?? [];
      const appended = { ...current, observedAt: Date.now() };
      history.push(appended);
      this.historyEntryCount += 1;
      this.historyApproxBytes += scanCacheHistoryEntryBytes(appended);
      if (history.length > SCAN_CACHE_HISTORY_LIMIT) {
        const dropped = history.splice(
          0,
          history.length - SCAN_CACHE_HISTORY_LIMIT,
        );
        for (const entry of dropped) {
          this.historyEntryCount -= 1;
          this.historyApproxBytes -= scanCacheHistoryEntryBytes(entry);
        }
      }
      this.scanCache.histories[path] = history;
      this.pruneScanCacheHistoriesGlobally();
    }
    this.scanCache.entries[path] = { mtime, size, hash, quickXorHash, binary };
    this.scanCacheDirty = true;
  }

  private cachePrune(activePaths: Set<string>): void {
    let removed = false;
    const next: Record<string, ScanCacheEntry> = {};
    for (const path of activePaths) {
      if (this.scanCache.entries[path]) next[path] = this.scanCache.entries[path];
    }
    for (const path of Object.keys(this.scanCache.entries)) {
      if (!activePaths.has(path)) {
        removed = true;
        break;
      }
    }
    if (!removed) return;
    this.scanCache.entries = next;
    this.scanCacheDirty = true;
  }

  /**
   * Scan all non-excluded files in the vault and return LocalFileEntry snapshots.
   */
  async scanAll(): Promise<LocalScanResult> {
    await this.loadScanCache();
    const entries: LocalFileEntry[] = [];
    const skippedLarge: string[] = [];
    const failedPaths: string[] = [];
    const folderScanFailures: string[] = [];
    const folderPaths = new Set<string>();
    const scannedPaths = new Set<string>();
    const observedFilePaths = new Set<string>();
    const scannedDirs = new Set<string>();
    let allFiles: ReturnType<Vault["getFiles"]>;
    try {
      allFiles = this.vault.getFiles();
    } catch (error) {
      this.diag?.warn("scan", "vault file enumeration failed", error);
      return {
        entries,
        folders: [],
        folderScanComplete: false,
        folderScanFailures: ["/"],
        skippedLarge,
        failedPaths: ["/"],
        skippedCount: 0,
        complete: false,
        recoveryCopies: [],
      };
    }
    let skippedCount = 0;
    const recoveryCopies: string[] = [];

    this.collectLoadedFolderPaths(folderPaths, folderScanFailures);

    skippedCount = await this.scanVaultFiles({
      allFiles,
      entries,
      skippedLarge,
      failedPaths,
      scannedPaths,
      observedFilePaths,
      recoveryCopies,
      skippedCount,
    });

    // ── IncludePaths enumeration ──
    this.diag?.log("scan", `includePaths: [${this.config.includePaths.join(', ')}], excludePaths: [${this.config.excludePaths.join(', ')}]`);
    await this.scanIncludePaths(
      entries,
      skippedLarge,
      failedPaths,
      scannedPaths,
      observedFilePaths,
      scannedDirs,
      folderPaths,
      recoveryCopies,
    );

    // ── 库外同步根 ──
    // 保留前缀下若同时存在库内真实目录，虚拟路径会与库内文件撞键；此时
    // fail-closed（整轮中止），交给用户解决冲突，而不是静默排除造成远端删除。
    if (
      this.externalSyncEnabled
      && this.externalRoots.length > 0
      && this.hasVaultExternalPrefixConflict()
    ) {
      failedPaths.push(EXTERNAL_ROOT_PREFIX);
      this.diag?.warn(
        "scan",
        `vault contains a real "${EXTERNAL_ROOT_PREFIX}" directory while external sync roots are configured`,
      );
    } else {
      await this.scanExternalRoots({
        entries,
        skippedLarge,
        failedPaths,
        scannedPaths,
        observedFilePaths,
        scannedDirs,
        folderPaths,
        recoveryCopies,
      });
    }
    for (const path of observedFilePaths) {
      if (this.shouldSyncPath(path)) addParentFolderPaths(path, folderPaths);
    }
    const folderSnapshot = buildFolderSnapshot(folderPaths, observedFilePaths, this);
    if (folderSnapshot.conflicts.length > 0) {
      folderScanFailures.push(...folderSnapshot.conflicts);
      this.diag?.warn(
        "scan",
        `local folder topology rejected — ${folderSnapshot.conflicts.length} normalized path conflict(s)`,
        folderSnapshot.conflicts,
      );
    }
    const pluginEntries = entries.filter((e) => e.path.startsWith(`${this.configDir}/`));
    this.diag?.log(
      "scan",
      `scanAll done — ${entries.length} files (${pluginEntries.length} plugin), ${folderSnapshot.entries.length} folders, ${skippedLarge.length} skipped-large, ${failedPaths.length} file failure(s), ${folderScanFailures.length} folder failure(s)`,
    );
    // ponytail: only log the count — full path listing is verbose and rarely useful

    // An incomplete scan cannot prove a cached path was deleted. Keep the
    // previous cache intact and publish nothing until a healthy scan succeeds.
    if (failedPaths.length === 0) {
      this.cachePrune(scannedPaths);
      await this.saveScanCache();
    }

    return {
      entries,
      folders: folderSnapshot.entries,
      folderScanComplete: failedPaths.length === 0 && folderScanFailures.length === 0,
      folderScanFailures,
      skippedLarge,
      failedPaths,
      skippedCount,
      complete: failedPaths.length === 0,
      recoveryCopies,
    };
  }

  /** 库内真实目录与库外虚拟前缀同名时拒绝本轮同步。 */
  private hasVaultExternalPrefixConflict(): boolean {
    try {
      const vault = this.vault as Vault & {
        getAbstractFileByPath?: (path: string) => unknown;
      };
      return Boolean(vault.getAbstractFileByPath?.(EXTERNAL_ROOT_PREFIX));
    } catch {
      return false;
    }
  }

  private async scanExternalRoots(args: {
    entries: LocalFileEntry[];
    skippedLarge: string[];
    failedPaths: string[];
    scannedPaths: Set<string>;
    observedFilePaths: Set<string>;
    scannedDirs: Set<string>;
    folderPaths: Set<string>;
    recoveryCopies: string[];
  }): Promise<void> {
    if (!this.externalSyncEnabled) return;
    const desktop = hostPlatformFacts.isDesktopApp;
    for (const root of this.externalRoots) {
      if (!root.enabled) continue;
      if (desktop && root.storage === "vault") continue;
      if (!desktop && root.storage !== "vault") continue;
      await this.scanExternalRoot(root, args);
    }
  }

  private async scanExternalRoot(
    root: ExternalSyncRoot,
    args: {
      entries: LocalFileEntry[];
      skippedLarge: string[];
      failedPaths: string[];
      scannedPaths: Set<string>;
      observedFilePaths: Set<string>;
      scannedDirs: Set<string>;
      folderPaths: Set<string>;
      recoveryCopies: string[];
    },
  ): Promise<void> {
    const rootPath = root.remoteSubpath;
    if (this.isPathExcludedByScope(rootPath, "folder")) return;
    let stat;
    try {
      stat = await this.io.stat(rootPath);
    } catch (error) {
      this.diag?.warn("scan", `external root stat failed — ${rootPath}`, error);
      args.failedPaths.push(rootPath);
      return;
    }
    if (!stat) {
      // 挂载文件夹可以尚不存在：由主插件在启用/加载时创建；这里若仍缺失就
      // fail-closed，避免把「文件夹被删掉」误判成空目录后删除云端库外文件。
      this.diag?.warn("scan", `external root is missing — ${rootPath}`);
      args.failedPaths.push(rootPath);
      return;
    }
    if (stat.type !== "folder") {
      this.diag?.warn("scan", `external root is not a folder — ${rootPath}`);
      args.failedPaths.push(rootPath);
      return;
    }
    args.folderPaths.add(rootPath);
    args.scannedDirs.add(rootPath);
    if (root.includePaths.length === 0) {
      await this.scanExternalDir(rootPath, args);
      return;
    }
    for (const relativePath of root.includePaths) {
      await this.scanExternalSelection(
        buildExternalSyncPath(root, relativePath),
        args,
      );
    }
  }

  /**
   * 扫描单个显式选中的库外文件/子目录。
   *
   * 选中项不存在时不记入 failedPaths：根仍在，说明是用户删除或改名，
   * 让计划把远端对应项当作本地删除处理；只有 stat/readdir 的真实错误
   * 才中止本轮。选中项的父文件夹由 buildFolderSnapshot 补齐。
   */
  private async scanExternalSelection(
    path: string,
    args: {
      entries: LocalFileEntry[];
      skippedLarge: string[];
      failedPaths: string[];
      scannedPaths: Set<string>;
      observedFilePaths: Set<string>;
      scannedDirs: Set<string>;
      folderPaths: Set<string>;
      recoveryCopies: string[];
    },
  ): Promise<void> {
    if (args.scannedPaths.has(path) || args.scannedDirs.has(path)) return;
    const external = resolveExternalSyncPath(path, this.externalRoots);
    if (external && external.relativePath) {
      const parts = external.relativePath.split("/");
      for (let depth = 1; depth < parts.length; depth++) {
        const parentPath = buildExternalSyncPath(
          external.root,
          parts.slice(0, depth).join("/"),
        );
        try {
          const parentStat = await this.io.lstat(parentPath);
          if (parentStat?.isSymbolicLink) {
            this.warnExternalSkipped(path, "父目录是符号链接，不参与库外同步");
            return;
          }
        } catch (error) {
          this.diag?.warn(
            "scan",
            `external selection parent lstat failed — ${parentPath}`,
            error,
          );
          args.failedPaths.push(path);
          return;
        }
      }
    }
    let lstat;
    try {
      lstat = await this.io.lstat(path);
    } catch (error) {
      this.diag?.warn("scan", `external selection lstat failed — ${path}`, error);
      args.failedPaths.push(path);
      return;
    }
    if (!lstat) {
      this.diag?.log("scan", `external selection is missing — ${path}`);
      return;
    }
    if (lstat.isSymbolicLink) {
      this.warnExternalSkipped(path, "符号链接不参与库外同步");
      return;
    }
    if (lstat.type === "folder") {
      if (this.isPathExcludedByScope(path, "folder")) return;
      args.folderPaths.add(path);
      args.scannedDirs.add(path);
      await this.scanExternalDir(path, args);
      return;
    }
    await this.scanExternalFile(path, args);
  }

  private async scanExternalDir(
    dirPath: string,
    args: {
      entries: LocalFileEntry[];
      skippedLarge: string[];
      failedPaths: string[];
      scannedPaths: Set<string>;
      observedFilePaths: Set<string>;
      scannedDirs: Set<string>;
      folderPaths: Set<string>;
      recoveryCopies: string[];
    },
  ): Promise<void> {
    let listed;
    try {
      listed = await this.io.readDir(dirPath);
    } catch (error) {
      this.diag?.warn("scan", `external dir list failed — ${dirPath}`, error);
      args.failedPaths.push(dirPath);
      return;
    }
    for (const entry of listed) {
      if (entry.name === EXTERNAL_TMP_DIR_NAME) continue;
      const childPath = `${dirPath}/${entry.name}`;
      if (entry.isSymbolicLink) {
        this.warnExternalSkipped(childPath, "符号链接不参与库外同步");
        continue;
      }
      if (entry.isDirectory) {
        if (this.isPathExcludedByScope(childPath, "folder")) continue;
        args.folderPaths.add(childPath);
        args.scannedDirs.add(childPath);
        await this.scanExternalDir(childPath, args);
        continue;
      }
      if (entry.isFile) {
        await this.scanExternalFile(childPath, args);
      }
    }
  }

  private async scanExternalFile(
    path: string,
    args: {
      entries: LocalFileEntry[];
      skippedLarge: string[];
      failedPaths: string[];
      scannedPaths: Set<string>;
      observedFilePaths: Set<string>;
      recoveryCopies: string[];
    },
  ): Promise<void> {
    if (args.scannedPaths.has(path)) return;
    args.scannedPaths.add(path);
    args.observedFilePaths.add(path);

    if (this.isPathExcludedByScope(path, "file")) {
      if (path.endsWith(EASY_SYNC_RECOVERY_SUFFIX)) args.recoveryCopies.push(path);
      return;
    }
    const fileName = path.slice(path.lastIndexOf("/") + 1);
    const invalidName = findOneDriveInvalidNameIssue(fileName);
    if (invalidName) {
      const reason = invalidName.kind === "char"
        ? `名称包含 OneDrive 不允许的字符 "${invalidName.char}"`
        : invalidName.kind === "trailing-dot"
          ? "名称以点结尾"
          : invalidName.kind === "trailing-space"
            ? "名称以空格结尾"
            : "名称包含控制字符";
      this.warnExternalSkipped(path, reason);
      return;
    }
    if (path.length > MAX_EXTERNAL_SYNC_PATH_LENGTH) {
      this.warnExternalSkipped(path, "路径超过 OneDrive 长度上限");
      return;
    }

    let stat;
    try {
      stat = await this.io.stat(path);
    } catch (error) {
      this.diag?.warn("scan", `external file stat failed — ${path}`, error);
      args.failedPaths.push(path);
      return;
    }
    if (!stat || stat.type !== "file") {
      args.failedPaths.push(path);
      return;
    }
    if (this.isLargeFile(path, stat.size)) {
      args.skippedLarge.push(path);
      return;
    }

    const cached = stat.size === 0
      ? null
      : this.cacheProbe(path, stat.mtime ?? 0, stat.size);
    if (cached) {
      args.entries.push({
        path,
        size: stat.size,
        mtime: stat.mtime ?? 0,
        hash: cached.hash,
        ...(cached.quickXorHash ? { quickXorHash: cached.quickXorHash } : {}),
        binary: cached.binary,
      });
      return;
    }

    let content: ArrayBuffer;
    try {
      content = await this.io.readBinary(path);
    } catch {
      args.failedPaths.push(path);
      return;
    }
    const hash = await sha256Hex(content);
    const quickXorHash = quickXorHashBase64(content);
    const size = resolveScannedFileSize(stat.size, content.byteLength);
    if (this.isLargeFile(path, size)) {
      args.skippedLarge.push(path);
      return;
    }
    const binary = size > 0 ? isBinary(content) : false;
    args.entries.push({
      path,
      size,
      mtime: stat.mtime ?? 0,
      hash,
      quickXorHash,
      binary,
    });
    this.cacheSet(path, stat.mtime ?? 0, size, hash, quickXorHash, binary);
  }

  private warnExternalSkipped(path: string, reason: string): void {
    if (this.externalInvalidNameWarned.has(path)) return;
    this.externalInvalidNameWarned.add(path);
    this.diag?.warn("scan", `external path skipped — ${reason}`, { path });
  }

  /** Scan every file enumerated by the vault index for one scan round.
   *  Exclusion, cache probe, size ceiling, content read, hashing and the
   *  cache write keep the exact order and continue semantics of the inline
   *  loop this method replaces. */
  private async scanVaultFiles(args: {
    allFiles: ReturnType<Vault["getFiles"]>;
    entries: LocalFileEntry[];
    skippedLarge: string[];
    failedPaths: string[];
    scannedPaths: Set<string>;
    observedFilePaths: Set<string>;
    recoveryCopies: string[];
    skippedCount: number;
  }): Promise<number> {
    const { allFiles, entries, skippedLarge, failedPaths, scannedPaths, observedFilePaths, recoveryCopies } = args;
    let { skippedCount } = args;
    let fileCount = 0;
    for (const file of allFiles) {
      const path = file.path;
      // 移动端挂载文件夹由 scanExternalRoots 以 `_external/...` 路径扫描，
      // 普通库路径不再参与，避免同一文件生成两份同步键。
      if (this.isPathInMobileMountFolder(path)) continue;
      scannedPaths.add(path);
      observedFilePaths.add(path);

      if (this.isPathExcludedByScope(path, "file")) {
        if (path.endsWith(EASY_SYNC_RECOVERY_SUFFIX)) recoveryCopies.push(path);
        if (!isPathExcludedByFolders(path, this.config.excludedFolders)) {
          skippedCount++;
        }
        continue;
      }

      let stat: { size: number; mtime?: number } | null | undefined = file.stat;
      if (!stat) {
        try {
          stat = await this.io.stat(path);
        } catch (error) {
          this.diag?.warn("scan", `stat failed for "${path}"`, error);
        }
      }
      if (!stat) {
        failedPaths.push(path);
        continue;
      }

      if (this.isLargeFile(path, stat.size)) {
        skippedLarge.push(path);
        continue;
      }

      // A zero stat size is not probe-trusted: a persisted cache entry may
      // pin size 0 for non-empty bytes (fresh-file quirk), so read fresh.
      const cached = stat.size === 0
        ? null
        : this.cacheProbe(path, stat.mtime ?? 0, stat.size);
      if (cached) {
        entries.push({
          path,
          size: stat.size,
          mtime: stat.mtime ?? 0,
          hash: cached.hash,
          ...(cached.quickXorHash ? { quickXorHash: cached.quickXorHash } : {}),
          binary: cached.binary,
        });
        continue;
      }

      let content: ArrayBuffer;
      try {
        content = await this.io.readBinary(path);
      } catch {
        // Track failed paths — scan is incomplete, destructive actions
        // (DeleteRemote, ConfirmLocalDelete) must be blocked this round.
        failedPaths.push(path);
        continue;
      }

      const hash = await sha256Hex(content);
      const quickXorHash = quickXorHashBase64(content);
      const size = resolveScannedFileSize(stat.size, content.byteLength);
      if (this.isLargeFile(path, size)) {
        skippedLarge.push(path);
        continue;
      }
      const binary = size > 0 ? isBinary(content) : false;
      entries.push({ path, size, mtime: stat.mtime ?? 0, hash, quickXorHash, binary });
      this.cacheSet(path, stat.mtime ?? 0, size, hash, quickXorHash, binary);

      // P1: yield to UI thread every N files (per Obsidian performance docs)
      if (++fileCount % SCAN_SLEEP_EVERY === 0) await sleep(0);
    }
    return skippedCount;
  }

  /** Enumerate paths listed in config.includePaths that are NOT
   *  covered by vault.getFiles() (for example config-dir subtrees).
   *
   *  Directory paths (ending with /) are scanned recursively;
   *  single file paths are scanned directly. */
  private async scanIncludePaths(
    entries: LocalFileEntry[],
    skippedLarge: string[],
    failedPaths: string[],
    scannedPaths: Set<string>,
    observedFilePaths: Set<string>,
    scannedDirs: Set<string>,
    folderPaths: Set<string>,
    recoveryCopies: string[],
  ): Promise<void> {
    for (const prefix of this.config.includePaths) {
      if (prefix.endsWith("/")) {
        await this.scanDir(
          prefix,
          entries,
          skippedLarge,
          failedPaths,
          scannedPaths,
          observedFilePaths,
          scannedDirs,
          folderPaths,
          true,
          recoveryCopies,
        );
      } else {
        await this.scanSinglePath(
          prefix,
          entries,
          skippedLarge,
          failedPaths,
          scannedPaths,
          observedFilePaths,
        );
      }
    }
  }

  /** Scan a single file path (not a directory). Used for includePaths that
   *  point to individual config files inside the vault config dir. */
  private async scanSinglePath(
    filePath: string,
    entries: LocalFileEntry[],
    skippedLarge: string[],
    failedPaths: string[],
    scannedPaths: Set<string>,
    observedFilePaths: Set<string>,
  ): Promise<void> {
    if (scannedPaths.has(filePath)) return;
    scannedPaths.add(filePath);

    if (this.isPathExcludedByScope(filePath, "file")) return;

    let stat;
    try {
      stat = await this.io.stat(filePath);
    } catch (error) {
      this.diag?.warn("scan", `stat failed for "${filePath}"`, error);
      failedPaths.push(filePath);
      return;
    }
    if (!stat) {
      // An include path can legitimately point at a config file that does not
      // exist locally (bookmarks.json with bookmark sync enabled). Keep the
      // first warning, suppress the per-cycle repeats, and re-arm once the
      // file is observed again (below).
      if (!this.statNullSinglePathWarned.has(filePath)) {
        this.statNullSinglePathWarned.add(filePath);
        this.diag?.warn(
          "scan",
          `stat returned null for "${filePath}", skipping`,
        );
      }
      return;
    }
    observedFilePaths.add(filePath);
    this.statNullSinglePathWarned.delete(filePath);

    if (this.isLargeFile(filePath, stat.size)) {
      skippedLarge.push(filePath);
      return;
    }

    // A zero stat size is not probe-trusted (fresh-file quirk): read fresh.
    const cached = stat.size === 0
      ? null
      : this.cacheProbe(filePath, stat.mtime ?? 0, stat.size);
    if (cached) {
      entries.push({
        path: filePath,
        size: stat.size,
        mtime: stat.mtime ?? 0,
        hash: cached.hash,
        ...(cached.quickXorHash ? { quickXorHash: cached.quickXorHash } : {}),
        binary: cached.binary,
      });
      return;
    }

    let content: ArrayBuffer;
    try {
      content = await this.io.readBinary(filePath);
    } catch {
      failedPaths.push(filePath);
      return;
    }

    const hash = await sha256Hex(content);
    const quickXorHash = quickXorHashBase64(content);
    const size = resolveScannedFileSize(stat.size, content.byteLength);
    if (this.isLargeFile(filePath, size)) {
      skippedLarge.push(filePath);
      return;
    }
    const binary = size > 0 ? isBinary(content) : false;
    entries.push({
      path: filePath,
      size,
      mtime: stat.mtime ?? 0,
      hash,
      quickXorHash,
      binary,
    });
    this.cacheSet(filePath, stat.mtime ?? 0, size, hash, quickXorHash, binary);
  }

  /** Recursively list and scan files under `dirPath` via vault.adapter.
   *
   *  The caller may pass a trailing slash (from includePaths) —
   *  it is stripped so `${base}/${name}` never produces double slashes,
   *  which would break OneDrive API URLs after encodeUrlPath splits on `/`. */
  private async scanDir(
    dirPath: string,
    entries: LocalFileEntry[],
    skippedLarge: string[],
    failedPaths: string[],
    scannedPaths: Set<string>,
    observedFilePaths: Set<string>,
    scannedDirs: Set<string>,
    folderPaths: Set<string>,
    allowMissingRoot = false,
    recoveryCopies?: string[],
  ): Promise<void> {
    // Normalize: strip trailing slash(es) so path construction is clean
    const base = dirPath.replace(/\/+$/, "");
    if (scannedDirs.has(base) || this.isPathExcludedByScope(base, "folder")) return;
    scannedDirs.add(base);

    // Explicitly included config directories such as themes/ and snippets/
    // are optional and may not exist yet. A confirmed absence is a complete,
    // empty local subtree; an uncertain existence check must still fail closed.
    if (allowMissingRoot) {
      let exists: boolean;
      try {
        exists = await this.io.exists(base);
      } catch (error) {
        this.diag?.warn("scan", `scanDir("${base}") — existence check failed`, error);
        failedPaths.push(base);
        return;
      }
      if (!exists) {
        this.diag?.log("scan", `scanDir("${base}") → directory absent, treating as empty`);
        return;
      }
    }

    let listed: { files: string[]; folders: string[] };
    try {
      listed = await this.io.list(base);
      folderPaths.add(base);
      this.diag?.log("scan", `scanDir("${base}") → ${listed.files.length} files, ${listed.folders.length} folders: [${listed.files.join(', ')}]`);
    } catch (err) {
      this.diag?.warn("scan", `scanDir("${base}") — list failed`, err);
      failedPaths.push(base);
      return;
    }

    await this.scanListedFiles({
      base,
      listed,
      entries,
      skippedLarge,
      failedPaths,
      scannedPaths,
      observedFilePaths,
      recoveryCopies,
    });

    for (const sub of listed.folders) {
      const path = normalizeListedPath(base, sub);
      await this.scanDir(
        path,
        entries,
        skippedLarge,
        failedPaths,
        scannedPaths,
        observedFilePaths,
        scannedDirs,
        folderPaths,
        false,
        recoveryCopies,
      );
    }
  }

  /** Scan the files listed for one directory `base`.
   *
   *  Exclusion, stat, size ceiling, content read, hashing and the cache
   *  write keep the exact order and continue semantics of the inline loop
   *  this method replaces; every entry, skip and failure is appended to
   *  the caller-owned collections passed by reference. */
  private async scanListedFiles(args: {
    base: string;
    listed: { files: string[]; folders: string[] };
    entries: LocalFileEntry[];
    skippedLarge: string[];
    failedPaths: string[];
    scannedPaths: Set<string>;
    observedFilePaths: Set<string>;
    recoveryCopies: string[] | undefined;
  }): Promise<void> {
    const { base, listed, entries, skippedLarge, failedPaths, scannedPaths, observedFilePaths, recoveryCopies } = args;
    for (const file of listed.files) {
      const path = normalizeListedPath(base, file);
      if (scannedPaths.has(path)) continue;
      scannedPaths.add(path);
      observedFilePaths.add(path);

      if (this.isPathExcludedByScope(path, "file")) {
        if (path.endsWith(EASY_SYNC_RECOVERY_SUFFIX)) recoveryCopies?.push(path);
        if (path.endsWith("/data.json")) {
          this.diag?.log("scan", `isExcluded("${path}") → true (/data.json, self-referential protection)`);
        }
        continue;
      }

      let stat;
      try {
        stat = await this.io.stat(path);
      } catch (error) {
        this.diag?.warn("scan", `stat failed for "${path}"`, error);
        failedPaths.push(path);
        continue;
      }
      if (!stat) {
        this.diag?.warn("scan", `stat returned null for "${path}", marking scan incomplete`);
        failedPaths.push(path);
        continue;
      }

      if (this.isLargeFile(path, stat.size)) {
        skippedLarge.push(path);
        continue;
      }

      // A zero stat size is not probe-trusted (fresh-file quirk): read fresh.
      const cached = stat.size === 0
        ? null
        : this.cacheProbe(path, stat.mtime ?? 0, stat.size);
      if (cached) {
        entries.push({
          path,
          size: stat.size,
          mtime: stat.mtime ?? 0,
          hash: cached.hash,
          ...(cached.quickXorHash ? { quickXorHash: cached.quickXorHash } : {}),
          binary: cached.binary,
        });
        continue;
      }

      let content: ArrayBuffer;
      try {
        content = await this.io.readBinary(path);
      } catch {
        failedPaths.push(path);
        continue;
      }

      const hash = await sha256Hex(content);
      const quickXorHash = quickXorHashBase64(content);
      const size = resolveScannedFileSize(stat.size, content.byteLength);
      if (this.isLargeFile(path, size)) {
        skippedLarge.push(path);
        continue;
      }
      const binary = size > 0 ? isBinary(content) : false;
      entries.push({ path, size, mtime: stat.mtime ?? 0, hash, quickXorHash, binary });
      this.cacheSet(path, stat.mtime ?? 0, size, hash, quickXorHash, binary);
    }
  }

  private collectLoadedFolderPaths(
    folderPaths: Set<string>,
    folderScanFailures: string[],
  ): void {
    const observedVault = this.vault as Vault & {
      getAllLoadedFiles?: Vault["getAllLoadedFiles"];
    };
    if (typeof observedVault.getAllLoadedFiles !== "function") {
      folderScanFailures.push("/");
      this.diag?.warn("scan", "vault folder enumeration is unavailable");
      return;
    }
    let loaded: ReturnType<Vault["getAllLoadedFiles"]>;
    try {
      loaded = observedVault.getAllLoadedFiles.call(observedVault);
    } catch (error) {
      folderScanFailures.push("/");
      this.diag?.warn("scan", "vault folder enumeration failed", error);
      return;
    }
    for (const entry of loaded) {
      if (!(entry instanceof TFolder)) continue;
      const path = normalizeVaultRelativePath(entry.path);
      if (this.shouldSyncFolderPath(path)) folderPaths.add(path);
    }
  }

  /** Read the current local version for a write-time compare-and-swap check.
   *  Missing and unreadable are never conflated. */
  async inspectFile(
    path: string,
    options: Readonly<{ allowExcludedForRecovery?: boolean }> = {},
  ): Promise<LocalFileInspection> {
    if (
      !options.allowExcludedForRecovery
      && this.isPathExcludedByScope(path, "file")
    ) {
      return { status: "uncertain", reason: "excluded" };
    }

    let stat;
    try {
      stat = await this.io.stat(path);
    } catch {
      return { status: "uncertain", reason: "stat" };
    }
    if (!stat) return { status: "missing" };
    if (this.isLargeFile(path, stat.size)) {
      return { status: "uncertain", reason: "too-large" };
    }

    let content: ArrayBuffer;
    try {
      content = await this.io.readBinary(path);
    } catch {
      return { status: "uncertain", reason: "read" };
    }

    const hash = await sha256Hex(content);
    const quickXorHash = quickXorHashBase64(content);
    const size = resolveScannedFileSize(stat.size, content.byteLength);
    if (this.isLargeFile(path, size)) {
      return { status: "uncertain", reason: "too-large" };
    }
    const binary = size > 0 ? isBinary(content) : false;
    return {
      status: "present",
      entry: {
        path,
        size,
        mtime: stat.mtime ?? 0,
        hash,
        quickXorHash,
        binary,
      },
    };
  }

  /** Read-only, content-free version probe. It applies the same exclusion and
   *  size gates as `inspectFile` and reads the same `adapter.stat` facts, but
   *  never reads or hashes the bytes. The confirm-delete wave uses it directly
   *  before each local erase (2026-10-26) so the window between the reviewed
   *  SHA-256 guard and one irreversible erase is a single stat, not the whole
   *  wave. It is a supplementary mtime+size gate, not a content proof. */
  async inspectFileStat(path: string): Promise<LocalFileStatInspection> {
    if (this.isPathExcludedByScope(path, "file")) {
      return { status: "uncertain", reason: "excluded" };
    }
    let stat;
    try {
      stat = await this.io.stat(path);
    } catch {
      return { status: "uncertain", reason: "stat" };
    }
    if (!stat) return { status: "missing" };
    if (this.isLargeFile(path, stat.size)) {
      return { status: "uncertain", reason: "too-large" };
    }
    return { status: "present", size: stat.size, mtime: stat.mtime ?? 0 };
  }
}

function normalizeListedPath(base: string, entry: string): string {
  const normalized = entry.replace(/\/+$/, "");
  return normalized.startsWith(`${base}/`) ? normalized : `${base}/${normalized}`;
}

/**
 * Entry size must describe the same bytes the hash was taken from. Android
 * can report stat.size 0 for a file written moments ago while readBinary
 * already returns the full bytes; trusting stat there produces an entry of
 * {size 0, hash of full content}, which the upload receipt gate later
 * rejects — the plugin's own successful receipt becomes unrecordable and
 * the mutation ledger blocks (2026-09-13 mobile incident, diagnostic report
 * 142823). A genuinely empty file reads back empty, so only the non-empty
 * divergence is corrected; any stat/content disagreement with stat.size > 0
 * stays guarded by the transfer-time hash check.
 */
function resolveScannedFileSize(statSize: number, contentByteLength: number): number {
  return statSize === 0 && contentByteLength > 0 ? contentByteLength : statSize;
}

function addParentFolderPaths(filePath: string, target: Set<string>): void {
  const parts = normalizeVaultRelativePath(filePath).split("/");
  parts.pop();
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    target.add(current);
  }
}

function buildFolderSnapshot(
  candidates: ReadonlySet<string>,
  observedFiles: ReadonlySet<string>,
  scanner: Pick<LocalScanner, "shouldSyncFolderPath" | "shouldSyncPath">,
): { entries: LocalFolderEntry[]; conflicts: string[] } {
  const byNormalizedPath = new Map<string, string>();
  const conflicts = new Set<string>();
  const candidatesWithParents = new Set(candidates);
  for (const candidate of candidates) {
    addParentFolderPaths(`${candidate}/__folder_snapshot__`, candidatesWithParents);
  }
  for (const candidate of candidatesWithParents) {
    const path = normalizeVaultRelativePath(candidate);
    if (!path || !scanner.shouldSyncFolderPath(path)) continue;
    const key = normalizeTopologyPath(path);
    const previous = byNormalizedPath.get(key);
    if (previous && previous !== path) {
      conflicts.add(previous);
      conflicts.add(path);
      continue;
    }
    byNormalizedPath.set(key, path);
  }
  for (const candidate of observedFiles) {
    const path = normalizeVaultRelativePath(candidate);
    if (!path || !scanner.shouldSyncPath(path)) continue;
    if (byNormalizedPath.has(normalizeTopologyPath(path))) {
      conflicts.add(path);
      conflicts.add(byNormalizedPath.get(normalizeTopologyPath(path))!);
    }
  }
  return {
    entries: [...byNormalizedPath.values()]
      .sort(comparePath)
      .map((path) => ({ path })),
    conflicts: [...conflicts].sort(comparePath),
  };
}

function comparePath(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeTopologyPath(path: string): string {
  return path.normalize("NFC").toLocaleLowerCase("en-US");
}

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => compatSetTimeout(() => resolve(), ms));
}
