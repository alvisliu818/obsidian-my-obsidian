/**
 * The Obsidian side of the embedded Tine runtime's RPC.
 *
 * Tine keeps the whole graph in its own WASM core inside the iframe; this
 * bridge only gives it the vault (one snapshot to open the graph) and applies
 * the resulting page writes/deletes. That keeps block parsing, serialization,
 * references, backlinks, queries and search exactly as upstream Tine computes
 * them, while the bytes on disk stay Obsidian's files.
 */
import type { App, EventRef, TFile } from "obsidian";
import { normalizePath, parseYaml, TFile as TFileClass } from "obsidian";
import { vaultPathFromFileUrl } from "./filePath";
import {
  headerToPreamble,
  mergeProperties,
  normalizePagePropertyFormat,
  pageTextForTine,
  splitFrontmatter,
  type PagePropertyFormat,
} from "./properties";
import { kernelCall, onKernelEvent } from "./kernelRegistry";
import { normalizeShortcutCatalog, normalizeShortcutOverrides, type TineShortcutBinding, type TineShortcutCatalogRow } from "./shortcutCatalog";
import { renderNewNoteTemplateText } from "../../shared/newNoteTemplate";

/** 回环 HTTP 偶发被系统/浏览器网络栈掐断（Failed to fetch、连接超时）。 */
function isTransientKernelNetError(error: unknown): boolean {
  const message = String((error as Error)?.message ?? error ?? "").toLowerCase();
  return (
    message.includes("failed to fetch") ||
    message.includes("load failed") ||
    message.includes("networkerror") ||
    message.includes("err_connection") ||
    message.includes("err_no_buffer_space") ||
    message.includes("socket")
  );
}

/** 只用于幂等/可重入的宿主查询，网络抖动时短暂退避重试。 */
async function kernelCallRetry(
  op: string,
  args: Record<string, unknown>,
  timeoutMs: number,
  attempts = 3,
): Promise<Record<string, unknown>> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await kernelCall(op, args, timeoutMs);
    } catch (error) {
      lastError = error;
      if (!isTransientKernelNetError(error) || attempt === attempts - 1) throw error;
      await new Promise((resolve) => window.setTimeout(resolve, 120 * (attempt + 1)));
    }
  }
  throw lastError;
}

/** 页面属性 `tine-link-paths` 的两个圆点动作与存在性检查。 */
export interface BridgeBlockLinkHost {
	state(paths: string[]): Promise<unknown>;
	reveal(path: string): Promise<boolean>;
	locate(path: string): Promise<boolean>;
}

export interface BridgeOptions {
  app: App;
  session: string;
  token: string;
  origin: string;
  frame: HTMLIFrameElement;
  /** Called for a host-side error that should surface outside the iframe. */
  onError?: (message: string) => void;
  /** `[[...]]` targets that live outside Tine's graph (see TreeLinkService). */
  links?: BridgeLinkHost;
  /** `tine-link-paths` rows: existence, Explorer and virtual-tree actions. */
  blockLinks?: BridgeBlockLinkHost;
  /** Whether frontmatter and page properties are kept in sync (default yes). */
  syncProperties?: () => boolean;
  /** Syntax the properties are written back in (default the Obsidian YAML header). */
  propertiesFormat?: () => PagePropertyFormat;
  /** Route 2: the graph lives in the resident kernel; no whole-vault snapshot. */
  kernelGraph?: () => boolean;
  /** Called when a page switch is refused, with the front end's own reason. */
  onOpenFailure?: (reason: string) => void;
  /** The kernel's GraphMeta changed (read or written); the plugin caches it. */
  onCoreMeta?: (meta: unknown) => void;
  /** A page/asset write reached disk; Git autocommit must hear kernel writes too. */
  onFileWritten?: (path: string) => void;
  /** 未保存状态变化：有脏页或全部落盘。视图据此刷新标签圆点/保存按钮。 */
  onDirtyChange?: (dirty: boolean, paths: string[]) => void;
  /** PageHost 把页面写盘后通知；save-control 等模块据此记「写盘」版本。 */
  onPagesSaved?: (changes: { path: string; previousText: string | null }[]) => void;
  /** Journal title format, used to boot one page in kernel mode with its real name. */
  journalTitleFormat?: () => string;
  /** Pages currently open in Tine tabs; seed them so restored tabs can resolve. */
  initialPages?: () => string[];
  /** Tine itself changed a device preference (e.g. wide mode); persist it host-side. */
  onEditorPrefsChange?: (patch: TineEditorPrefsPatch) => void;
  /** 链接跳转设置：显式新标签（Ctrl/中键）或设置为 newTab 时返回 true。 */
  linkOpensInNewTab?: (explicitNewTab: boolean) => boolean;
  /** 按设置打开链接文件（Markdown 进 Tine，其他走 Obsidian 视图）。 */
  openLinkedFile?: (file: TFile, newTab: boolean) => Promise<void>;
  /** 当前 Tine 标签页路径，用于解析相对链接。 */
  currentTinePath?: () => string;
}

/** The subset of Tine device prefs the iframe reports back after its own UI changes. */
export interface TineEditorPrefsPatch {
  wideMode?: boolean;
  showHelpButton?: boolean;
  /** 在 Tine 设置页里改的页面属性落盘语法。 */
  pagePropertiesFormat?: PagePropertyFormat;
  shortcuts?: Record<string, TineShortcutBinding>;
}

/** The host half of `links.*`: the view closes over its own leaf and plugin. */
export interface BridgeLinkHost {
  index(): Promise<unknown>;
  open(name: string, options?: { newTab?: boolean }): Promise<unknown>;
  /** The vault changed through Tine: drop the index so the next use rebuilds. */
  invalidate?(): void;
}

interface RpcRequest {
  __tineOutline: "request";
  session: string;
  token: string;
  id: number;
  method: string;
  payload?: unknown;
}

/** iframe 对宿主 `hostCall` 的应答（与 `reply` 同一套 id 空间，方向相反）。 */
interface HostCallReply {
  __tineOutline: "hostReply";
  session: string;
  id: number;
  ok: boolean;
  result?: unknown;
  error?: { code?: string; message?: string } | string;
}

interface SnapshotEntry {
  path: string;
  text: string;
  time: number;
}

const MD_EXTENSION = /\.(md|markdown)$/i;
const MAX_ASSET_BYTES = 64 * 1024 * 1024;

function isGraphFile(path: string): boolean {
  return MD_EXTENSION.test(path);
}

function validRelative(path: string): string | null {
  if (typeof path !== "string" || !path || path.includes("\0")) return null;
  const normalized = normalizePath(path);
  if (!normalized || normalized.startsWith("/") || normalized.startsWith("../")) return null;
  if (normalized.split("/").includes("..")) return null;
  return normalized;
}

function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode(...view.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Read every Markdown file once, in path order, for the Tine graph open.
 *  不再把整库正文缓存进 JS 常驻内存：那会让插件长期多持有一份全库文本。 */
export async function readVaultSnapshot(app: App): Promise<SnapshotEntry[]> {
  const files = app.vault
    .getFiles()
    .filter((file) => isGraphFile(file.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const entries: SnapshotEntry[] = new Array(files.length);
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const index = next++;
      const file = files[index];
      const time = Math.floor(file.stat.mtime / 1000);
      try {
        const text = await app.vault.cachedRead(file);
        entries[index] = { path: file.path, text, time };
      } catch {
        entries[index] = { path: file.path, text: "", time };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, files.length) }, () => worker()));
  return entries.filter(Boolean);
}

