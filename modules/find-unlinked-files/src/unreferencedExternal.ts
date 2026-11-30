/**
 * 库外（虚拟文档树挂载）的链接索引与未引用扫描。
 *
 * Obsidian 只给库内文件建链接索引，库外文件在 metadataCache 里根本不存在。
 * 所以这里自己维护一份「库外链接索引」：扫描所有启用挂载的文本文件，提取
 * wiki / Markdown / Canvas / org 链接，按挂载内的路径规则解析成绝对路径，
 * 再和库内引用集合一起供面板查询。
 *
 * 设计要点：
 *   - 索引覆盖整个虚拟文档树（所有本地挂载），不再按被点文件夹临时扫文本；
 *   - 落盘缓存（mtime 门增量）：第 2 次打开面板只重读改过的文件；
 *   - 候选清单仍按被点文件夹现场枚举（含图片/音视频），链接索引只负责
 *     “谁引用了谁”；
 *   - 范围（当前/父/祖父/整个树）只筛“引用来源”，候选永远是当前文件夹。
 *
 * 远程/云盘挂载没有本地可读路径，索引会静默跳过；面板状态里会标出本次
 * 实际索引的源数量，避免把“读不到”误报成“没被引用”。
 */
import type { App } from 'obsidian';
import {
  dirOf,
  extOf,
  fsMod,
  isDirectory,
  readExternalText,
  scanExternalAsync,
} from '../../virtual-tree/src/features/extFs';
import { deleteToTrash } from '../../virtual-tree/src/features/trashStore';
import {
  cleanLinkTarget,
  extractCanvasLinkTexts,
  extractLinkTargets,
  extractOrgLinkTargets,
  type UnreferencedEntry,
} from './unreferencedCore';

export type ExternalScopeMode = 'folder' | 'parent' | 'grandparent' | 'all';

export interface ExternalScanScope {
  mode: ExternalScopeMode;
  /** 被点文件夹（候选范围）。 */
  folderAbs: string;
  /** 引用来源范围；mode='all' 时为 null（整个虚拟文档树）。 */
  scopeAbs: string | null;
  scopeLabel: string;
}

export interface ExternalScanStats {
  scopeSources: number;
  indexSources: number;
  candidates: number;
  indexedAt: number;
  truncated: boolean;
}

export interface ExternalScanResult {
  entries: UnreferencedEntry[];
  stats: ExternalScanStats;
}

/** 面板状态里保存的库外扫描上下文（可序列化，重启后能恢复）。 */
export interface ExternalPanelState {
  folderAbs: string;
  scopeAbs: string | null;
  scopeLabel: string;
  mode: ExternalScopeMode;
  rootAbs: string;
  label: string;
}

interface ExternalFile {
  path: string;
  name: string;
  mtime: number;
}

interface SourceEntry {
  mtime: number;
  size: number;
  links: string[];
}

interface ExternalIndexSnapshot {
  version: 1;
  builtAt: number;
  files: Array<{ path: string; mtime: number }>;
  sources: Record<string, SourceEntry>;
  truncated: boolean;
}

