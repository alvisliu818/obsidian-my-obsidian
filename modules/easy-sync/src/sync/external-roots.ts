/**
 * 库外同步根 —— 纯逻辑。
 *
 * Easy Sync 的同步路径空间始终是「库相对路径」。库外目录通过一个保留前缀
 * `_external/` 映射进同一空间：
 *
 *   磁盘 D:\Data\Notes\a.md  →  同步路径 _external/Notes/a.md
 *
 * 这样扫描快照、状态键、计划项和 OneDrive 路径（files/ 下的子路径）都不需要
 * 新增维度。本文件只做路径与配置校验，不碰 fs / vault / DOM，便于单测。
 */

/** 库外同步根保留前缀；库内真实目录使用同名会被拒绝。 */
export const EXTERNAL_ROOT_PREFIX = "_external";

/** 库外根的下载临时目录名；扫描时整体跳过。 */
export const EXTERNAL_TMP_DIR_NAME = ".easy-sync-tmp";

/** OneDrive 单条路径上限（留出余量）。 */
export const MAX_EXTERNAL_SYNC_PATH_LENGTH = 400;

/** 移动端库内挂载文件夹的默认值。 */
export const DEFAULT_EXTERNAL_MOBILE_FOLDER = "external";

/** 一个库外同步根。 */
export interface ExternalSyncRoot {
  /** 稳定 id；重命名挂载不影响同步路径。 */
  id: string;
  /**
   * 磁盘绝对路径（Windows `D:\Data\Notes`，POSIX `/data/notes`）；
   * 移动端库内挂载时为库相对路径（如 `external`）。
   */
  absPath: string;
  /** 显示名。 */
  label: string;
  /** 完整同步前缀，始终以 `_external/` 开头，不含末尾斜杠。 */
  remoteSubpath: string;
  /**
   * 根内相对路径白名单；空数组表示同步整个根。
   *
   * 例如根 `D:\Data`、`remoteSubpath=_external/Data` 时，
   * `includePaths=["Notes/a.md"]` 只扫描 `D:\Data\Notes\a.md`；
   * 扫描路径仍是 `_external/Data/Notes/a.md`，远端布局不因收窄范围改变。
   */
  includePaths: string[];
  /** 该根是否参与同步。 */
  enabled: boolean;
  /**
   * 存储位置；省略时按桌面端设备绝对路径处理。
   * `vault` 表示移动端库内挂载：`absPath`/`vaultFolder` 是库相对路径，
   * 读写走 Obsidian `DataAdapter`，不触碰 Node fs。
   */
  storage?: "device" | "vault";
  /** `storage=vault` 时实际使用的库内文件夹。 */
  vaultFolder?: string;
}

/** Windows 文件名非法字符（含控制字符）。 */
const INVALID_SEGMENT_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;

/** 单个路径段的长度上限，给 OneDrive / Windows 留余量。 */
const MAX_SEGMENT_LENGTH = 80;

/** 去掉首尾斜杠并把反斜杠归一为正斜杠。 */
export function normalizeSyncSlashPath(value: string): string {
  return value
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

/**
 * 把用户输入规范成合法 remoteSubpath（`_external/...`）。
 * 非法（空、`.`/`..` 段、未以保留前缀开头）时返回 null。
 */
export function normalizeExternalSubpath(raw: string): string | null {
  const normalized = normalizeSyncSlashPath(raw);
  if (!normalized) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return null;
  }
  if (segments[0] !== EXTERNAL_ROOT_PREFIX) return null;
  if (segments.length < 2) return null;
  return segments.join("/");
}

/**
 * 规范化移动端库内挂载文件夹：库相对路径、非绝对路径、不能落在
 * `_external` 保留前缀下，也不能含 `.`/`..` 段。空输入返回 null。
 */
export function normalizeExternalMobileFolder(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return null;
  }
  const normalized = normalizeSyncSlashPath(trimmed);
  if (!normalized) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return null;
  }
  if (segments[0].toLowerCase() === EXTERNAL_ROOT_PREFIX) return null;
  return segments.join("/");
}