export class TineBridge {
  private readonly app: App;
  private readonly session: string;
  private readonly token: string;
  private readonly origin: string;
  private readonly frame: HTMLIFrameElement;
  private readonly hostWindow: Window;
  private readonly onError?: (message: string) => void;
  private readonly links?: BridgeLinkHost;
  private readonly syncProperties: () => boolean;
  /** 属性落盘语法：Obsidian 的 YAML frontmatter（默认）或 Tine 的 `key::` 前导。 */
  private readonly propertiesFormat: () => PagePropertyFormat;
  /** 路线二开关：true 时宿主不灌整库快照，图由常驻内核按需提供。 */
  private readonly kernelGraph?: () => boolean;
  private readonly times = new Map<string, number>();
  private readonly frontmatter = new Map<string, string>();
  /** Tine 打开这篇时看到的头；用于属性和外部修改的三方合并。 */
  private readonly baselines = new Map<string, string>();
  private readonly lastOwnWrite = new Map<string, number>();
  /** path → 最近一次由 Tine 读取/写出的磁盘版本；毫秒 mtime + 字节数。 */
  private readonly stamps = new Map<string, { mtime: number; size: number }>();
  /** 正在由 Tine 写盘的路径；modify 监听据此过滤自己的回声。 */
  private readonly ownWrites = new Set<string>();
  /** 内核直接写盘后的回声抑制窗口：path → 截止毫秒。 */
  private readonly ownWriteUntil = new Map<string, number>();
  /** 内核 PageHost 里还没落盘的编辑（vault 相对路径）。 */
  private readonly dirtyKeys = new Set<string>();
  /** 首次变脏时的磁盘内容，给 save-control 的「写盘前」版本做基线。 */
  private readonly dirtyBaseline = new Map<string, Promise<string | null>>();
  private dirtyRefreshTimer: number | null = null;
  private dirtyRefreshPromise: Promise<void> | null = null;
  private dirtyRefreshAgain = false;
  /** save-control 接管的自动落盘节奏（enabled=false 即只标脏、Ctrl+S 才写）。 */
  private saveControl = { enabled: false, delayMs: 10_000 };
  private autoSaveTimer: number | null = null;
  private flushPromise: Promise<boolean> | null = null;
  private holdApplied: Promise<void> | null = null;
  private disposed = false;
  private snapshotPromise: Promise<SnapshotEntry[]> | null = null;
  private openSeq = 0;
  /** 宿主侧发起的 PageHost 请求（discard/flush）要沿用 iframe 的单调 id。 */
  private kernelSeq = 0;
  private openWaiter: { id: number; settle: (ok: boolean) => void } | null = null;
  private routeSeq = 0;
  private routeWaiter: { id: number; settle: (ok: boolean) => void } | null = null;
  private forgetSeq = 0;
  private forgetWaiter: { id: number; settle: (ok: boolean) => void } | null = null;
  private formatSeq = 0;
  private formatWaiter: { id: number; settle: (format: string | null) => void } | null = null;
  private shortcutSeq = 0;
  private shortcutWaiter: { id: number; settle: (rows: TineShortcutCatalogRow[]) => void } | null = null;
  /** journalSections 扫描结果短缓存，避免每次开页重扫全库。 */
  private journalSections: { at: number; names: string[] } | null = null;
  private pingSeq = 0;
  /** 宿主 → iframe 的调用（跨块定位等）：id → 等待中的应答。 */
  private hostSeq = 0;
  private readonly hostCalls = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number }
  >();
  private readonly kernelEventOff: () => void;
  /** `.obsidian/types.json` 变化时把新类型推给 Tine 的页面属性行。 */
  private readonly typesWatcher: EventRef;
  /** 最近一次 page-mail 的 key → 时间；用于判断 Open 是否真的没有回执。 */
  private readonly mailSeen = new Map<string, number>();
  /** 最近一次 page-mail 的 key → PageHost 版本；用于诊断提交版本。 */
  private readonly mailVersions = new Map<string, number>();
  /** 已打开页面的 path → PageHost 句柄；完整 YAML 编辑器写盘后要丢弃旧缓冲。 */
  private readonly openedPages = new Map<string, { session: number; id: number; key: string }>();

  private readonly timingBuffer: string[] = [];
  private timingTimer: number | null = null;
  private timingDirReady = false;
  private timingWriting = false;

  /** 打开耗时的落盘证据：CDP 抓不到插件包内的 console。
   *  缓冲后异步追加，避免每次 RPC 都同步写磁盘卡住渲染线程。 */
  private timing(line: string): void {
    if (this.disposed) return;
    this.timingBuffer.push(`${new Date().toISOString()} ${line}\n`);
    if (this.timingBuffer.length >= 32) {
      this.flushTiming();
      return;
    }
    if (this.timingTimer !== null) return;
    this.timingTimer = window.setTimeout(() => {
      this.timingTimer = null;
      this.flushTiming();
    }, 1500);
  }

  private timingDir(): string {
    const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "";
    return base ? `${base}/_tine-kernel` : "";
  }

  private flushTiming(): void {
    if (this.timingTimer !== null) {
      window.clearTimeout(this.timingTimer);
      this.timingTimer = null;
    }
    if (this.timingWriting || this.timingBuffer.length === 0) return;
    const dir = this.timingDir();
    if (!dir) {
      this.timingBuffer.length = 0;
      return;
    }
    const text = this.timingBuffer.join("");
    this.timingBuffer.length = 0;
    try {
      const fs = (window as unknown as {
        require: (id: string) => {
          mkdirSync?: (p: string, options?: { recursive?: boolean }) => void;
          appendFile?: (p: string, d: string, callback: (error: unknown) => void) => void;
        };
      }).require("fs");
      if (!this.timingDirReady) {
        fs.mkdirSync?.(dir, { recursive: true });
        this.timingDirReady = true;
      }
      if (typeof fs.appendFile !== "function") return;
      this.timingWriting = true;
      fs.appendFile(`${dir}/timing.log`, text, () => {
        this.timingWriting = false;
        if (this.timingBuffer.length > 0) this.flushTiming();
      });
    } catch {
      this.timingWriting = false;
    }
  }

  private pongWaiter: { nonce: number; settle: () => void } | null = null;
  private ready = false;
  private readyWaiters = new Set<(ready: boolean) => void>();
  /** path+文本哈希 → 块级 git 归因（LRU 上限 24，不保留正文副本）。 */
  private readonly blockDateCache = new Map<string, unknown[]>();
  private readonly blockDateInflight = new Map<string, Promise<unknown[]>>();
  private windowReloadedResult: { session: number; nextId: number } | null = null;

  /**
   * Tine's native bullet history walk, compiled as `tine-seen.exe` from the
   * same `owner::seen` algorithm in the Tine fork. It parses each first-parent
   * snapshot, structurally aligns consecutive versions (split/merge included),
   * and attributes every current block path to the newest commit that changed
   * its body. Runs asynchronously (hover must never block the renderer on a
   * child process) and caches a small LRU keyed by a text hash.
   */
  private pageLastChanged(payload: { path?: string; currentText?: string }): Promise<unknown[]> {
    const rel = String(payload.path ?? "").replace(/\\/g, "/");
    const text = String(payload.currentText ?? "");
    if (!rel || !text) return Promise.resolve([]);
    const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "";
    if (!base) return Promise.resolve([]);
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const cacheKey = `${rel}\n${text.length}\n${hash >>> 0}`;
    const cached = this.blockDateCache.get(cacheKey);
    if (cached) {
      this.blockDateCache.delete(cacheKey);
      this.blockDateCache.set(cacheKey, cached);
      return Promise.resolve(cached);
    }
    const inflight = this.blockDateInflight.get(cacheKey);
    if (inflight) return inflight;
    const run = new Promise<unknown[]>((resolve) => {
      let settled = false;
      const finish = (rows: unknown[]) => {
        if (settled) return;
        settled = true;
        resolve(rows);
      };
      try {
        const child = (window as unknown as {
          require: (id: string) => {
            spawn: (
              file: string,
              args: string[],
              options: { cwd: string; windowsHide: boolean; stdio: ["pipe", "pipe", "ignore"] },
            ) => {
              stdout: { setEncoding: (enc: string) => void; on: (event: string, cb: (chunk: string) => void) => void };
              stdin: { end: (text: string) => void };
              kill: () => void;
              on: (event: string, cb: (...args: unknown[]) => void) => void;
            };
          };
        }).require("child_process");
        const configDir = (this.app.vault as unknown as { configDir?: string }).configDir ?? ".obsidian";
        const helper = `${base}/${configDir}/plugins/obsidian-my-obsidian/tine-seen.exe`;
        const proc = child.spawn(helper, [base, rel], {
          cwd: base,
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
        });
        let out = "";
        const timer = window.setTimeout(() => {
          try {
            proc.kill();
          } catch {
            /* already gone */
          }
          finish([]);
        }, 10_000);
        proc.stdout.setEncoding("utf8");
        proc.stdout.on("data", (chunk) => {
          out += chunk;
        });
        proc.stdout.on("end", () => {
          window.clearTimeout(timer);
          let rows: unknown[] = [];
          try {
            rows = JSON.parse(out) as unknown[];
          } catch {
            rows = [];
          }
          if (!settled && rows.length) {
            this.blockDateCache.set(cacheKey, rows);
            while (this.blockDateCache.size > 24) {
              const oldest = this.blockDateCache.keys().next().value as string | undefined;
              if (oldest === undefined) break;
              this.blockDateCache.delete(oldest);
            }
          }
          finish(rows);
        });
        proc.on("error", () => {
          window.clearTimeout(timer);
          finish([]);
        });
        proc.on("close", (code) => {
          window.clearTimeout(timer);
          if (code !== 0) finish([]);
        });
        try {
          proc.stdin.end(text);
        } catch {
          finish([]);
        }
      } catch {
        // No helper/repo: the native UI already renders no attribution as Unknown.
        finish([]);
      }
    }).finally(() => {
      this.blockDateInflight.delete(cacheKey);
    });
    this.blockDateInflight.set(cacheKey, run);
    return run;
  }

  /** Why the last page switch was refused; read by the host for diagnostics. */
  lastOpenFailure = "";
  private readonly onOpenFailure?: (reason: string) => void;
  private readonly onCoreMeta?: (meta: unknown) => void;
  private readonly onFileWritten?: (path: string) => void;
  private readonly onDirtyChange?: (dirty: boolean, paths: string[]) => void;
  private readonly onPagesSaved?: (changes: { path: string; previousText: string | null }[]) => void;
  private readonly journalTitleFormat?: () => string;
  private readonly initialPages?: () => string[];
  private readonly onEditorPrefsChange?: (patch: TineEditorPrefsPatch) => void;
  private readonly blockLinks?: BridgeBlockLinkHost;

  /** 链接跳转设置与宿主打开入口。 */
  private readonly linkOpensInNewTab?: (explicitNewTab: boolean) => boolean;
  private readonly openLinkedFile?: (file: TFile, newTab: boolean) => Promise<void>;
  private readonly currentTinePath?: () => string;

  constructor(options: BridgeOptions) {
    this.app = options.app;
    this.session = options.session;
    this.token = options.token;
    this.origin = options.origin;
    this.frame = options.frame;
    this.hostWindow = options.frame.ownerDocument.defaultView ?? window;
    this.onError = options.onError;
    this.links = options.links;
    this.syncProperties = options.syncProperties ?? (() => true);
    this.propertiesFormat = options.propertiesFormat ?? (() => "obsidian");
    this.kernelGraph = options.kernelGraph;
    this.onOpenFailure = options.onOpenFailure;
    this.onCoreMeta = options.onCoreMeta;
    this.onFileWritten = options.onFileWritten;
    this.onDirtyChange = options.onDirtyChange;
    this.onPagesSaved = options.onPagesSaved;
    this.journalTitleFormat = options.journalTitleFormat;
    this.initialPages = options.initialPages;
    this.onEditorPrefsChange = options.onEditorPrefsChange;
    this.linkOpensInNewTab = options.linkOpensInNewTab;
    this.openLinkedFile = options.openLinkedFile;
    this.currentTinePath = options.currentTinePath;
    this.blockLinks = options.blockLinks;
    this.hostWindow.addEventListener("message", this.onMessage);
    // PageHost 在内核里写盘后发 page-mail；转换 pre_block 后推给 iframe。
    this.kernelEventOff = onKernelEvent((event) => this.onKernelEvent(event));
    // Manual-save hold: edits stay in PageHost memory until Ctrl+S / save().
    this.applyHold();
    this.typesWatcher = this.app.vault.on("modify", (file) => {
      if (file.path !== `${this.app.vault.configDir}/types.json`) return;
      void this.readCoreMeta()
        .then((meta) => {
          if (meta) this.notify("graph.meta", meta);
        })
        .catch(() => undefined);
    });
  }

  // ---------------------------------------------------------- save control

  /** 开启 PageHost 的 manual-save hold：编辑留在内核内存，Ctrl+S 才落盘。 */
  private applyHold(): void {
    if (this.holdApplied) return;
    this.holdApplied = kernelCall("host.hold", { hold: true }, 15_000)
      .then(
        () => undefined,
        (error: unknown) => {
          this.timing(`host.hold failed ${String((error as Error)?.message ?? error)}`);
        }
      )
      .finally(() => {
        this.holdApplied = null;
      });
  }

  /** save-control 的布局探针：这个视图当前是否有未落盘的排版。 */
  isDirty(path: string): boolean {
    return this.dirtyKeys.has(path.replace(/\\/g, "/"));
  }

  dirtyPaths(): string[] {
    return [...this.dirtyKeys];
  }

  /** save-control 下发自动落盘节奏；未开启时只标脏，等 Ctrl+S/保存并关闭。 */
  configureAutoSave(opts: { enabled: boolean; delayMs: number }): void {
    const enabled = opts.enabled === true;
    const delayMs = Math.max(1000, Number.isFinite(opts.delayMs) ? opts.delayMs : 10_000);
    const changed = enabled !== this.saveControl.enabled || delayMs !== this.saveControl.delayMs;
    this.saveControl = { enabled, delayMs };
    if (!changed) return;
    if (this.autoSaveTimer !== null) {
      window.clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    if (enabled && this.dirtyKeys.size > 0) this.scheduleAutoSave();
  }

  private scheduleAutoSave(): void {
    if (this.disposed || this.autoSaveTimer !== null || !this.saveControl.enabled) return;
    if (this.dirtyKeys.size === 0) return;
    this.autoSaveTimer = window.setTimeout(() => {
      this.autoSaveTimer = null;
      void this.saveAll().finally(() => {
        if (!this.disposed && this.dirtyKeys.size > 0 && this.saveControl.enabled) {
          this.scheduleAutoSave();
        }
      });
    }, this.saveControl.delayMs);
  }

  private async readDiskText(path: string): Promise<string | null> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFileClass)) return null;
    try {
      return await this.app.vault.cachedRead(file);
    } catch {
      return null;
    }
  }

  private markDirtyPaths(paths: string[]): void {
    const wasEmpty = this.dirtyKeys.size === 0;
    let changed = false;
    for (const raw of paths) {
      const path = raw?.replace(/\\/g, "/");
      if (!path || this.dirtyKeys.has(path)) continue;
      this.dirtyKeys.add(path);
      this.dirtyBaseline.set(path, this.readDiskText(path));
      changed = true;
    }
    if (!changed) return;
    this.emitDirty();
    if (wasEmpty) this.scheduleAutoSave();
    this.scheduleDirtyRefresh(60);
  }

  private clearDirtyPaths(paths: string[]): void {
    let changed = false;
    for (const raw of paths) {
      const path = raw?.replace(/\\/g, "/");
      if (!path) continue;
      if (this.dirtyKeys.delete(path)) changed = true;
      this.dirtyBaseline.delete(path);
    }
    if (!changed) return;
    if (this.dirtyKeys.size === 0 && this.autoSaveTimer !== null) {
      window.clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    this.emitDirty();
  }

  private emitDirty(): void {
    try {
      this.onDirtyChange?.(this.dirtyKeys.size > 0, [...this.dirtyKeys]);
    } catch (error) {
      console.warn("Tine outline: dirty listener failed", error);
    }
  }

  private setDirty(next: Set<string>): void {
    const removed = [...this.dirtyKeys].filter((path) => !next.has(path));
    const wasEmpty = this.dirtyKeys.size === 0;
    let changed = removed.length > 0;
    for (const path of next) {
      if (!this.dirtyKeys.has(path)) {
        this.dirtyKeys.add(path);
        if (!this.dirtyBaseline.has(path)) {
          this.dirtyBaseline.set(path, this.readDiskText(path));
        }
        changed = true;
      }
    }
    for (const path of removed) this.dirtyKeys.delete(path);
    if (!changed) return;
    this.emitDirty();
    if (wasEmpty && this.dirtyKeys.size > 0) this.scheduleAutoSave();
    if (this.dirtyKeys.size === 0 && this.autoSaveTimer !== null) {
      window.clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    if (removed.length > 0) void this.handleKernelSaved(removed);
  }

  /** 内核（手动保存或 Tine 自己的 settle）把页面写盘后同步宿主缓存/版本钩子。 */
  private async handleKernelSaved(paths: string[]): Promise<void> {
    const now = Date.now();
    for (const path of paths) {
      this.ownWriteUntil.set(path, now + 4_000);
      this.lastOwnWrite.set(path, now);
    }
    const baselines = paths.map((path) => this.dirtyBaseline.get(path) ?? Promise.resolve(null));
    const changes: { path: string; previousText: string | null }[] = [];
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      const previousText = await baselines[i].catch(() => null);
      this.dirtyBaseline.delete(path);
      try {
        const stamp = await this.currentStamp(path);
        if (stamp) this.stamps.set(path, stamp);
        else this.stamps.delete(path);
        const time = await this.currentTime(path);
        if (time !== null) this.times.set(path, time);
      } catch {
        /* 统计读取失败不影响保存 */
      }
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFileClass) {
        changes.push({ path, previousText });
        try {
          this.onFileWritten?.(path);
        } catch {
          /* 旁路监听失败不影响保存 */
        }
      }
    }
    if (changes.length > 0) {
      try {
        this.onPagesSaved?.(changes);
      } catch (error) {
        console.warn("Tine outline: saved listener failed", error);
      }
    }
  }

  private scheduleDirtyRefresh(delay = 80): void {
    if (this.disposed) return;
    if (this.dirtyRefreshTimer !== null) return;
    this.dirtyRefreshTimer = window.setTimeout(() => {
      this.dirtyRefreshTimer = null;
      void this.refreshDirty();
    }, delay);
  }

  private async refreshDirty(): Promise<void> {
    if (this.disposed) return;
    if (this.dirtyRefreshPromise) {
      this.dirtyRefreshAgain = true;
      await this.dirtyRefreshPromise;
      if (this.dirtyRefreshAgain && !this.disposed) {
        this.dirtyRefreshAgain = false;
        await this.refreshDirty();
      }
      return;
    }
    const run = this.doRefreshDirty();
    this.dirtyRefreshPromise = run;
    try {
      await run;
    } finally {
      if (this.dirtyRefreshPromise === run) this.dirtyRefreshPromise = null;
    }
  }

  private async doRefreshDirty(): Promise<void> {
    const session = this.windowReloadedResult?.session;
    if (session === undefined || session === null) return;
    try {
      const reply = await kernelCallRetry("host.owed", { session, paths: null }, 15_000, 2);
      if (this.disposed) return;
      // null：会话不匹配/宿主已停；保持现状，等下一次事件再核。
      if (!Array.isArray(reply.json)) return;
      const next = new Set<string>();
      for (const row of reply.json as { key?: unknown; version?: unknown }[]) {
        if (!row || typeof row.key !== "string" || !row.key) continue;
        next.add(row.key.replace(/\\/g, "/"));
      }
      this.setDirty(next);
    } catch (error) {
      this.timing(`dirty refresh failed ${String((error as Error)?.message ?? error)}`);
    }
  }

  /**
   * 立刻把 Tine 的未落盘输入写出去：先让前端 flushAll（发出未提交输入并等
   * 内核发布），再核一次 owed 清空脏状态。Ctrl+S、保存按钮、save-control 的
   * 保存与保存并退出都走这里。
   */
  async saveAll(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.flushPromise) return this.flushPromise;
    const run = this.doFlushAll();
    this.flushPromise = run;
    try {
      return await run;
    } finally {
      if (this.flushPromise === run) this.flushPromise = null;
    }
  }

  private async doFlushAll(): Promise<boolean> {
    // 先把基线定下来（未落盘的磁盘原文）；首次标脏时已在读，这里补漏并等待。
    const wasEmpty = this.dirtyKeys.size === 0;
    for (const path of this.dirtyKeys) {
      if (!this.dirtyBaseline.has(path)) this.dirtyBaseline.set(path, this.readDiskText(path));
    }
    if (this.dirtyBaseline.size > 0) {
      await Promise.allSettled([...this.dirtyBaseline.values()]);
    }
    if (wasEmpty) await this.refreshDirty();
    // 即使宿主侧还没看到脏页，也要让前端 flushAll 发出 400ms 防抖里尚未
    // 提交的输入（Ctrl+S 紧跟打字时）。
    this.applyHold();
    this.armOwnWrite(this.dirtyKeys);
    const openedKeys = [...this.openedPages.keys()];
    let frontendSettled = false;
    const frontendPromise = this.callFrontend<boolean>("document.flush", undefined, 60_000)
      .then((ok) => {
        frontendSettled = true;
        return ok === true;
      })
      .catch((error) => {
        frontendSettled = true;
        this.timing(`document.flush failed ${String((error as Error)?.message ?? error)}`);
        return false;
      });
    // 前端 iframe 被重页面/渲染或别的长任务占住时，document.flush 会几十秒不
    // 回包。宿主不能一直等：先给前端 1.5s 发掉防抖输入，然后把 PageHost 里
    // 已有的未落盘缓冲直接写出去（不依赖 iframe 主线程的应答）。
    const slow = await Promise.race([
      frontendPromise.then(() => false),
      new Promise<boolean>((resolve) => window.setTimeout(() => resolve(true), 1500)),
    ]);
    let flushed = false;
    if (slow) {
      this.timing("document.flush slow; direct host save");
      const direct = await this.saveDirtyDirect(openedKeys);
      if (direct) {
        flushed = true;
        // 前端的 flushAll 稍后仍可能完成并提交最后几百毫秒的输入；让它跑完
        // 即可，不再阻塞当前保存调用。attach catch 防止未处理拒绝。
        void frontendPromise.then((ok) => {
          if (!ok && !frontendSettled) {
            this.timing("document.flush late failure");
          } else if (ok) {
            void this.refreshDirty();
          }
        });
      } else if (this.dirtyKeys.size === 0 && openedKeys.length === 0) {
        // 宿主侧没有可写缓冲（例如尚未收到任何 page-mail）：只能等前端。
        flushed = await frontendPromise;
      } else {
        flushed = await frontendPromise;
      }
    } else {
      flushed = await frontendPromise;
      if (!flushed && (this.dirtyKeys.size > 0 || openedKeys.length > 0)) {
        flushed = await this.saveDirtyDirect(openedKeys);
      }
    }
    if (wasEmpty && this.dirtyKeys.size === 0) return flushed;
    // 发布/索引可能比 flushAll 应答晚一点；轮询到 owed 清空（最多 1s）。
    for (let i = 0; i < 20; i++) {
      await this.refreshDirty();
      if (!this.dirtyKeys.size) break;
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }
    return flushed && this.dirtyKeys.size === 0;
  }

  /** 不依赖 iframe 应答：直接让内核 PageHost 落盘并等 owed 清空。 */
  private async saveDirtyDirect(extraPaths: string[]): Promise<boolean> {
    const session = this.windowReloadedResult?.session ?? 0;
    const keys = new Set<string>();
    for (const raw of [...this.dirtyKeys, ...extraPaths]) {
      const path = raw?.replace(/\\/g, "/");
      if (!path) continue;
      keys.add(this.openedPages.get(path)?.key ?? path);
    }
    if (keys.size === 0) return false;
    const list = [...keys];
    this.armOwnWrite(list);
    try {
      await kernelCallRetry("host.saveNow", { session, keys: list }, 30_000, 2);
      for (let i = 0; i < 120; i += 1) {
        const reply = await kernelCallRetry("host.owed", { session, paths: list }, 15_000, 2);
        if (Array.isArray(reply.json) && reply.json.length === 0) {
          await this.refreshDirty();
          this.timing(`document.flush direct saved keys=${list.length}`);
          return true;
        }
        // session 不匹配：这些页面已不属于当前窗口。
        if (reply.json === null) {
          await this.refreshDirty();
          return true;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 50));
      }
      this.timing(`document.flush direct timeout keys=${list.length}`);
      return false;
    } catch (error) {
      this.timing(
        `document.flush direct failed ${String((error as Error)?.message ?? error)}`,
      );
      return false;
    }
  }

  /** 内核即将写这些页：先在 modify 监听里挂上回声抑制窗口。 */
  private armOwnWrite(paths: Iterable<string>): void {
    const until = Date.now() + 5_000;
    for (const raw of paths) {
      const path = raw?.replace(/\\/g, "/");
      if (path) this.ownWriteUntil.set(path, until);
    }
  }

  /** 丢弃所有（或指定）未落盘缓冲：只丢 PageHost 内存，不写盘。 */
  async discardDirty(path?: string): Promise<void> {
    const targets = path
      ? [path.replace(/\\/g, "/")].filter((p) => this.dirtyKeys.has(p))
      : [...this.dirtyKeys];
    this.clearDirtyPaths(path ? [path.replace(/\\/g, "/")] : targets);
    const session = this.windowReloadedResult?.session ?? 0;
    for (const target of targets) {
      const opened = this.openedPages.get(target);
      const key = opened?.key ?? target;
      try {
        const reply = await kernelCall(
          "host.discard",
          { session: opened?.session ?? session, id: this.nextKernelId(), key },
          30_000
        );
        if (reply.refusal) {
          this.timing(`discard dirty refused path=${target} refusal=${JSON.stringify(reply.refusal)}`);
        }
      } catch (error) {
        this.timing(`discard dirty failed path=${target} ${String((error as Error)?.message ?? error)}`);
      }
    }
    this.scheduleDirtyRefresh(40);
  }

  /** Resolve once the front end is mounted and can switch pages. A preloaded
   * frame boots on its own schedule, so a page request waits for this instead
   * of racing the app and falling back to a full reload.
   */
  waitReady(timeoutMs = 20_000): Promise<boolean> {
    if (this.ready) return Promise.resolve(true);
    if (this.disposed) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.readyWaiters.delete(settle);
        resolve(false);
      }, timeoutMs);
      const settle = (ready: boolean) => {
        window.clearTimeout(timer);
        this.readyWaiters.delete(settle);
        resolve(ready);
      };
      this.readyWaiters.add(settle);
      // A preloaded frame may have sent page.ready before this bridge existed.
      // Its ping answer carries first-load state, so recover that lost signal
      // instead of waiting 90 seconds and rebuilding a healthy frame.
      void this.probe(Math.min(1500, timeoutMs)).then((awake) => {
        if (awake && this.ready) settle(true);
      });
    });
  }

  get pageReady(): boolean {
    return this.ready;
  }

  /**
   * Whether the front end is awake enough to answer at all.
   *
   * A frame parked for a while can be frozen by the browser, and a frozen
   * document silently drops the page request that follows. Asking first turns
   * a 15-second ack wait into a two-second check.
   */
  async probe(timeoutMs = 2000): Promise<boolean> {
    if (this.disposed || !this.frame?.contentWindow) return false;
    const nonce = ++this.pingSeq;
    const answer = new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.pongWaiter?.nonce === nonce) this.pongWaiter = null;
        resolve(false);
      }, timeoutMs);
      this.pongWaiter = {
        nonce,
        settle: () => {
          window.clearTimeout(timer);
          resolve(true);
        },
      };
    });
    this.notify("page.ping", { nonce });
    return answer;
  }

  /**
   * Ask which journal title format the live browser graph is actually using.
   * A frame preloaded before the host format was applied (or built from an old
   * full snapshot) answers with the default, so the Journals command can
   * rebuild it instead of showing `Dec 9th, 2026` forever.
   */
  async journalFormat(): Promise<string | null> {
    if (this.disposed || !this.ready) return null;
    const id = ++this.formatSeq;
    const answer = new Promise<string | null>((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.formatWaiter?.id === id) this.formatWaiter = null;
        resolve(null);
      }, 2_000);
      this.formatWaiter = {
        id,
        settle: (format) => {
          window.clearTimeout(timer);
          resolve(format);
        },
      };
    });
    this.notify("journal.format", { id });
    return answer;
  }

  private formatReply(payload: { id?: number; format?: string }): void {
    const waiter = this.formatWaiter;
    if (!waiter || waiter.id !== payload?.id) return;
    this.formatWaiter = null;
    waiter.settle(typeof payload.format === "string" ? payload.format : "");
  }

  /**
   * Ask the live app for its remappable command catalogue. The plugin settings
   * page needs labels and defaults that only Tine knows; a frame that is still
   * loading answers later, while a dead one just times out.
   */
  async requestShortcutCatalog(timeoutMs = 8_000): Promise<TineShortcutCatalogRow[] | null> {
    if (this.disposed || !this.ready) return null;
    const id = ++this.shortcutSeq;
    const answer = new Promise<TineShortcutCatalogRow[] | null>((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.shortcutWaiter?.id === id) this.shortcutWaiter = null;
        resolve(null);
      }, timeoutMs);
      this.shortcutWaiter = {
        id,
        settle: (rows) => {
          window.clearTimeout(timer);
          resolve(rows);
        },
      };
    });
    this.notify("editor.shortcuts.request", { id });
    return answer;
  }

  private shortcutCatalogReply(payload: { id?: number; rows?: unknown }): void {
    const waiter = this.shortcutWaiter;
    if (!waiter || waiter.id !== payload?.id) return;
    this.shortcutWaiter = null;
    waiter.settle(normalizeShortcutCatalog(payload.rows));
  }

  /**
   * Ask the running app to switch to its Journals feed. This is a route
   * change, not a page open, so the graph and the frame stay alive. Returns
   * false when the front end does not acknowledge; the host then rebuilds.
   */
  async openJournals(): Promise<boolean> {
    if (this.disposed || !this.ready) return false;
    const id = ++this.routeSeq;
    const answer = new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.routeWaiter?.id === id) this.routeWaiter = null;
        this.lastOpenFailure = "the front end did not answer the journals switch";
        resolve(false);
      }, 5_000);
      this.routeWaiter = {
        id,
        settle: (ok) => {
          window.clearTimeout(timer);
          resolve(ok);
        },
      };
    });
    this.notify("route.journals", { id });
    return answer;
  }

  private routeOpened(payload: { id?: number; ok?: boolean; reason?: string }): void {
    const waiter = this.routeWaiter;
    if (!waiter || waiter.id !== payload?.id) return;
    this.routeWaiter = null;
    if (payload.ok !== true) this.lastOpenFailure = payload.reason || "the front end refused the journals switch";
    waiter.settle(payload.ok === true);
  }

  /**
   * 让前端把这篇从 working set 里忘掉（清掉 active edit），同时切到
   * Journals，为随后重新 page.open 同一物理页让路。
   */
  async forgetPageForReload(name: string): Promise<boolean> {
    if (this.disposed) return false;
    const id = ++this.forgetSeq;
    const answer = new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.forgetWaiter?.id === id) this.forgetWaiter = null;
        this.lastOpenFailure = "the front end did not forget the old page";
        this.timing(`page.forget timeout name=${name}`);
        resolve(false);
      }, 5_000);
      this.forgetWaiter = {
        id,
        settle: (ok) => {
          window.clearTimeout(timer);
          resolve(ok);
        },
      };
    });
    this.notify("page.forget", { id, name });
    return answer;
  }

  private pageForgotten(payload: { id?: number; ok?: boolean; reason?: string }): void {
    const waiter = this.forgetWaiter;
    if (!waiter || waiter.id !== payload?.id) return;
    this.forgetWaiter = null;
    this.timing(`page.forget id=${String(payload.id)} ok=${String(payload.ok)} reason=${payload.reason ?? ""}`);
    if (payload.ok !== true) this.lastOpenFailure = payload.reason || "the front end refused to forget the page";
    waiter.settle(payload.ok === true);
  }

  private pageReadySignal(): void {
    if (this.ready) return;
    this.ready = true;
    for (const settle of [...this.readyWaiters]) settle(true);
  }

  dispose(): void {
    this.disposed = true;
    if (this.dirtyRefreshTimer !== null) {
      window.clearTimeout(this.dirtyRefreshTimer);
      this.dirtyRefreshTimer = null;
    }
    if (this.autoSaveTimer !== null) {
      window.clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    if (this.timingTimer !== null) {
      window.clearTimeout(this.timingTimer);
      this.timingTimer = null;
    }
    this.flushTiming();
    this.dirtyBaseline.clear();
    this.openWaiter?.settle(false);
    this.openWaiter = null;
    this.routeWaiter?.settle(false);
    this.routeWaiter = null;
    this.forgetWaiter?.settle(false);
    this.forgetWaiter = null;
    this.formatWaiter?.settle(null);
    this.formatWaiter = null;
    this.shortcutWaiter = null;
    for (const [id, entry] of this.hostCalls) {
      window.clearTimeout(entry.timer);
      entry.reject(new Error("Tine bridge is disposed"));
      this.hostCalls.delete(id);
    }
    for (const settle of [...this.readyWaiters]) settle(false);
    this.readyWaiters.clear();
    this.hostWindow.removeEventListener("message", this.onMessage);
    this.kernelEventOff();
    this.app.vault.offref(this.typesWatcher);
  }

  /**
   * 宿主侧改了磁盘内容（完整 YAML 编辑器）后，丢弃 PageHost 里这篇的旧缓冲。
   * 只丢内存，不写盘；随后 openPage 会按磁盘原文重新打开。
   */
  private nextKernelId(): number {
    return ++this.kernelSeq;
  }

  private noteKernelId(id: unknown): void {
    if (typeof id === "number" && id > this.kernelSeq) this.kernelSeq = id;
  }

  async discardPage(path: string): Promise<void> {
    const opened = this.openedPages.get(path);
    // PageHost 的页面 key 在 Obsidian 库里就是 vault 相对路径；mail 还没到
    // 时也按这个 key 试一次，失败就保持原缓冲，不会写坏文件。
    const key = opened?.key ?? path;
    const session = opened?.session ?? this.windowReloadedResult?.session ?? 0;
    this.openedPages.delete(path);
    this.mailVersions.delete(key);
    this.frontmatter.delete(path);
    this.baselines.delete(path);
    this.clearDirtyPaths([path, key]);
    try {
      await kernelCall(
        "host.discard",
        { session, id: this.nextKernelId(), key },
        60_000,
      );
      this.timing(`page.discard external path=${path} key=${key}`);
    } catch (error) {
      this.timing(
        `page.discard external failed path=${path} ${String((error as Error)?.message ?? error)}`,
      );
    }
  }

  /**
   * 磁盘上的这篇是否已经比 Tine 打开的版本新（原生属性面板、外部编辑器、
   * 同步工具都可能改它）。比较毫秒 mtime + 字节数：同一秒内的等长改动也能
   * 被大小变化或 mtime 捕获；Tine 自己的写入会刷新 stamp，不会误判。
   */
  async isStale(path: string): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFileClass)) return false;
    const known = this.stamps.get(path);
    if (!known) return false;
    return Math.floor(file.stat.mtime) !== known.mtime || file.stat.size !== known.size;
  }

  /** 最近一次落盘是否就是 Tine 自己写的；用于避免 modify 监听触发回声重载。 */
  isOwnWrite(path: string): boolean {
    if (this.ownWrites.has(path)) return true;
    const until = this.ownWriteUntil.get(path);
    if (until === undefined) return false;
    if (Date.now() <= until) return true;
    this.ownWriteUntil.delete(path);
    return false;
  }

  /**
   * 外部（原生属性面板/编辑器）刚改了 frontmatter：把磁盘上的新头接管为
   * “原始头”，这样接下来 flush PageHost 的正文时，mergeProperties 会保留
   * 外部改动，而不是拿 Tine 内存里的旧头覆盖回去。
   */
  async adoptDiskFrontmatter(path: string): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFileClass)) return false;
    try {
      const parts = splitFrontmatter(await this.app.vault.cachedRead(file));
      this.frontmatter.set(path, parts.raw);
      this.stamps.set(path, { mtime: Math.floor(file.stat.mtime), size: file.stat.size });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 让 PageHost 把这篇的待写内容立刻落盘，并等 publication debt 清空。
   * 完整 YAML 编辑器读盘前调用，避免它用旧正文覆盖 Tine 还没保存的编辑。
   */
  async flushPage(path: string): Promise<boolean> {
    const opened = this.openedPages.get(path);
    const key = opened?.key ?? path;
    const session = opened?.session ?? this.windowReloadedResult?.session ?? 0;
    try {
      await kernelCallRetry("host.saveNow", { session, keys: [key] }, 30_000, 2);
      for (let i = 0; i < 40; i++) {
        const reply = (await kernelCallRetry(
          "host.owed",
          { session, paths: [key] },
          15_000,
          2,
        )) as { json?: unknown };
        if (Array.isArray(reply.json) && reply.json.length === 0) {
          await this.refreshDirty();
          this.timing(`page.flush external path=${path} key=${key}`);
          return true;
        }
        // session 不匹配说明这个页面不属于当前窗口，没有可丢的缓冲。
        if (reply.json === null) {
          await this.refreshDirty();
          return true;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 50));
      }
      this.timing(`page.flush external timeout path=${path} key=${key}`);
      return false;
    } catch (error) {
      this.timing(
        `page.flush external failed path=${path} ${String((error as Error)?.message ?? error)}`,
      );
      return false;
    }
  }

  /**
   * Show another note in the running editor instead of loading a fresh one.
   *
   * Rebuilding the iframe would make Tine parse the whole vault again — the
   * single slowest step of opening a page — so the graph is kept and only the
   * requested page's current text is pushed into it. Returns false when the
   * front end did not acknowledge, so the view can fall back to a cold mount.
   */
  async openPage(file: TFile, displayName: string, kind?: "journal" | "page"): Promise<boolean> {
    if (this.disposed) return false;
    this.lastOpenFailure = "";
    let text: string;
    try {
      text = await this.app.vault.cachedRead(file);
    } catch {
      return false;
    }
    const parts = splitFrontmatter(text);
    this.frontmatter.set(file.path, parts.raw);
    this.baselines.set(file.path, parts.raw);
    this.times.set(file.path, Math.floor(file.stat.mtime / 1000));
    this.stamps.set(file.path, { mtime: Math.floor(file.stat.mtime), size: file.stat.size });
    const id = ++this.openSeq;
    const answer = new Promise<boolean>((resolve) => {
      // The front end may still be refreshing the page's text and re-rendering,
      // so the ack window is generous; the host waits for `page.ready` first.
      // A superseded request still resolves: its caller must not hang.
      const timer = window.setTimeout(() => {
        const mine = this.openWaiter?.id === id;
        if (mine) {
          this.openWaiter = null;
          this.lastOpenFailure = "the front end did not answer within 5s";
          this.onOpenFailure?.(this.lastOpenFailure);
        }
        resolve(false);
      }, 5_000);
      this.openWaiter = {
        id,
        settle: (ok) => {
          window.clearTimeout(timer);
          resolve(ok);
        },
      };
    });
    this.notify("page.open", {
      id,
      path: file.path,
      name: displayName,
      ...(kind ? { kind } : {}),
      text: this.syncProperties() ? pageTextForTine(parts.raw, parts.body) : parts.body,
    });
    return answer;
  }

  private pageOpened(payload: { id?: number; ok?: boolean; reason?: string }): void {
    const waiter = this.openWaiter;
    if (!waiter || waiter.id !== payload?.id) return;
    this.openWaiter = null;
    if (payload.ok !== true) {
      this.lastOpenFailure = payload.reason || "the front end did not acknowledge";
      this.onOpenFailure?.(this.lastOpenFailure);
    }
    waiter.settle(payload.ok === true);
  }

  /**
   * `host.open` 对一个尚不存在的页面只返回 key，内核当前不发 Open 的
   * page-mail（前端因此永远停在 `whenIdle`，按钮一直 disabled）。新页面
   * 没有磁盘内容，回执就是“无文件”：补一条 Open 应答，让创建流程继续
   * 到 submit。已有磁盘内容的页面不补，避免把真实内容降成 no-file。
   */
  private maybeSynthesizeOpenMail(session: number, id: number, key: string, path: string | null): void {
    if (!path || this.app.vault.getAbstractFileByPath(path)) return;
    const requestedAt = Date.now();
    window.setTimeout(() => {
      if (this.disposed) return;
      const seen = this.mailSeen.get(key);
      if (seen !== undefined && seen >= requestedAt) return;
      const mail = {
        session,
        key,
        page: {
          version: 1,
          conflict: false,
          risk: false,
          disk: { kind: "no-file" as const },
          text: { kind: "no-file" as const },
        },
        answer: {
          id,
          version: 1,
          took: false,
          outcome: { kind: "applied" as const },
        },
        notice: {
          failures: 0,
          saveError: false,
          operation: null,
          osError: null,
          draftError: false,
          dropped: false,
          conflictReported: false,
          custodyError: false,
          indexError: false,
          observeError: false,
          twin: null,
        },
      };
      this.notify("page.mail", mail);
    }, 300);
  }

  /**
   * Tine 的新页面在 iframe 的 WASM 图里是 `pages/<name>.md`；Obsidian 的
   * Tine 数据通常放在 `Tine/` 子目录，所以宿主路径要带上这个前缀。以内核
   * 已知的 Tine 页面路径推断根目录；没有时退回根目录的 `pages/`。
   */
  private tinePageRoot(): string {
    for (const path of this.initialPages?.() ?? []) {
      const normalized = path.replace(/\\/g, "/");
      const at = normalized.lastIndexOf("/pages/");
      if (at >= 0) return normalized.slice(0, at);
      const journalAt = normalized.lastIndexOf("/journals/");
      if (journalAt >= 0) return normalized.slice(0, journalAt);
    }
    return "";
  }

  private async resolveOpenPath(name: string, kind: "journal" | "page"): Promise<string> {
    const resolved = await kernelCall("resolve", { name, kind }, 60_000);
    if (resolved.found === true && typeof resolved.id === "string" && resolved.id) {
      return resolved.id;
    }
    const folder = kind === "journal" ? "journals" : "pages";
    const root = this.tinePageRoot();
    return root ? `${root}/${folder}/${name}.md` : `${folder}/${name}.md`;
  }

  private readonly onMessage = (event: MessageEvent): void => {
    if (this.disposed) return;
    if (event.source !== this.frame.contentWindow) return;
    if (event.origin !== this.origin) return;
    const data = event.data as RpcRequest | HostCallReply | null;
    if (!data || typeof data !== "object") return;
    if (data.__tineOutline === "hostReply") {
      if (data.session !== this.session || typeof data.id !== "number") return;
      this.settleHostCall(data);
      return;
    }
    if (data.__tineOutline !== "request") return;
    if (data.session !== this.session || data.token !== this.token) return;
    if (typeof data.id !== "number") return;
    void this.dispatch(data);
  };

  private settleHostCall(reply: HostCallReply): void {
    const entry = this.hostCalls.get(reply.id);
    if (!entry) return;
    this.hostCalls.delete(reply.id);
    window.clearTimeout(entry.timer);
    if (reply.ok) {
      entry.resolve(reply.result);
      return;
    }
    const failure = reply.error;
    const message =
      typeof failure === "string" ? failure : failure?.message || "Tine front end call failed";
    const error = new Error(message);
    error.name = (typeof failure === "object" && failure?.code) || "TineFrontError";
    entry.reject(error);
  }

  /**
   * 宿主主动调用 iframe 内的方法（现在只有 `block.reveal`：跨块定位）。
   * 跨源 iframe 里宿主拿不到 DOM，只能把「找哪个块、滚到哪里」交给前端自己
   * 做；这条通道和前端 → 宿主的 RPC 共用 session，方向相反。
   */
  callFrontend<T = unknown>(method: string, payload?: unknown, timeoutMs = 8000): Promise<T> {
    if (this.disposed) return Promise.reject(new Error("Tine bridge is disposed"));
    const id = ++this.hostSeq;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.hostCalls.delete(id);
        reject(new Error(`Tine front end did not answer ${method}`));
      }, timeoutMs);
      this.hostCalls.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      this.frame.contentWindow?.postMessage(
        { __tineOutline: "hostCall", session: this.session, id, method, payload },
        this.origin
      );
    });
  }

  /**
   * 跨块定位：把 Tine 滚到这一块并闪一下。块 id 先按 `data-block-id` /
   * `data-block-ref` 找，找不到再按 `.tinelink` 里记的原文匹配。
   */
  async revealBlock(
    block: string,
    text = "",
    timeoutMs = 12_000
  ): Promise<{ ok: boolean; matchedBy?: string; reason?: string }> {
    if (!block && !text.trim()) return { ok: false, reason: "empty-block" };
    try {
      const result = (await this.callFrontend("block.reveal", { block, text }, timeoutMs)) as
        | { ok?: boolean; matchedBy?: string; reason?: string }
        | null;
      if (!result) return { ok: false, reason: "no-result" };
      return {
        ok: result.ok === true,
        ...(result.matchedBy ? { matchedBy: result.matchedBy } : {}),
        ...(result.reason ? { reason: result.reason } : {}),
      };
    } catch (error) {
      return { ok: false, reason: (error as Error)?.message ?? String(error) };
    }
  }

  private reply(id: number, ok: boolean, value: unknown): void {
    if (this.disposed) return;
    this.frame.contentWindow?.postMessage(
      {
        __tineOutline: "reply",
        session: this.session,
        id,
        ok,
        ...(ok ? { result: value } : { error: value }),
      },
      this.origin
    );
  }

  /** One-way notice to the iframe (the reply channel is request/response only). */
  private notify(name: string, payload?: unknown): void {
    if (this.disposed) return;
    this.frame.contentWindow?.postMessage(
      { __tineOutline: "event", session: this.session, name, payload },
      this.origin
    );
  }

  private async headerOf(path: string): Promise<string> {
    const cached = this.frontmatter.get(path);
    if (cached !== undefined) return cached;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFileClass)) return "";
    try {
      const raw = splitFrontmatter(await this.app.vault.cachedRead(file)).raw;
      this.frontmatter.set(path, raw);
      return raw;
    } catch {
      return "";
    }
  }

  /** Render the shared new-note template for a page Tine is about to create.
   *  The template is Templater's, so it has to run through the host's Templater
   *  core; the staging note it uses lives under the plugin's own tmp folder and
   *  is removed before this returns. */
  private async externalTemplateText(path: string): Promise<string | null> {
    if (!/\.md$/i.test(path)) return null;
    const baseName = path.split("/").pop()?.replace(/\.md$/i, "") || "Untitled";
    try {
      return await renderNewNoteTemplateText(this.app, { baseName });
    } catch (error) {
      console.warn("[tine] external new-note template render failed", error);
      return null;
    }
  }

  /** A new Tine page has no on-disk header for `mergeProperties` to preserve.
   *  Seed that key from the external template before the first submit so the
   *  full YAML header (including nested values a `key::` preamble cannot hold)
   *  is available to the merge. */
  private async seedExternalFrontmatter(path: string): Promise<void> {
    if (this.frontmatter.has(path)) return;
    const text = await this.externalTemplateText(path);
    if (!text) return;
    const header = splitFrontmatter(text).raw;
    if (!header) return;
    this.frontmatter.set(path, header);
    this.baselines.set(path, header);
  }

  /**
   * PageHost 的 buffer 是磁盘原文：YAML 头在 `pre_block` 里。前端只认识
   * Tine 的 `key::` preamble，所以事件下行时把 YAML 换成 preamble，
   * 提交上行时再折回 YAML。页面的块结构完全不动，frontmatter 逐字节保留。
   */
  private onKernelEvent(event: Record<string, unknown>): void {
    if (event.event !== "page-mail") return;
    const mail = event.mail as {
      session?: number;
      key?: string;
      page?: { version?: number; text?: { kind?: string; dto?: { pre_block?: string | null } } } | null;
    } | null;
    if (!mail || typeof mail.key !== "string") return;
    this.mailSeen.set(mail.key, Date.now());
    this.scheduleDirtyRefresh(60);
    if (typeof mail.page?.version === "number") this.mailVersions.set(mail.key, mail.page.version);
    // page-mail 的 key 通常就是 vault 相对路径；完整 YAML 编辑器写盘后要靠它
    // 找到 PageHost 里的旧页面并丢弃缓冲。
    if (this.app.vault.getAbstractFileByPath(mail.key)) {
      this.openedPages.set(mail.key, {
        session: typeof mail.session === "number" ? mail.session : 0,
        id: this.openSeq,
        key: mail.key,
      });
    }
    const dto = mail.page?.text?.kind === "page" ? mail.page.text.dto : undefined;
    if (dto && typeof dto.pre_block === "string" && dto.pre_block.trimStart().startsWith("---")) {
      // PageHost 的 pre_block 是“第一个块之前的全部文本”：YAML 头以及紧跟
      // 在头后、没有 bullet 的普通段落都在这里。只把 `---...---` 当 header，
      // 后面的正文要保留在 pre_block 里，否则 mail 会把整段正文吞掉。
      const parts = splitFrontmatter(dto.pre_block);
      this.frontmatter.set(mail.key, parts.raw);
      const preamble = headerToPreamble(parts.raw);
      dto.pre_block = [preamble, parts.body].filter((text) => text.trim()).join("\n\n") || null;
    }
    this.notify("page.mail", mail);
  }

  /**
   * 上行：Tine 的 `pre_block` 是 `key::` preamble（或 null），磁盘要的是
   * 用户选的属性语法。`mergeProperties` 只改能双向表达的行，Tine 没看到的键原样保留。
   */
  private async pageDtoForSubmit(key: string, dto: Record<string, unknown>): Promise<unknown> {
    if (!dto || typeof dto !== "object") return dto;
    const preBlock = typeof dto.pre_block === "string" ? dto.pre_block : "";
    const format = normalizePagePropertyFormat(this.propertiesFormat());
    if (preBlock.trimStart().startsWith("---") && format === "obsidian") {
      // 已经是磁盘头（直接来自旧 buffer 的 DTO），不要二次折。pre_block 后面
      // 可能还跟着第一个 bullet 之前的正文，frontmatter 只缓存真正的 header。
      const raw = splitFrontmatter(preBlock).raw;
      this.frontmatter.set(key, raw);
      this.baselines.set(key, raw);
      return dto;
    }
    const original = await this.headerOf(key);
    if (!this.syncProperties()) {
      if (original) dto.pre_block = original.replace(/\n$/, "");
      return dto;
    }
    const merged = mergeProperties(original, preBlock, format, this.baselines.get(key));
    const header = merged.header ? merged.header.replace(/\r?\n$/, "") : "";
    if (header) this.frontmatter.set(key, header);
    else this.frontmatter.delete(key);
    this.baselines.set(key, header);
    // pre_block 里除属性行外还可能有“第一个 bullet 之前的普通段落”。它们
    // 不是 block，不能丢；换回 YAML 头后要把正文重新接在 header 后面。
    const body = merged.body.replace(/\s+$/, "");
    dto.pre_block = [header, body].filter((text) => text.trim()).join("\n\n") || null;
    return dto;
  }

  private async dispatch(request: RpcRequest): Promise<void> {
    try {
      const result = await this.run(request.method, request.payload);
      this.reply(request.id, true, result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as { code?: string })?.code ?? "host-error";
      this.timing(`rpc error method=${request.method} code=${code} message=${message}`);
      if (this.onError && code !== "conflict" && code !== "stale") this.onError(message);
      this.reply(request.id, false, { code, message });
    }
  }

  private async run(method: string, payload: unknown): Promise<unknown> {
    switch (method) {
      case "graph.snapshot": {
        const started = Date.now();
        const initialPath = (payload as { path?: string } | undefined)?.path;
        const snapshot = await this.snapshot(initialPath);
        this.timing(
          `snapshot=${Date.now() - started}ms paths=${snapshot.paths.length}${this.kernelGraph?.() ? " (kernelGraph)" : ""}`,
        );
        return snapshot;
      }
      case "graph.journalSections": {
        // Tine 的 locateSectionsPages 走的是 iframe 里的 WASM 图查询；内核图
        // 只种当前页，查不到其它页面。这里直接扫 Tine 根下的文件标记。
        // 结果缓存几秒：每次重开页面都读一遍全库文件在大型库里太重。
        if (this.journalSections && Date.now() - this.journalSections.at < 5_000) {
          return this.journalSections.names;
        }
        const root = this.tinePageRoot();
        const files = this.app.vault
          .getMarkdownFiles()
          .filter((file) => !root || file.path.startsWith(`${root}/`));
        const names: string[] = [];
        for (const file of files) {
          try {
            const text = await this.app.vault.cachedRead(file);
            if (/^\s*tine\.journal-sections::?\s*true\s*$/im.test(text)) {
              names.push(file.basename);
            }
          } catch {
            // 单个文件读失败不影响其它页面。
          }
        }
        this.journalSections = { at: Date.now(), names };
        this.timing(`graph.journalSections files=${files.length} names=${names.length}`);
        return names;
      }
      case "graph.page": {
        // 原生 Backend::getPage：页由后端解析，前端不再为开一页而建整库图。
        const name = (payload as { name?: string })?.name ?? "";
        const kind = (payload as { kind?: string })?.kind === "journal" ? "journal" : "page";
        const started = Date.now();
        const reply = await kernelCall("page", { name, kind });
        this.timing(
          `graph.page name=${name} found=${String(reply.found)} ${Date.now() - started}ms`,
        );
        return reply.found ? reply.json : null;
      }
      case "graph.pageByPath": {
        // 精确物理路径读取：同名文件（根目录 test.md 与 resources/.../test.md）
        // 不能按 basename 猜，否则 Tine 的 path-pinned 路由会拿到另一篇而拒绝打开。
        const path = (payload as { path?: string })?.path ?? "";
        const started = Date.now();
        const reply = await kernelCall("pageByPath", { path });
        this.timing(
          `graph.pageByPath path=${path} found=${String(reply.found)} ${Date.now() - started}ms`,
        );
        return reply.found ? reply.json : null;
      }
      case "graph.unlinked":
        return kernelCall("unlinked", { name: (payload as { name?: string })?.name ?? "" }).then(
          (reply) => reply.json ?? [],
        );
      case "graph.inventory": {
        // 图刚 open 完就取，会拿到 rev=0 的不完整清单（warm 期）。
        // 等一次再取；稳定态的 rev 为 "1"。
        const read = async () => (await kernelCall("inventory", {})) as {
          json?: { rev?: string };
        };
        let reply = await read();
        if (!reply.json || reply.json.rev === "0") {
          await new Promise((resolve) => setTimeout(resolve, 200));
          reply = await read();
        }
        return reply.json ?? { rev: "0", entries: [], unreadable: [] };
      }
      case "graph.backlinks":
        return kernelCall("backlinks", { name: (payload as { name?: string })?.name ?? "" }).then(
          (reply) => reply.json ?? [],
        );
      case "graph.journalFeed": {
        // The front-end kernel seed holds only the URL page, so its local
        // journal feed sees one or two days. The resident kernel owns the
        // full live store; ask it for the window instead.
        const args = payload as {
          limit?: number;
          beforeDay?: number | null;
          waitForReferences?: boolean;
          throughDay?: number | null;
        };
        const started = Date.now();
        const reply = await kernelCall(
          "journalFeed",
          {
            limit: args.limit ?? 3,
            beforeDay: args.beforeDay ?? null,
            waitForReferences: args.waitForReferences === true,
            throughDay: args.throughDay ?? null,
          },
          60_000,
        );
        this.timing(`graph.journalFeed ${Date.now() - started}ms`);
        return { json: reply.json ?? null };
      }
      case "graph.journalContentDays":
        return kernelCall("journalContentDays", {}).then((reply) => ({
          json: reply.json ?? [],
        }));
      case "graph.meta":
        // 核心里那份 GraphMeta（含 logical_outdenting / enable_tooltip 这类
        // 「活在核心里」的设置）原样交给前端，替代浏览器 mock 的空默认。
        return this.readCoreMeta();
      case "graph.config": {
        // 写 config.edn 由内核做；写完它会重开一次库，回传新的 meta。
        // 这里把任意 JSON value 直传：Tine 的整个图配置面都走这一个口。
        const flags = payload as { key?: string; value?: unknown; page?: string; enabled?: boolean };
        const args: Record<string, unknown> = { key: flags.key ?? "" };
        if ("value" in flags) args.value = flags.value;
        else args.enabled = flags.enabled === true ? "true" : "false";
        if (typeof flags.page === "string") args.page = flags.page;
        const reply = await kernelCall("config.set", args, 60_000);
        this.timing(`graph.config key=${flags.key} enabled=${String(flags.enabled)}`);
        const meta = reply.json ?? null;
        if (meta) {
          const enriched = await this.enrichCoreMeta(meta);
          reply.json = enriched;
          this.onCoreMeta?.(enriched);
          this.notify("graph.meta", enriched);
        }
        return reply;
      }
      case "page.windowReloaded": {
        // window_reloaded rotates the host session. The front end retries this
        // bind on a flaky first paint, and rotating twice would leave the page
        // already opened under the previous session: a fast second open then
        // looks like "opened with unsaved content". One bridge lifetime maps
        // to one host window session; late retries reuse the answer.
        if (!this.windowReloadedResult) {
          const reply = await kernelCall("host.windowReloaded", {}, 60_000);
          this.windowReloadedResult = reply.json as { session: number; nextId: number };
          if (typeof this.windowReloadedResult?.nextId === "number") {
            this.kernelSeq = Math.max(this.kernelSeq, this.windowReloadedResult.nextId - 1);
          }
          this.timing(`page.windowReloaded session=${String(this.windowReloadedResult?.session)}`);
        }
        return this.windowReloadedResult;
      }
      case "page.lastChanged":
        return this.pageLastChanged(payload as { path?: string; currentText?: string });
      case "page.open": {
        const p = payload as {
          session?: number;
          id?: number;
          page?: { name?: string; kind?: "journal" | "page"; path?: string | null };
          pages?: { id: number; path: string; name?: string }[];
        };
        if (Array.isArray(p.pages)) {
          // Tine's ordered lane sends all back-to-back opens in one request,
          // in id order. Keep the same order into the host: admission rejects
          // reversed ids, which surfaced as "already open with unsaved edits"
          // when two fast clicks opened the same page twice.
          const replies: unknown[] = [];
          for (const item of p.pages) {
            this.noteKernelId(item.id);
            const reply = await kernelCall(
              "host.open",
              { session: p.session ?? 0, id: item.id, path: item.path, name: item.name ?? "" },
              60_000,
            );
            replies.push(reply.json);
            const key = (reply.json as { key?: unknown } | null)?.key;
            if (typeof key === "string") {
              this.maybeSynthesizeOpenMail(p.session ?? 0, item.id, key, item.path);
            }
          }
          return replies;
        }
        const name = String(p.page?.name ?? "");
        const kind = p.page?.kind === "journal" ? "journal" : "page";
        this.noteKernelId(p.id);
        let path = p.page?.path ?? null;
        if (!path) path = await this.resolveOpenPath(name, kind);
        const reply = await kernelCall(
          "host.open",
          { session: p.session ?? 0, id: p.id ?? 0, path, name },
          60_000,
        );
        this.timing(
          `page.open session=${String(p.session)} id=${String(p.id)} path=${path} key=${String((reply.json as { key?: string })?.key)} refusal=${String((reply.json as { refusal?: unknown })?.refusal ?? "none")}`,
        );
        const key = (reply.json as { key?: unknown } | null)?.key;
        if (typeof key === "string" && path) {
          this.openedPages.set(path, { session: p.session ?? 0, id: p.id ?? 0, key });
          this.scheduleDirtyRefresh(30);
        }
        const hasText = payload !== null && typeof payload === "object" && "text" in payload;
        if (typeof key === "string" && !hasText) {
          this.maybeSynthesizeOpenMail(p.session ?? 0, p.id ?? 0, key, path);
        }
        return reply.json;
      }
      case "page.submit": {
        const p = payload as {
          session: number;
          id: number;
          key: string;
          dto: Record<string, unknown>;
          version: number;
          resolve: unknown;
          kinds: unknown;
        };
        const kinds = Array.isArray(p.kinds) ? p.kinds : [];
        this.noteKernelId(p.id);
        if (kinds.includes("create-page")) await this.seedExternalFrontmatter(p.key);
        const dto = await this.pageDtoForSubmit(p.key, p.dto);
        // Tine 的浏览器图从 page.open 的 text 注入页面，它自己的 version 可能
        // 还是 0；PageHost 的版本只在 page-mail 里。提交时以宿主 mail 的版本
        // 为准，否则 source() 找不到基线，会把普通保存当成“磁盘已改”。
        const submitVersion = p.version || this.mailVersions.get(p.key) || 0;
        const reply = await kernelCall(
          "host.submit",
          {
            session: p.session,
            id: p.id,
            key: p.key,
            dto,
            version: submitVersion,
            resolve: p.resolve ?? null,
            kinds: p.kinds ?? [],
          },
          60_000,
        );
        const refusal = reply.refusal ?? null;
        if (!refusal) {
          // Hold 开后提交只进 PageHost 内存；先标脏，Ctrl+S 才写盘。
          this.markDirtyPaths([p.key]);
        }
        return refusal;
      }
      case "page.move": {
        const p = payload as {
          session: number;
          id: number;
          source: [string, Record<string, unknown>, number];
          receiver: [string, Record<string, unknown>, number];
          kinds: unknown;
        };
        const moveKinds = Array.isArray(p.kinds) ? p.kinds : [];
        this.noteKernelId(p.id);
        if (moveKinds.includes("create-page")) await this.seedExternalFrontmatter(p.receiver[0]);
        const source = [
          p.source[0],
          await this.pageDtoForSubmit(p.source[0], p.source[1]),
          p.source[2],
        ];
        const receiver = [
          p.receiver[0],
          await this.pageDtoForSubmit(p.receiver[0], p.receiver[1]),
          p.receiver[2],
        ];
        const reply = await kernelCall(
          "host.move",
          { session: p.session, id: p.id, source, receiver, kinds: p.kinds ?? [] },
          60_000,
        );
        if (!reply.refusal) this.markDirtyPaths([p.source[0], p.receiver[0]]);
        return reply.refusal ?? null;
      }
      case "page.discard":
      case "page.close": {
        const p = payload as { session: number; id: number; key: string };
        this.noteKernelId(p.id);
        const reply = await kernelCall(
          method === "page.discard" ? "host.discard" : "host.close",
          { session: p.session, id: p.id, key: p.key },
          60_000,
        );
        if (!reply.refusal && method === "page.discard") this.clearDirtyPaths([p.key]);
        else if (!reply.refusal) this.scheduleDirtyRefresh(30);
        return reply.refusal ?? null;
      }
      case "page.delete": {
        const p = payload as {
          session: number;
          name: string;
          kind: "journal" | "page";
          expectedPath?: string;
        };
        const reply = await kernelCall(
          "host.delete",
          {
            session: p.session,
            name: p.name,
            kind: p.kind,
            expectedPath: p.expectedPath ?? null,
          },
          60_000,
        );
        this.scheduleDirtyRefresh(30);
        return reply.json;
      }
      case "page.deleteFile": {
        const p = payload as { session: number; path: string; baseRev: string };
        const reply = await kernelCall("host.deleteFile", p, 60_000);
        if (typeof p.path === "string" && p.path) this.clearDirtyPaths([p.path]);
        this.scheduleDirtyRefresh(30);
        return reply.json;
      }
      case "page.wait": {
        const p = payload as {
          session: number;
          needs: unknown[];
          boundMs: number;
          departure: boolean;
        };
        const reply = await kernelCallRetry("host.wait", p, 20_000, 3);
        return reply.json;
      }
      case "page.saveNow": {
        const p = payload as { session: number; keys: string[] };
        this.armOwnWrite(p.keys ?? []);
        try {
          await kernelCallRetry("host.saveNow", p, 30_000, 2);
        } finally {
          this.scheduleDirtyRefresh(30);
        }
        return null;
      }
      case "save.commit": {
        // 前端按住 Ctrl+S 直接 flushAll：等发布完成后刷新脏状态/宿主缓存。
        this.scheduleDirtyRefresh(0);
        return true;
      }
      case "page.owed": {
        const p = payload as { session: number; paths: string[] | null };
        const reply = await kernelCallRetry("host.owed", p, 15_000, 2);
        return reply.json;
      }
      case "page.draftsRetry": {
        await kernelCall("host.draftsRetry", {}, 60_000);
        return null;
      }
      case "file.write":
        return this.writeFile(payload as { path: string; text: string | null });
      case "file.delete":
        return this.deleteFile(payload as { path: string });
      case "asset.read":
        return this.readAsset(payload as { path: string });
      case "asset.write":
        return this.writeAsset(payload as { path: string; base64: string });
      case "open.vaultFile":
        return this.openVaultFile(payload as { path: string });
      case "open.external":
        return this.openExternal(payload as { url: string });
      case "open.link":
        return this.openLink(payload as { linktext: string });
      case "links.index":
        return this.linkIndex();
      case "links.open":
        return this.openTreeLink(payload as { name: string; newTab?: boolean });
      case "page.openTab": {
        // 库内页链接按设置决定：新标签页打开（默认）或在当前 Tine 标签页跳转。
        const request = (payload ?? {}) as { name?: string; newTab?: boolean };
        const rawName = String(request.name ?? "");
        const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? null;
        const name = rawName ? vaultPathFromFileUrl(rawName, base) : rawName;
        this.timing(`page.openTab enter name=${name} explicitNewTab=${String(request.newTab === true)}`);
        try {
          if (!name) return { opened: false };
          const file = this.resolveVaultLinkFile(name);
          if (!file) {
            this.timing(`page.openTab MISS name=${name}`);
            return { opened: false };
          }
          const newTab = this.linkOpensInNewTab?.(request.newTab === true) ?? request.newTab === true;
          this.timing(`page.openTab name=${name} file=${file.path} mode=${newTab ? "newTab" : "currentTab"}`);
          if (this.openLinkedFile) {
            await this.openLinkedFile(file, newTab);
          } else {
            const leaf = newTab
              ? this.app.workspace.getLeaf("tab")
              : this.app.workspace.getLeaf(false);
            await leaf.setViewState({ type: "tine-outline-editor-view", state: { file: file.path } });
            this.app.workspace.setActiveLeaf(leaf, { focus: true });
            if (newTab) this.app.workspace.revealLeaf(leaf);
          }
          return { opened: true, newTab };
        } catch (error) {
          this.timing(`page.openTab FAILED ${String((error as Error)?.message ?? error)}`);
          return { opened: false };
        }
      }
      case "commands.list": {
        // Tine's command palette also lists Obsidian's own command registry, so
        // one launcher reaches both the editor and the vault.  Obsidian's
        // typings expose only executeCommandById here, but the runtime registry
        // is the `commands` record the command palette itself reads.
        const registry = (
          this.app.commands as unknown as {
            commands?: Record<string, { id?: string; name?: string }>;
          }
        ).commands;
        return Object.entries(registry ?? {}).map(([id, command]) => ({
          id: command.id ?? id,
          name: command.name ?? id,
        }));
      }
      case "commands.run": {
        const id = String((payload as { id?: unknown })?.id ?? "");
        if (!id) return false;
        try {
          return this.app.commands.executeCommandById(id);
        } catch (error) {
          this.timing(`commands.run FAILED id=${id} ${String((error as Error)?.message ?? error)}`);
          return false;
        }
      }
      case "editor.prefs.patch": {
        const raw = payload as {
          wideMode?: unknown;
          showHelpButton?: unknown;
          pagePropertiesFormat?: unknown;
          shortcuts?: unknown;
        } | undefined;
        const patch: TineEditorPrefsPatch = {};
        if (typeof raw?.wideMode === "boolean") patch.wideMode = raw.wideMode;
        if (typeof raw?.showHelpButton === "boolean") patch.showHelpButton = raw.showHelpButton;
        if (raw?.pagePropertiesFormat === "obsidian" || raw?.pagePropertiesFormat === "tine") {
          patch.pagePropertiesFormat = raw.pagePropertiesFormat;
        }
        if (raw?.shortcuts !== undefined) patch.shortcuts = normalizeShortcutOverrides(raw.shortcuts);
        if (
          patch.wideMode === undefined
          && patch.showHelpButton === undefined
          && patch.pagePropertiesFormat === undefined
          && patch.shortcuts === undefined
        ) return false;
        this.onEditorPrefsChange?.(patch);
        return true;
      }
      case "editor.shortcuts.catalog": {
        this.shortcutCatalogReply(payload as { id?: number; rows?: unknown });
        return true;
      }
      case "page.diag": {
        const line = String((payload as { line?: unknown })?.line ?? "");
        if (line) this.timing(line);
        return true;
      }
      case "page.opened":
        this.pageOpened(payload as { id?: number; ok?: boolean; reason?: string });
        return true;
      case "route.opened":
        this.routeOpened(payload as { id?: number; ok?: boolean; reason?: string });
        return true;
      case "page.forgotten":
        this.pageForgotten(payload as { id?: number; ok?: boolean; reason?: string });
        return true;
      case "journal.format":
        this.formatReply(payload as { id?: number; format?: string });
        return true;
      case "page.pong": {
        const waiter = this.pongWaiter;
        const nonce = (payload as { nonce?: number })?.nonce;
        // page.ready can be lost when a preloaded frame boots before the host
        // bridge attaches; the ping answer repairs that without a rebuild.
        if ((payload as { ready?: boolean })?.ready === true) this.pageReadySignal();
        if (waiter && waiter.nonce === nonce) {
          this.pongWaiter = null;
          waiter.settle();
        }
        return true;
      }
      case "page.ready":
        this.pageReadySignal();
        return true;
      case "blockLink.state": {
        const paths = (payload as { paths?: unknown })?.paths;
        if (!Array.isArray(paths) || !this.blockLinks) return [];
        return this.blockLinks.state(paths.map((path) => String(path ?? "")));
      }
      case "blockLink.reveal": {
        const path = String((payload as { path?: unknown })?.path ?? "");
        return path && this.blockLinks ? this.blockLinks.reveal(path) : false;
      }
      case "blockLink.locate": {
        const path = String((payload as { path?: unknown })?.path ?? "");
        return path && this.blockLinks ? this.blockLinks.locate(path) : false;
      }
      case "external_page_template": {
        const key = String((payload as { key?: unknown })?.key ?? "");
        const text = await this.externalTemplateText(key);
        if (!text) return null;
        const parts = splitFrontmatter(text);
        return { preBlock: headerToPreamble(parts.raw), body: parts.body };
      }
      case "yaml.validate": {
        const text = String((payload as { text?: unknown })?.text ?? "");
        try {
          const parsed = parseYaml(text) as unknown;
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            return { ok: false, error: "顶层必须是 YAML 键值对" };
          }
          return { ok: true };
        } catch (error) {
          return { ok: false, error: String((error as Error)?.message ?? error) };
        }
      }
      case "ping":
        return "pong";
      default:
        throw Object.assign(new Error(`Unknown host method ${method}`), { code: "unknown-method" });
    }
  }

  private journalConfigText(): string {
    const format = (this.journalTitleFormat?.() ?? "yyyy_MM_dd")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"');
    return `{:journal/page-title-format "${format}" :journal/file-name-format "${format}"}`;
  }

  private async snapshot(initialPath?: string): Promise<{ paths: string[]; texts: string[]; times: Record<string, number>; root: string; kernelGraph?: boolean }> {
    if (this.kernelGraph?.()) {
      // 路线二：图在后端。帧仍需要一个「种子」：URL 里的初始页和
      // config.edn。只给空图会让 Tine 的冷启动路由先查 WASM 图，查不到
      // 就报 "selected physical page is no longer available at that path"，
      // 而宿主还没来得及 page.open。日记还需要同一份标题格式，否则页面
      // 名是默认的 `Dec 9th, 2026`，与 URL 里的 `2026_12_09` 不匹配。
      const paths: string[] = ["logseq/config.edn"];
      const texts: string[] = [this.journalConfigText()];
      const times: Record<string, number> = {};
      const seedPaths = new Set<string>();
      if (initialPath) {
        const relative = validRelative(initialPath);
        if (relative) seedPaths.add(relative);
      }
      for (const path of this.initialPages?.() ?? []) {
        const relative = validRelative(path);
        if (relative) seedPaths.add(relative);
      }
      for (const relative of seedPaths) {
        const file = this.app.vault.getAbstractFileByPath(relative);
        if (!(file instanceof TFileClass) || !isGraphFile(relative)) continue;
        try {
          const raw = await this.app.vault.cachedRead(file);
          const parts = splitFrontmatter(raw);
          if (parts.raw) this.frontmatter.set(file.path, parts.raw);
          const time = Math.floor(file.stat.mtime / 1000);
          this.times.set(file.path, time);
          paths.push(file.path);
          texts.push(this.syncProperties() ? pageTextForTine(parts.raw, parts.body) : parts.body);
          times[file.path] = time;
        } catch (error) {
          this.timing(`snapshot initial page unreadable path=${relative} ${String(error)}`);
        }
      }
      this.timing(`snapshot=seed kernelGraph paths=${paths.length} seeds=${seedPaths.size}`);
      return { paths, texts, times, root: this.app.vault.getName(), kernelGraph: true };
    }
    // 只合并并发的同一个冷启动请求；拿到结果就释放整库文本，不常驻内存。
    const pending = (this.snapshotPromise ??= readVaultSnapshot(this.app));
    let entries: SnapshotEntry[];
    try {
      entries = await pending;
    } finally {
      if (this.snapshotPromise === pending) this.snapshotPromise = null;
    }
    const times: Record<string, number> = {};
    const paths: string[] = [];
    const texts: string[] = [];
    for (const entry of entries) {
      const parts = splitFrontmatter(entry.text);
      if (parts.raw) this.frontmatter.set(entry.path, parts.raw);
      // Tine has no YAML: show the header as its own `key:: value` page
      // properties, so the note's properties are visible and editable there.
      // The cached entry keeps the bytes from disk, so convert into a copy.
      paths.push(entry.path);
      texts.push(this.syncProperties() ? pageTextForTine(parts.raw, parts.body) : parts.body);
      times[entry.path] = entry.time;
      this.times.set(entry.path, entry.time);
    }
    // `readVaultSnapshot` only carries Markdown, so the browser graph would
    // fall back to Tine's default journal title and show "Dec 9th, 2026". Seed
    // the same minimal config the kernel graph gets; an existing snapshot
    // config wins, so a real vault's other settings are not overwritten.
    if (!paths.includes("logseq/config.edn")) {
      paths.unshift("logseq/config.edn");
      texts.unshift(this.journalConfigText());
      times["logseq/config.edn"] = 0;
    }
    return {
      paths,
      texts,
      times,
      root: (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "",
    };
  }

  private async currentTime(path: string): Promise<number | null> {
    try {
      const stat = await this.app.vault.adapter.stat(path);
      return stat ? Math.floor(stat.mtime / 1000) : null;
    } catch {
      return null;
    }
  }

  private async currentStamp(path: string): Promise<{ mtime: number; size: number } | null> {
    try {
      const stat = await this.app.vault.adapter.stat(path);
      return stat ? { mtime: Math.floor(stat.mtime), size: stat.size } : null;
    } catch {
      return null;
    }
  }

  private fileWritten(path: string): void {
    if (!path) return;
    try {
      this.onFileWritten?.(path);
    } catch {
      // 自动提交是旁路能力，不能影响页面写入本身。
    }
  }

  private async writeFile(payload: { path: string; text: string | null }): Promise<{ path: string; time: number } | null> {
    const path = validRelative(payload.path);
    if (!path) throw Object.assign(new Error("Invalid vault path"), { code: "invalid-path" });
    if (payload.text === null) return this.deleteFile({ path });
    if (typeof payload.text !== "string") {
      throw Object.assign(new Error("Invalid page text"), { code: "invalid-text" });
    }
    // Fold the page properties Tine shows back into the YAML header. The
    // header of a page opened after the first snapshot is not in memory yet,
    // so read it from disk rather than treating the note as header-less.
    let original = this.frontmatter.get(path);
    if (original === undefined) {
      const known = this.app.vault.getAbstractFileByPath(path);
      original = known instanceof TFileClass ? splitFrontmatter(await this.app.vault.cachedRead(known)).raw : "";
      this.frontmatter.set(path, original);
    }
    let text: string;
    if (this.syncProperties()) {
      const merged = mergeProperties(
        original,
        payload.text,
        normalizePagePropertyFormat(this.propertiesFormat()),
        this.baselines.get(path),
      );
      text = merged.header ? `${merged.header}\n${merged.body}` : merged.body;
      this.frontmatter.set(path, merged.header);
      this.baselines.set(path, merged.header);
    } else {
      text = original ? original + payload.text : payload.text;
    }

    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing && !(existing instanceof TFileClass)) {
      throw Object.assign(new Error(`A folder occupies ${path}`), { code: "not-a-file" });
    }
    const known = this.times.get(path);
    const current = existing ? Math.floor(existing.stat.mtime / 1000) : null;
    const recentlyWritten = Date.now() - (this.lastOwnWrite.get(path) ?? 0) < 3000;
    if (known !== undefined && current !== null && Math.abs(current - known) > 1 && !recentlyWritten) {
      throw Object.assign(new Error(`${path} changed outside Tine`), { code: "conflict" });
    }

    // 在 vault.modify 之前打标：modify 事件同步派发时，监听方能把这次写盘
    // 认成 Tine 自己的，不会反过来触发一次软重载。
    this.lastOwnWrite.set(path, Date.now());
    this.ownWrites.add(path);
    try {
      if (existing) {
        await this.app.vault.modify(existing as TFile, text);
      } else {
        const folder = path.split("/").slice(0, -1).join("/");
        if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
          await this.app.vault.createFolder(folder).catch(() => undefined);
        }
        await this.app.vault.create(path, text);
      }
      const time = (await this.currentTime(path)) ?? Math.floor(Date.now() / 1000);
      this.times.set(path, time);
      const stamp = await this.currentStamp(path);
      if (stamp) this.stamps.set(path, stamp);
      else this.stamps.delete(path);
      if (!existing) this.invalidateLinks();
      // 图在常驻内核里：写完后让内核重读，否则反链/清单还是旧内容。
      if (this.kernelGraph?.()) {
        void kernelCall("reload", { path }).then(
          () => this.timing(`kernel reload path=${path}`),
          (error) =>
            this.timing(`kernel reload failed path=${path} ${String((error as Error)?.message ?? error)}`),
        );
      }
      this.fileWritten(path);
      return { path, time };
    } finally {
      this.ownWrites.delete(path);
    }
  }

  private async deleteFile(payload: { path: string }): Promise<{ path: string; time: number }> {
    const path = validRelative(payload.path);
    if (!path) throw Object.assign(new Error("Invalid vault path"), { code: "invalid-path" });
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFileClass) await this.app.vault.delete(existing, true);
    this.times.delete(path);
    this.stamps.delete(path);
    this.frontmatter.delete(path);
    this.baselines.delete(path);
    this.lastOwnWrite.set(path, Date.now());
    this.invalidateLinks();
    this.fileWritten(path);
    return { path, time: Math.floor(Date.now() / 1000) };
  }

  /** Tine changed the vault: rebuild link targets on the next request. */
  private invalidateLinks(): void {
    this.links?.invalidate?.();
    this.notify("links.changed");
  }

  private async readAsset(payload: { path: string }): Promise<{ path: string; base64: string }> {
    const read = async (file: TFileClass): Promise<{ path: string; base64: string }> => {
      if (file.stat.size > MAX_ASSET_BYTES) {
        throw Object.assign(new Error("Asset is too large"), { code: "asset-too-large" });
      }
      const bytes = await this.app.vault.readBinary(file);
      return { path: file.path, base64: toBase64(bytes) };
    };
    const raw = typeof payload?.path === "string" ? payload.path : "";
    // A leading `/` is the renderer's graph-root-relative name for a vault
    // file outside `assets/` (relative resource links resolved from the note).
    if (raw.startsWith("/")) {
      const relative = validRelative(raw.slice(1));
      if (!relative) throw Object.assign(new Error("Invalid asset path"), { code: "invalid-path" });
      const file = this.app.vault.getAbstractFileByPath(relative);
      if (!(file instanceof TFileClass)) {
        throw Object.assign(new Error(`Asset not found: ${relative}`), { code: "asset-missing" });
      }
      return read(file);
    }
    const requested = validRelative(raw);
    if (!requested) throw Object.assign(new Error("Invalid asset path"), { code: "invalid-path" });
    const candidates = requested.startsWith("assets/") ? [requested] : [`assets/${requested}`, requested];
    for (const candidate of candidates) {
      const file = this.app.vault.getAbstractFileByPath(candidate);
      if (file instanceof TFileClass) return read(file);
    }
    throw Object.assign(new Error(`Asset not found: ${requested}`), { code: "asset-missing" });
  }

  private async writeAsset(payload: { path: string; base64: string }): Promise<{ path: string }> {
    let path = validRelative(payload.path);
    if (!path) throw Object.assign(new Error("Invalid asset path"), { code: "invalid-path" });
    if (!path.startsWith("assets/")) path = `assets/${path}`;
    const bytes = fromBase64(payload.base64);
    if (bytes.byteLength > MAX_ASSET_BYTES) {
      throw Object.assign(new Error("Asset is too large"), { code: "asset-too-large" });
    }
    const folder = path.split("/").slice(0, -1).join("/");
    if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
      await this.app.vault.createFolder(folder).catch(() => undefined);
    }
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer;
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFileClass) await this.app.vault.modifyBinary(existing, buffer);
    else await this.app.vault.createBinary(path, buffer);
    return { path };
  }

  /** Open a vault file named by a rendered resource link (relative file links
 * and asset links). A leading `/` is the same graph-root-relative marker
 * asset.read accepts; other names keep Tine's assets-relative meaning. */