const INDEX_VERSION = 1;
/** 单文件超过 2MB 不读：挂载里常有巨型日志/数据文件，读进来只会拖慢。 */
const MAX_SOURCE_BYTES = 2_000_000;
/** 索引源数量上限：超过后标记 truncated，面板明确提示。 */
const MAX_INDEX_SOURCES = 8000;
/** 一次构建读取的文本总量上限（64MB），防止首屏把磁盘打满。 */
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
/** 候选文件夹枚举上限（条目含目录）。 */
const MAX_CANDIDATE_ENTRIES = 20_000;
/** 参与链接提取的源文件类型：笔记/画布；代码文件里的 `[[...]]` 不算笔记链接。 */
const LINK_SOURCE_EXTS: ReadonlySet<string> = new Set(['md', 'markdown', 'mdx', 'org', 'canvas', 'txt']);
const TRY_EXTS = ['', '.md', '.markdown', '.mdx', '.txt', '.canvas', '.org'];
const URL_RE = /^(?:https?:|mailto:|tel:|obsidian:|data:|ftp:|file:|zotero:|#)/i;

/* ------------------------------------------------------------------ */
/* 路径工具（纯函数，库外绝对路径大小写不敏感）                          */
/* ------------------------------------------------------------------ */

/** 归一化绝对路径：反斜杠→/、折叠 . 与 ..、去掉尾部 /（保留盘符）。 */
export function normalizeAbsPath(input: string): string {
  const raw = (input || '').trim().replace(/\\/g, '/');
  if (!raw) return '';
  const drive = /^([A-Za-z]:)(?:\/|$)/.exec(raw)?.[1] ?? '';
  const unc = raw.startsWith('//');
  const absolute = !drive && raw.startsWith('/');
  const rest = drive ? raw.slice(2) : raw;
  const out: string[] = [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(part);
  }
  const prefix = drive ? `${drive}/` : unc ? '//' : absolute ? '/' : '';
  return prefix + out.join('/');
}

/** 绝对路径的查表键：归一化 + 小写（Windows 路径大小写不敏感）。 */
function pathKey(abs: string): string {
  return normalizeAbsPath(abs).toLowerCase();
}

/** child 是否在 root 之下（root 本身也算）。 */
export function isAbsInside(child: string, root: string): boolean {
  const c = pathKey(child);
  const r = pathKey(root).replace(/\/+$/, '');
  return c === r || c.startsWith(`${r}/`);
}

function baseNameOf(abs: string): string {
  const parts = normalizeAbsPath(abs).split('/');
  return parts[parts.length - 1] ?? '';
}

function stemOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function joinAbsNorm(root: string, rel: string): string {
  const r = normalizeAbsPath(root);
  const cleaned = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  return normalizeAbsPath(`${r}/${cleaned}`);
}

function decodeTarget(target: string): string {
  if (!/%[0-9a-f]{2}/i.test(target)) return target;
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

/* ------------------------------------------------------------------ */
/* 链接索引                                                            */
/* ------------------------------------------------------------------ */

interface ResolveMaps {
  byPath: Map<string, string>;
  byBase: Map<string, string[]>;
  byStem: Map<string, string[]>;
}

function buildResolveMaps(files: Array<{ path: string }>): ResolveMaps {
  const byPath = new Map<string, string>();
  const byBase = new Map<string, string[]>();
  const byStem = new Map<string, string[]>();
  const push = (map: Map<string, string[]>, key: string, value: string): void => {
    if (!key) return;
    const list = map.get(key);
    if (list) {
      if (!list.includes(value)) list.push(value);
    } else {
      map.set(key, [value]);
    }
  };
  for (const file of files) {
    const key = pathKey(file.path);
    if (!key) continue;
    byPath.set(key, file.path);
    const base = baseNameOf(file.path);
    push(byBase, base.toLowerCase(), file.path);
    push(byStem, stemOf(base).toLowerCase(), file.path);
  }
  return { byPath, byBase, byStem };
}

/**
 * 解析一条链接可能的落点。顺序：绝对路径 → 源文件目录相对 → 范围根相对
 * → basename 兜底（与 Obsidian 的「最短路径优先」近似）。
 */
function resolveOneTarget(
  raw: string,
  sourceAbs: string,
  maps: ResolveMaps,
  scopeRoots: string[],
): string[] {
  const target = decodeTarget(cleanLinkTarget(raw)).replace(/\\/g, '/').trim();
  if (!target || URL_RE.test(target)) return [];

  const candidates: string[] = [];
  if (/^[A-Za-z]:\//.test(target) || target.startsWith('/')) {
    candidates.push(target);
  } else {
    candidates.push(joinAbsNorm(dirOf(sourceAbs), target));
    for (const root of scopeRoots) candidates.push(joinAbsNorm(root, target));
  }

  const hits: string[] = [];
  for (const cand of candidates) {
    for (const ext of TRY_EXTS) {
      const hit = maps.byPath.get(pathKey(cand + ext));
      if (hit && !hits.includes(hit)) hits.push(hit);
    }
  }
  if (hits.length > 0) return hits;

  const base = target.split('/').pop() ?? target;
  const byBase = maps.byBase.get(base.toLowerCase());
  if (byBase) return [...byBase];
  const byStem = maps.byStem.get(stemOf(base).toLowerCase());
  return byStem ? [...byStem] : [];
}

/* ------------------------------------------------------------------ */
/* 外部文件枚举与读取                                                   */
/* ------------------------------------------------------------------ */

function isJunkDir(name: string): boolean {
  if (name.startsWith('.')) return true;
  const lowered = name.toLowerCase();
  return (
    lowered === 'node_modules' ||
    lowered === '__pycache__' ||
    lowered === 'dist' ||
    lowered === 'build' ||
    lowered === 'out' ||
    lowered === 'target' ||
    lowered === 'coverage'
  );
}

function readSourceLinks(content: string, ext: string): string[] {
  const raw =
    ext === 'canvas'
      ? extractCanvasLinkTexts(content)
      : ext === 'org'
        ? [...extractLinkTargets(content), ...extractOrgLinkTargets(content)]
        : extractLinkTargets(content);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const cleaned = cleanLinkTarget(item).toLowerCase();
    if (!cleaned || !seen.has(cleaned)) {
      if (!cleaned) continue;
      seen.add(cleaned);
      out.push(cleanLinkTarget(item));
    }
  }
  return out;
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => {
    const g = globalThis as { window?: { setTimeout?: typeof setTimeout } };
    (g.window?.setTimeout ?? setTimeout)(resolve);
  });
}