/** 把任意显示名净化为一个可用的路径段。 */
export function safeExternalSegment(raw: string, fallback = "external"): string {
  const cleaned = raw
    .replace(INVALID_SEGMENT_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, MAX_SEGMENT_LENGTH);
  return cleaned || fallback;
}

/**
 * 镜像模式：把本地绝对路径映射到 `_external/...` 下的稳定层级。
 * 盘符冒号被去掉；UNC 主机名与共享名各占一段。
 */
export function mirrorSubpathFromAbsPath(absPath: string): string | null {
  const raw = absPath.trim();
  if (!raw) return null;
  let segments: string[];
  if (/^[A-Za-z]:[\\/]/.test(raw)) {
    const drive = raw.slice(0, 1).toUpperCase();
    segments = [drive, ...raw.slice(2).split(/[\\/]+/)];
  } else if (raw.startsWith("\\\\")) {
    segments = raw.slice(2).split(/[\\/]+/);
  } else if (raw.startsWith("/")) {
    segments = raw.slice(1).split(/[\\/]+/);
  } else {
    return null;
  }
  const cleaned = segments
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .map((segment) => safeExternalSegment(segment))
    .filter(Boolean);
  if (cleaned.length === 0) return null;
  return [EXTERNAL_ROOT_PREFIX, ...cleaned].join("/");
}