private async openVaultFile(payload: { path: string }): Promise<boolean> {
  const raw = typeof payload?.path === "string" ? payload.path : "";
  let relative: string | null = null;
  if (raw.startsWith("/")) relative = validRelative(raw.slice(1));
  else if (raw) {
    const name = validRelative(raw);
    if (name) {
      relative = this.app.vault.getAbstractFileByPath(`assets/${name}`) ? `assets/${name}` : name;
    }
  } else relative = "assets";
  if (!relative) return false;
  const file = this.app.vault.getAbstractFileByPath(relative);
  if (!(file instanceof TFileClass)) return false;
  await this.app.workspace.getLeaf(false).openFile(file);
  return true;
}

private async openExternal(payload: { url: string }): Promise<void> {
    const url = String(payload.url ?? "");
    if (!/^(https?|mailto):/i.test(url)) {
      throw Object.assign(new Error("Refused non-web URL"), { code: "refused-url" });
    }
    this.hostWindow.open(url, "_blank", "noopener,noreferrer");
  }

  private async openLink(payload: { linktext: string }): Promise<void> {
    const linktext = String(payload.linktext ?? "");
    if (!linktext) return;
    const newTab = this.linkOpensInNewTab?.(false) ?? true;
    const sourcePath = this.currentTinePath?.() ?? "";
    await this.app.workspace.openLinkText(linktext, sourcePath, newTab ? "tab" : false);
  }

  /** 把 Tine 页链接里的名字（可能是折叠 key、别名或路径）解析成库内文件。 */
  private resolveVaultLinkFile(name: string): TFile | null {
    const raw = name.trim();
    if (!raw) return null;
    const candidates = new Set<string>([raw]);
    const stripped = raw.replace(/^\[\[|\]\]$/g, "").split("|")[0]?.trim() ?? "";
    if (stripped) candidates.add(stripped);
    const noAnchor = stripped.split("#")[0]?.trim() ?? "";
    if (noAnchor) candidates.add(noAnchor);
    for (const candidate of candidates) {
      const byLink = this.app.metadataCache.getFirstLinkpathDest(candidate, "");
      if (byLink instanceof TFileClass) return byLink;
      const byPath = this.app.vault.getAbstractFileByPath(candidate);
      if (byPath instanceof TFileClass) return byPath;
    }
    const lower = noAnchor.toLowerCase();
    const lowerMd = lower.replace(/\.(md|markdown)$/, "");
    const files = this.app.vault.getFiles();
    return (
      files.find(
        (candidate) =>
          candidate.basename.toLowerCase() === lowerMd ||
          candidate.name.toLowerCase() === lower ||
          candidate.path.toLowerCase() === lower ||
          candidate.path.toLowerCase() === `${lowerMd}.md`,
      ) ?? null
    );
  }

  // ------------------------------------------------- `[[...]]` tree links

  /** The vault changed outside Tine: tell the iframe its link index is stale. */
  notifyLinksChanged(): void {
    this.notify("links.changed");
  }

  /** 设置页改了编辑器偏好：走事件通道推给前端，由前端调 Tine 自己的 setter。 */
  applyEditorPrefs(prefs: unknown): void {
    this.notify("editor.prefs", prefs);
  }

  /** 内核里那份 GraphMeta：插件设置页用它显示「逻辑取消缩进 / 引用悬浮预览」。 */
  async readCoreMeta(): Promise<unknown> {
    const meta = (await kernelCall("meta", {})).json ?? null;
    if (!meta) return meta;
    const enriched = await this.enrichCoreMeta(meta);
    this.onCoreMeta?.(enriched);
    return enriched;
  }

  /** 给内核 meta 补上 `.obsidian/types.json` 里的属性类型；Tine 只读展示。 */
  private async enrichCoreMeta(meta: unknown): Promise<unknown> {
    if (!meta || typeof meta !== "object") return meta;
    return {
      ...(meta as Record<string, unknown>),
      obsidian_property_types: await this.readObsidianPropertyTypes(),
    };
  }

  /** `.obsidian/types.json` 的 `types` 表；没有或读坏时返回空表。 */
  private async readObsidianPropertyTypes(): Promise<Record<string, string>> {
    const path = `${this.app.vault.configDir}/types.json`;
    try {
      const raw = await this.app.vault.adapter.read(path);
      const parsed = JSON.parse(raw) as { types?: unknown };
      if (!parsed || typeof parsed.types !== "object" || parsed.types === null) return {};
      const types: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed.types as Record<string, unknown>)) {
        if (typeof value === "string" && value) types[key.trim().toLowerCase()] = value;
      }
      return types;
    } catch {
      return {};
    }
  }

  /** 写 config.edn（内核重开库后回传新 meta），并把新 meta 推给正在跑的 iframe。 */
  async writeCoreFlag(key: string, enabled: boolean): Promise<unknown> {
    const reply = await kernelCall("config.set", {
      key,
      enabled: enabled ? "true" : "false",
    });
    this.timing(`graph.config key=${key} enabled=${enabled}`);
    const meta = reply.json ?? null;
    if (meta) {
      const enriched = await this.enrichCoreMeta(meta);
      this.onCoreMeta?.(enriched);
      this.notify("graph.meta", enriched);
      return enriched;
    }
    return meta;
  }

  /** 内核 meta 被别处刷新（例如插件设置页读到新值）时，让前端跟上。 */
  applyGraphMeta(meta: unknown): void {
    if (meta) this.notify("graph.meta", meta);
  }

  private async linkIndex(): Promise<unknown> {
    if (!this.links) return { entries: [], truncated: false };
    return this.links.index();
  }

  private async openTreeLink(payload: { name: string; newTab?: boolean }): Promise<unknown> {
    const name = String(payload?.name ?? "");
    if (!name) return { opened: false, reason: "empty" };
    if (!this.links) return { opened: false, reason: "host-missing" };
    return this.links.open(name, { newTab: payload?.newTab === true });
  }
}