/* ------------------------------------------------------------------ */
/* 索引服务                                                            */
/* ------------------------------------------------------------------ */

/**
 * 库外链接索引：整个虚拟文档树的文本链接落一份快照，mtime 门增量。
 * 快照写插件目录下的 sidecar JSON（与统一搜索的 ext 清单缓存同一思路）。
 */
export class ExternalLinkIndex {
  private snapshot: ExternalIndexSnapshot | null = null;
  private buildInFlight: Promise<ExternalIndexSnapshot> | null = null;

  constructor(
    private readonly app: App,
    private readonly cachePath: string,
    private readonly listFiles: () => Promise<ExternalFile[]>,
  ) {}

  private async loadCache(): Promise<ExternalIndexSnapshot | null> {
    try {
      const raw = await this.app.vault.adapter.read(this.cachePath);
      const parsed = JSON.parse(raw) as Partial<ExternalIndexSnapshot> | null;
      if (!parsed || parsed.version !== INDEX_VERSION) return null;
      if (!Array.isArray(parsed.files) || !parsed.sources || typeof parsed.sources !== 'object') return null;
      return {
        version: INDEX_VERSION,
        builtAt: Number(parsed.builtAt) || 0,
        files: parsed.files
          .filter((f): f is { path: string; mtime: number } => !!f && typeof f.path === 'string')
          .map((f) => ({ path: f.path, mtime: Number(f.mtime) || 0 })),
        sources: parsed.sources as Record<string, SourceEntry>,
        truncated: parsed.truncated === true,
      };
    } catch {
      return null;
    }
  }

  private async saveCache(snapshot: ExternalIndexSnapshot): Promise<void> {
    try {
      await this.app.vault.adapter.write(this.cachePath, JSON.stringify(snapshot));
    } catch (error) {
      console.warn('[find-unlinked-files] 库外链接索引缓存写入失败', error);
    }
  }

  /** 取快照：有缓存先返回缓存，后台再增量刷新；force 时等本次重扫。 */
  async ensureSnapshot(force = false): Promise<ExternalIndexSnapshot> {
    if (this.snapshot && !force) return this.snapshot;
    if (this.buildInFlight) return this.buildInFlight;
    this.buildInFlight = this.build(force).finally(() => {
      this.buildInFlight = null;
    });
    return this.buildInFlight;
  }