/** 默认模式：`_external/<安全挂载名>`；与既有根重名时追加 `-2`、`-3`… */
export function defaultRemoteSubpath(
  label: string,
  existing: readonly ExternalSyncRoot[],
): string {
  const base = `${EXTERNAL_ROOT_PREFIX}/${safeExternalSegment(label)}`;
  const taken = new Set(existing.map((root) => root.remoteSubpath.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let index = 2; index < 10_000; index++) {
    const candidate = `${base}-${index}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/** 同步路径 = remoteSubpath + 根内相对路径。 */
export function buildExternalSyncPath(
  root: Pick<ExternalSyncRoot, "remoteSubpath">,
  relativePath: string,
): string {
  const rel = normalizeSyncSlashPath(relativePath);
  return rel ? `${root.remoteSubpath}/${rel}` : root.remoteSubpath;
}

/** 根内相对路径（正斜杠，无首尾斜杠）；根自身返回空串，不在根下返回 null。 */
export function relativePathUnderExternalRoot(
  rootAbsPath: string,
  absPath: string,
): string | null {
  const root = rootAbsPath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const target = absPath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!root || !target) return null;
  const rootKey = root.toLowerCase();
  const targetKey = target.toLowerCase();
  if (targetKey === rootKey) return "";
  if (!targetKey.startsWith(`${rootKey}/`)) return null;
  const relative = target.slice(root.length).replace(/^\/+/, "");
  return normalizeExternalRelativePath(relative);
}

/**
 * 规范化根内相对路径。空串、绝对路径、`.`/`..` 段都拒绝。
 * 该函数只处理路径形状，不检查文件是否存在。
 */
export function normalizeExternalRelativePath(raw: string): string | null {
  const normalized = normalizeSyncSlashPath(raw);
  if (!normalized) return null;
  if (/^[A-Za-z]:/.test(normalized) || normalized.startsWith("//")) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return null;
  }
  return segments.join("/");
}

/**
 * 规范化根的 includePaths：过滤非法项、去重，并把已被父目录覆盖的子路径折叠掉。
 * 结果保留用户添加顺序；路径比较大小写不敏感。
 */
export function normalizeExternalIncludePaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const kept: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const path = normalizeExternalRelativePath(item);
    if (!path) continue;
    if (kept.some((existing) => isPathUnderSubpath(path, existing))) continue;
    for (let index = kept.length - 1; index >= 0; index--) {
      if (isPathUnderSubpath(kept[index], path)) kept.splice(index, 1);
    }
    if (!kept.some((existing) => existing.toLowerCase() === path.toLowerCase())) {
      kept.push(path);
    }
  }
  return kept;
}

/**
 * 同步路径是否落在根的当前范围。
 *
 * `includePaths` 为空时整根同步；否则只允许：
 * - 选中路径本身及其后代；
 * - 选中路径的祖先目录（远端拓扑需要这些父文件夹）；
 * - 根路径本身。
 * 兄弟目录/文件一律不命中，用于把“取消选择”保护成远端不删除。
 */
export function isPathInExternalRootScope(
  root: Pick<ExternalSyncRoot, "remoteSubpath" | "includePaths">,
  path: string,
): boolean {
  if (!isPathUnderSubpath(path, root.remoteSubpath)) return false;
  const includePaths = root.includePaths ?? [];
  if (includePaths.length === 0) return true;
  const scopePaths = includePaths
    .map((relativePath) => buildExternalSyncPath(root, relativePath))
    .filter(Boolean);
  return scopePaths.some(
    (scopePath) =>
      isPathUnderSubpath(path, scopePath)
      || isPathUnderSubpath(scopePath, path),
  );
}

/** 同步路径是否落在保留前缀下（大小写不敏感）。 */
export function isExternalPrefixPath(path: string): boolean {
  const normalized = normalizeSyncSlashPath(path).toLowerCase();
  return normalized === EXTERNAL_ROOT_PREFIX
    || normalized.startsWith(`${EXTERNAL_ROOT_PREFIX}/`);
}

/** `path` 是否等于 `subpath` 或位于其下（大小写不敏感，路径边界匹配）。 */
export function isPathUnderSubpath(path: string, subpath: string): boolean {
  const normalizedPath = normalizeSyncSlashPath(path).toLowerCase();
  const normalizedSubpath = normalizeSyncSlashPath(subpath).toLowerCase();
  if (!normalizedSubpath) return false;
  return normalizedPath === normalizedSubpath
    || normalizedPath.startsWith(`${normalizedSubpath}/`);
}

/** 路径是否命中已停用根留下的保护前缀。 */
export function isPathProtectedByRetiredPrefix(
  path: string,
  retiredPrefixes: readonly string[],
): boolean {
  return retiredPrefixes.some((prefix) => isPathUnderSubpath(path, prefix));
}

export interface ResolvedExternalPath {
  root: ExternalSyncRoot;
  /** 根内相对路径（正斜杠，无首尾斜杠；根自身为空串）。 */
  relativePath: string;
  /** 磁盘绝对路径；`storage=vault` 时是库内挂载路径。 */
  absPath: string;
}

/** 根内相对路径拼成原生绝对路径。 */
export function toAbsolutePath(
  root: Pick<ExternalSyncRoot, "absPath">,
  relativePath: string,
): string {
  const rel = normalizeSyncSlashPath(relativePath);
  const base = root.absPath.replace(/[\\/]+$/, "");
  if (!rel) return base;
  const separator = base.includes("\\") ? "\\" : "/";
  return `${base}${separator}${rel.split("/").join(separator)}`;
}

/**
 * 把一个同步路径解析到库外根。
 *
 * 取最长前缀匹配（防御性：正常配置已拒绝嵌套根）；大小写不敏感比较，
 * 返回的 root 与 relativePath 保留原始大小写。
 */
export function resolveExternalSyncPath(
  path: string,
  roots: readonly ExternalSyncRoot[],
): ResolvedExternalPath | null {
  const normalized = normalizeSyncSlashPath(path);
  if (!normalized) return null;
  let best: ExternalSyncRoot | null = null;
  for (const root of roots) {
    if (!isPathUnderSubpath(normalized, root.remoteSubpath)) continue;
    if (!best || root.remoteSubpath.length > best.remoteSubpath.length) {
      best = root;
    }
  }
  if (!best) return null;
  const prefixLength = normalizeSyncSlashPath(best.remoteSubpath).length;
  const relativePath = normalized.slice(prefixLength).replace(/^\/+/, "");
  return {
    root: best,
    relativePath,
    absPath: toAbsolutePath(best, relativePath),
  };
}

/** 绝对路径是否在库根之下（大小写与分隔符不敏感）。 */
export function isAbsPathInsideVault(absPath: string, vaultBasePath: string): boolean {
  const normalize = (value: string): string =>
    value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const target = normalize(absPath);
  const base = normalize(vaultBasePath);
  return Boolean(base) && (target === base || target.startsWith(`${base}/`));
}

/** 是否是绝对路径（Windows 盘符 / UNC / POSIX 根）。 */
export function isAbsoluteLocalPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value)
    || value.startsWith("\\\\")
    || value.startsWith("/");
}

export type ExternalRootValidation =
  | { ok: true }
  | { ok: false; reason: string };

/** 载入 data.json 时规范化库外根：过滤非法项、按路径/前缀去重。 */
export function normalizeExternalSyncRoots(value: unknown): ExternalSyncRoot[] {
  if (!Array.isArray(value)) return [];
  const roots: ExternalSyncRoot[] = [];
  const seenAbs = new Set<string>();
  const seenSubpath = new Set<string>();
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    // 移动端库内挂载是运行时合成根，不进入桌面端持久化列表。
    if (record.storage === "vault") continue;
    const absPath = typeof record.absPath === "string"
      ? record.absPath.trim()
      : "";
    if (!isAbsoluteLocalPath(absPath)) continue;
    const remoteSubpath = normalizeExternalSubpath(
      typeof record.remoteSubpath === "string" ? record.remoteSubpath : "",
    );
    if (!remoteSubpath) continue;
    const absKey = absPath.replace(/[\\/]+$/, "").toLowerCase();
    const subpathKey = remoteSubpath.toLowerCase();
    if (seenAbs.has(absKey) || seenSubpath.has(subpathKey)) continue;
    seenAbs.add(absKey);
    seenSubpath.add(subpathKey);
    roots.push({
      id: typeof record.id === "string" && record.id
        ? record.id
        : `external-${roots.length + 1}`,
      absPath,
      label: typeof record.label === "string" && record.label.trim()
        ? record.label.trim()
        : absPath.split(/[\\/]/).filter(Boolean).pop() || "external",
      remoteSubpath,
      includePaths: normalizeExternalIncludePaths(record.includePaths),
      enabled: record.enabled !== false,
    });
  }
  return roots;
}

/** 载入 data.json 时规范化退休前缀。 */
export function normalizeRetiredExternalPrefixes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const prefixes: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const subpath = normalizeExternalSubpath(item);
    if (!subpath) continue;
    const key = subpath.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    prefixes.push(subpath);
  }
  return prefixes;
}

/**
 * 添加/修改库外根时的完整校验（库内同名目录冲突由调用方通过 vault API 检查，
 * 以 `vaultPrefixConflict` 传入）。
 */
export function validateExternalRoot(args: {
  absPath: string;
  remoteSubpath: string;
  existingRoots: readonly ExternalSyncRoot[];
  /** 与本次编辑的根同 id 时忽略自身。 */
  editingId?: string;
  vaultBasePath?: string;
  vaultPrefixConflict?: boolean;
}): ExternalRootValidation {
  const absPath = args.absPath.trim();
  if (!isAbsoluteLocalPath(absPath)) {
    return { ok: false, reason: "需要绝对路径" };
  }
  if (args.vaultBasePath && isAbsPathInsideVault(absPath, args.vaultBasePath)) {
    return { ok: false, reason: "不能选择 Obsidian 库内的目录" };
  }
  if (args.vaultPrefixConflict) {
    return {
      ok: false,
      reason: `库内已存在 ${EXTERNAL_ROOT_PREFIX} 目录，无法作为库外同步根`,
    };
  }
  const subpath = normalizeExternalSubpath(args.remoteSubpath);
  if (!subpath) {
    return {
      ok: false,
      reason: `远端路径必须以 ${EXTERNAL_ROOT_PREFIX}/ 开头，且不能包含 . 或 .. 段`,
    };
  }
  const others = args.existingRoots.filter((root) => root.id !== args.editingId);
  const normalizedAbs = absPath.replace(/[\\/]+$/, "").toLowerCase();
  for (const root of others) {
    if (root.absPath.replace(/[\\/]+$/, "").toLowerCase() === normalizedAbs) {
      return { ok: false, reason: "该目录已在库外同步根列表中" };
    }
    if (
      isPathUnderSubpath(subpath, root.remoteSubpath)
      || isPathUnderSubpath(root.remoteSubpath, subpath)
    ) {
      return { ok: false, reason: "远端路径与已有同步根重叠" };
    }
  }
  return { ok: true };
}