  private async build(force: boolean): Promise<ExternalIndexSnapshot> {
    const cached = this.snapshot ?? (await this.loadCache());
    let listed: ExternalFile[];
    try {
      listed = await this.listFiles();
    } catch (error) {
      if (cached) return cached;
      throw new Error(`无法枚举虚拟文档树挂载：${error instanceof Error ? error.message : String(error)}`);
    }

    const files: Array<{ path: string; mtime: number }> = [];
    const textFiles: ExternalFile[] = [];
    const seen = new Set<string>();
    for (const file of listed) {
      if (!file?.path) continue;
      const key = pathKey(file.path);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      files.push({ path: file.path, mtime: Number(file.mtime) || 0 });
      const name = file.name || baseNameOf(file.path);
      if (LINK_SOURCE_EXTS.has(extOf(name))) textFiles.push({ ...file, name });
    }

    const prev = force ? null : cached?.sources ?? null;
    const sources: Record<string, SourceEntry> = {};
    let bytes = 0;
    let truncated = false;
    let processed = 0;
    for (const file of textFiles) {
      const key = pathKey(file.path);
      let size = 0;
      try {
        size = Number(fsMod().statSync(file.path).size ?? 0) || 0;
      } catch {
        continue; // 远程/云盘/已删除：读不到就不索引
      }
      if (size > MAX_SOURCE_BYTES) continue;
      const old = prev?.[key];
      if (old && old.mtime === file.mtime && old.size === size) {
        sources[key] = old;
        continue;
      }
      if (Object.keys(sources).length >= MAX_INDEX_SOURCES || bytes + size > MAX_TOTAL_BYTES) {
        truncated = true;
        continue;
      }
      let content = '';
      try {
        content = readExternalText(file.path);
      } catch {
        continue;
      }
      sources[key] = {
        mtime: file.mtime,
        size,
        links: readSourceLinks(content, extOf(file.name)),
      };
      bytes += size;
      processed += 1;
      if (processed % 50 === 0) await yieldTick();
    }

    const snapshot: ExternalIndexSnapshot = {
      version: INDEX_VERSION,
      builtAt: Date.now(),
      files,
      sources,
      truncated,
    };
    this.snapshot = snapshot;
    void this.saveCache(snapshot);
    return snapshot;
  }

  /** 扫描被点文件夹：候选走磁盘，引用关系走索引。 */
  async scan(scope: ExternalScanScope, force = false): Promise<ExternalScanResult> {
    if (!isDirectory(scope.folderAbs)) {
      throw new Error(`文件夹不存在或不可读：${scope.folderAbs}`);
    }
    const snap = await this.ensureSnapshot(force);
    const maps = buildResolveMaps(snap.files);
    const referenced = new Set<string>();
    const scopeRoots =
      scope.mode === 'all'
        ? []
        : [scope.scopeAbs ?? scope.folderAbs, scope.folderAbs].filter((v): v is string => !!v);

    let scopeSources = 0;
    for (const [key, entry] of Object.entries(snap.sources)) {
      const sourcePath = maps.byPath.get(key) ?? key;
      if (scope.mode !== 'all' && scope.scopeAbs && !isAbsInside(sourcePath, scope.scopeAbs)) continue;
      scopeSources += 1;
      for (const raw of entry.links) {
        for (const hit of resolveOneTarget(raw, sourcePath, maps, scopeRoots)) {
          referenced.add(pathKey(hit));
        }
      }
    }

    const scanned = await scanExternalAsync(scope.folderAbs, {
      shouldEnterDir: (rel) => {
        const name = rel.split('/').pop() ?? rel;
        return !isJunkDir(name);
      },
      keepFile: () => true,
      limit: MAX_CANDIDATE_ENTRIES + 1,
    });
    if (scanned.truncated) {
      throw new Error(`文件夹内条目超过 ${MAX_CANDIDATE_ENTRIES}，请改用更小的文件夹`);
    }

    const entries: UnreferencedEntry[] = [];
    for (const item of scanned.entries) {
      if (item.isDir) continue;
      if (referenced.has(pathKey(item.abs))) continue;
      const name = item.name || baseNameOf(item.abs);
      entries.push({
        key: pathKey(item.abs),
        displayPath: normalizeAbsPath(item.abs),
        name: stemOf(name),
        extension: extOf(name),
        size: Number(item.size) || 0,
        mtime: Number(item.mtime) || 0,
      });
    }
    entries.sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) ||
        a.displayPath.localeCompare(b.displayPath),
    );

    return {
      entries,
      stats: {
        scopeSources,
        indexSources: Object.keys(snap.sources).length,
        candidates: scanned.entries.filter((e) => !e.isDir).length,
        indexedAt: snap.builtAt,
        truncated: snap.truncated,
      },
    };
  }
}

/* ------------------------------------------------------------------ */
/* 库外文件操作（预览/打开/删除）                                       */
/* ------------------------------------------------------------------ */

export function readExternalPreview(
  abs: string,
  maxChars = 200_000,
): { text: string; truncated: boolean } {
  const text = readExternalText(abs);
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

interface ElectronShellLike {
  openPath?(path: string): Promise<string>;
  trashItem?(path: string): Promise<void>;
}

function electronShell(): ElectronShellLike | null {
  try {
    const w = globalThis as { require?: (id: string) => unknown; window?: { require?: (id: string) => unknown } };
    const requireFn = w.window?.require ?? w.require;
    if (!requireFn) return null;
    return (requireFn('electron') as ElectronShellLike | null) ?? null;
  } catch {
    return null;
  }
}

/** 用系统默认程序打开库外文件（图片/PDF/Office 等内联预览不了的类型）。 */
export async function openExternalPath(abs: string): Promise<void> {
  const shell = electronShell();
  if (!shell?.openPath) throw new Error('当前环境不支持用系统程序打开文件');
  const err = await shell.openPath(abs);
  if (err) throw new Error(err);
}

/**
 * 批量删除库外文件：优先复用虚拟树的删除通道（设置里的
 * `deleteMode`：默认 'plugin' 移入插件回收站，可恢复；'system' 移入系统
 * 回收站）。系统回收站在当前环境不可用（实测 Shell 失败）时自动回落到
 * 插件回收站，保证删除可恢复且不会静默失败。
 */
export async function trashExternalFiles(
  app: App,
  entries: UnreferencedEntry[],
): Promise<{ removed: number; failed: string[] }> {
  const adapter = app.vault.adapter as unknown as {
    basePath?: string;
    getBasePath?: () => string;
  };
  const vaultBase =
    (typeof adapter.getBasePath === 'function' ? adapter.getBasePath() : adapter.basePath) ?? '';
  const plugins = (app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins
    ?.plugins;
  const host = plugins?.['obsidian-my-obsidian'] as
    | { moduleInstance?: (id: string) => unknown }
    | undefined;
  const vt = host?.moduleInstance?.('virtual-tree') as
    | { settings?: { deleteMode?: 'plugin' | 'system'; trashPath?: string } }
    | undefined;
  const mode = vt?.settings?.deleteMode === 'system' ? 'system' : 'plugin';
  const trashPath = vt?.settings?.trashPath ?? '';

  let removed = 0;
  const failed: string[] = [];
  for (const entry of entries) {
    try {
      await deleteToTrash(entry.displayPath, false, { mode, vaultBase, trashPath });
      removed += 1;
    } catch (error) {
      if (mode === 'system') {
        try {
          await deleteToTrash(entry.displayPath, false, { mode: 'plugin', vaultBase, trashPath });
          removed += 1;
          continue;
        } catch {
          /* 走下面的失败说明 */
        }
      }
      failed.push(
        `${entry.displayPath}（${error instanceof Error ? error.message : String(error)}）`,
      );
    }
  }
  return { removed, failed };
}
