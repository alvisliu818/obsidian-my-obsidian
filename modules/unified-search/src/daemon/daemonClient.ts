/**
 * 渲染进程侧的索引内核客户端。
 *
 * 职责：
 *  - 生命周期：spawn 同目录 `tine-kernel.exe --index --http`（崩溃退避重启），
 *    通过 HTTP/SSE 与常驻内核通信
 *  - HTTP 协议：`/ping`、`/api/:op`、`/events`，与 Rust `http_index.rs` 对应
 *  - BlockIndex 兼容 API：小常驻缓存保住**同步**方法（byId 池 / 标签 / 卡片 /
 *    超标签 / 当前文件的块），重查询（backlinksTo / refsToBlock / scan / blocksByPath）
 *    走异步——消费方只需把这几个调用点改成 await（清单见 WIP 文档第三节）。
 *
 * 缓存失效：daemon 每次变更广播 {ev:'changed', version} → 全部缓存作废重拉
 * （量都很小：byId 池 ~90 块、标签几 K 字符串、卡片同理；194ms 的 withIds
 * 池加载只在变更后发生，且是后台异步，不卡 UI）。
 */

import { App, TAbstractFile, TFile, EventRef, Platform } from 'obsidian';
import type { BacklinkEntry } from '../../../md-editor/src/index/blockIndex';

// 复用 BlockIndex 的公开类型，消费方零改动。
export type { IndexedBlock, BacklinkEntry, CardEntry } from '../../../md-editor/src/index/blockIndex';
import type { CardEntry, IndexedBlock } from '../../../md-editor/src/index/blockIndex';
import type { SupertagDef } from '../../../md-editor/src/features/supertags';
import type { KernelEvent } from './kernelApi';
import { createDiscoveryIO } from './kernelApi';
import { HttpTransport } from './httpTransport';
import { EMPTY_INDEX_IGNORE, type IndexIgnoreConfig } from '../../../shared/indexIgnore';

export interface DaemonClientOptions {
  app: App;
  /** 插件数据目录（tine-kernel.exe 所在）。 */
  pluginDir: string;
  /** SQLite 库文件绝对路径。 */
  dbPath: string;
  /** 兼容旧调用点；Rust 内核不需要系统 node。 */
  findNode: () => Promise<string | null>;
  /** 索引忽略（黑名单/白名单正则；热改后调 setIndexIgnore 推送并 sync）。 */
  ignore?: () => IndexIgnoreConfig;
  /** R2a 常驻内核：dispose 只断连不杀（默认开；空闲自退兜底孤儿）。 */
  kernelResident?: boolean;
  /** R2c 内核托盘：spawn 带 --tray 且关闭空闲自退（互斥）。默认关。 */
  kernelTray?: boolean;
  /** R2c 托盘「打开 Obsidian」用的 exe（渲染进程 process.execPath=Obsidian.exe）。 */
  obsidianExe?: string;
  /** 库外文件内容倒排索引开关（ext_fts，2026-11-19 round2）。getter 支持热改，
   *  连接时与热改后都经 setConfig 推送内核（内核侧关=清空 ext_fts+syncExt 跳过）。 */
  extFtsEnabled?: () => boolean;
  /**
   * 惰性索引（2026-12-13）：启动时不跑全库 turboSync。文件由宿主按需 upsert
   * 或分批补索引，避免 9 万文件/300GB 大库在启动阶段逐个 stat。
   */
  lazyIndex?: () => boolean;
  /** 触发 BlockIndex 消费方刷新（onRebuild 监听器的同一条线）。 */
  onChange: () => void;
  /** 内核广播 quitApp（托盘「退出内核并退出 Obsidian」，2026-11-28）→ 宿主
   *  退出请求。宿主侧走 Electron remote.app.quit()，保存拦截/提示照常。 */
  onQuitRequest?: () => void;
}

const RESTART_BACKOFF_MS = [500, 2000, 10000];

/** 内核 upsert 的返回（Rust WriteOutcome.data，字段见 index_write.rs）。 */
export interface IndexUpsertOutcome {
  /** 写入 + 从索引里移除的文件总数 */
  files: number;
  /** 真正写入的文件路径 */
  written?: string[];
  /** 文件已不存在 / 读不到而被移除的路径 */
  forgotten?: string[];
  /** 超过大小上限被跳过的路径 */
  skipped?: string[];
  ms?: number;
}

export class BlockIndexDaemonClient {
  version = 0;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private restarts = 0;
  private restarting = false;
  private readonly opts: DaemonClientOptions;
  /** 狂暴模式进度回调(turbo 重建/增量期间的 progress 事件)。 */
  onTurboProgress: ((done: number, total: number) => void) | null = null;
  private disposed = false;
  /** HTTP 传输；null = 尚未连接。 */
  private http: HttpTransport | null = null;
  /** 上次 quitApp 处置时刻（去抖：重连/重复帧不重复弹退出提示）。 */
  private quitHandledAt = 0;

  // ---- 小常驻缓存（changed 时作废，懒加载） ----
  private cacheById: Map<string, IndexedBlock> | null = null;
  private cacheAllTags: string[] | null = null;
  private cacheCards: CardEntry[] | null = null;
  private cacheSupertags: Map<string, SupertagDef> | null = null;
  private cacheFileBlocks = new Map<string, IndexedBlock[]>();

  constructor(opts: DaemonClientOptions) {
    this.opts = opts;
  }

  // ------------------------------------------------------------------
  // 生命周期
  // ------------------------------------------------------------------

  async start(): Promise<void> {
    if (!Platform.isDesktopApp) throw new Error('daemon client is desktop-only');
    const base = vaultBase(this.opts.app).replace(/[\\/]+$/, '');
    const rel = this.opts.pluginDir.replace(/^\/+|\/+$/g, '');
    const kernelExe = `${base}/${rel}/tine-kernel.exe`;
    if (!fsExists(kernelExe)) throw new Error(`tine-kernel.exe not found: ${kernelExe}`);
    const vault = vaultBase(this.opts.app);
    const ignore = this.opts.ignore?.() ?? EMPTY_INDEX_IGNORE;
    const extra: string[] = ['--index-ignore', JSON.stringify(ignore)];
    if (this.opts.kernelTray === true) extra.push('--tray', '--idle-exit-ms', '0');

    const http = new HttpTransport({
      dbPath: this.opts.dbPath,
      scriptPath: kernelExe,
      vault,
      extraArgs: extra,
      obsidianExe: this.opts.obsidianExe,
      onEvent: (ev) => this.handleEvent(ev),
      onExit: () => void this.onDaemonExit(),
      resident: this.opts.kernelResident !== false,
    });
    await http.start();
    this.http = http;
    await this.call('ping');
    void this.pushRuntimeConfig().catch(() => {});
    // 惰性索引：启动不扫全库；md-editor 自己排 Markdown 队列、打开文件时插队。
    if (this.opts.lazyIndex?.() !== true) {
      void this.turboSync().catch(() => {});
    }
  }

  private async onDaemonExit(): Promise<void> {
    if (this.disposed || this.restarting) return;
    // 用户显式停机（托盘「退出内核」/停用内核）会在 discovery 留 stopping
    // 标记——这是用户意图，客户端不得退避重启把它拉回来（否则托盘关不掉，
    // 2026-11-17 用户实测）。读不到 discovery（stdio 模式无 discovery）/读失败
    // → 按崩溃处理照常重启。标记由下次 start() 的 discovery 覆写自然清除。
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const fsLike = eval('require')('fs') as Parameters<typeof createDiscoveryIO>[0];
      if (createDiscoveryIO(fsLike).read(this.opts.dbPath)?.stopping === true) {
        this.disposed = true;
        this.rejectAllPending(new Error('tine-kernel stopped by user'));
        return;
      }
    } catch {
      /* 探测失败按崩溃处理 */
    }
    this.restarting = true;
    this.rejectAllPending(new Error('tine-kernel exited'));
    const wait = RESTART_BACKOFF_MS[Math.min(this.restarts, RESTART_BACKOFF_MS.length - 1)];
    this.restarts++;
    await new Promise((r) => setTimeout(r, wait));
    this.restarting = false;
    if (this.disposed) return;
    try {
      await this.start();
      this.restarts = 0;
    } catch {
      // start 失败会再触发 exit/或这里吞掉——退出事件才是重启驱动。
    }
  }

  dispose(): void {
    this.disposed = true;
    this.rejectAllPending(new Error('daemon client disposed'));
    if (this.http) {
      if (this.opts.kernelResident !== false) {
        // R2a 常驻：只断连不杀——内核存活等下次复用，孤儿由空闲自退兜底。
        this.http.disconnect();
      } else {
        void this.http.stop().catch(() => {});
      }
      this.http = null;
      return;
    }
  }

  /** 显式停内核（设置页「停用内核」）：无论 resident 与否都优雅停机。 */
  async stopKernel(): Promise<void> {
    this.disposed = true;
    this.rejectAllPending(new Error('kernel stopped'));
    const http = this.http;
    this.http = null;
    if (http) {
      await http.stop().catch(() => {});
    }
  }

  // ------------------------------------------------------------------
  // 协议
  // ------------------------------------------------------------------


  private rejectAllPending(e: Error): void {
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }

  /** 事件路由（stdio JSON 行与 HTTP SSE 共用同一语义,§4 KernelEvent）。 */
  private handleEvent(ev: KernelEvent): void {
    if (ev.ev === 'changed') {
      this.version = ev.version;
      if (ev.paths && ev.paths.length > 0) {
        // 变更报告 → 池增量维护（先清后写）；onChange 由增量完成后统一发
        void this.applyChangeReport(ev.paths);
      } else {
        this.invalidateCaches();
        this.opts.onChange();
      }
      return;
    }
    if (ev.ev === 'progress') {
      this.onTurboProgress?.(ev.done, ev.total);
      return;
    }
    if (ev.ev === 'quitApp') {
      // 内核托盘「退出内核并退出 Obsidian」：内核广播 → 宿主走正常退出流程。
      // 3s 去抖（重连/重复帧只处置一次）；用户取消退出后再次点托盘是新的
      // 用户动作，间隔必 > 3s，仍然生效。
      const now = Date.now();
      if (now - this.quitHandledAt < 3_000) return;
      this.quitHandledAt = now;
      this.opts.onQuitRequest?.();
      return;
    }
    // hello/fts 暂不消费（与旧行为一致）
  }

  private call<T = unknown>(op: string, extra: Record<string, unknown> = {}, _timeoutMs = 60000): Promise<T> {
    const http = this.http;
    if (!http) return Promise.reject(new Error('daemon not running'));
    return http.call<T>(op, extra);
  }

  /** 完整「退出内核并退出 Obsidian」（顶栏退出菜单 2026-11-29）：内核广播
   *  quitApp → 宿主正常退出 → 内核等断连后停机。内核不在时返回 null。 */
  async exitAll(): Promise<{ ok: boolean } | null> {
    try {
      return await this.call<{ ok: boolean }>('exitAll', {}, 12_000);
    } catch {
      return null;
    }
  }

  /** VACUUM 碎片回收(2026-11-19):主库实测 freelist 237MB;1.6GB 库约
   *  1-2 分钟,超时放宽到 10 分钟。失败(null)= 守护进程未运行/忙。 */
  async vacuum(): Promise<{ ms: number } | null> {
    try {
      return await this.call<{ ms: number }>('vacuum', {}, 600_000);
    } catch {
      return null;
    }
  }

  private query<T = unknown>(q: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.call<T>('query', { q, args });
  }

  /**
   * 运行时配置推送（连接时与热改后各一次,2026-11-19 round2）：obsidianExe、
   * vaultName、extFtsEnabled（库外内容倒排索引开关——内核关时清空 ext_fts 并
   * 让 syncExt 跳过,开时触发 syncExt 重建）。fire-and-forget 语义由调用方定。
   */
  async pushRuntimeConfig(): Promise<void> {
    const vaultName = (
      this.opts.app.vault as { getName?: () => string }
    ).getName?.() ?? '';
    await this.call('setConfig', {
      obsidianExe: this.opts.obsidianExe ?? '',
      vaultName,
      extFtsEnabled: this.opts.extFtsEnabled?.() ?? true,
      // 索引忽略（2026-11-28）：连接时补送一次——常驻内核可能是上一份设置
      // 拉起的（或由外部脚本拉起，argv 里没有 --index-ignore）。
      indexIgnore: this.opts.ignore?.() ?? EMPTY_INDEX_IGNORE,
    });
  }

  /**
   * 缓存失效。paths（og tx-report 变更报告）给出时按路径精准失效：
   * cacheFileBlocks 只删变更文件的行缓存——跨文件切换不再因别处一次编辑
   * 而整表重拉；跨文件大池（byId/tags/cards）仍全清（后台异步补，语义
   * 保守但开销毫秒级）。paths 缺省（重建/旧内核）= 全清。
   */
  private invalidateCaches(paths?: string[]): void {
    this.cacheById = null;
    this.cacheAllTags = null;
    this.cacheCards = null;
    this.cacheSupertags = null;
    this.cacheSupertagInstances.clear();
    this.cacheTasksByMarker.clear();
    if (paths && paths.length > 0) {
      for (const p of paths) this.cacheFileBlocks.delete(p);
    } else {
      this.cacheFileBlocks.clear();
    }
  }

  /**
   * 变更报告驱动的池增量维护（og 吸收②：silverbullet 双 key 索引的
   * 「先清后写」切片，2026-11-21）：对变更路径拉取新鲜块行，把全部按路径
   * 可维护的池**就地更新**——cacheById（194ms 的 withIds 池）删旧路径条目
   * 后写入新行，cacheFileBlocks 直接 set 新行（连按需补都省了）。结构上
   * 无法按路径维护的扁平池（allTags/cards/supertags/marker·tag 桶）保持
   * 全清（懒加载补，毫秒级）。任一步失败/期间又有变更 → 保守全清。
   */
  private async applyChangeReport(paths: string[]): Promise<void> {
    const v0 = this.version;
    try {
      const fresh = new Map<string, IndexedBlock[]>();
      for (const p of paths) {
        const rows = await this.query<IndexedBlock[]>('blocksByPath', { path: p });
        fresh.set(p, rows ?? []);
        if (this.version !== v0) return; // 期间又有变更：保守全清
      }
      const pathSet = new Set(paths);
      // 先清：所有按路径可判定的旧条目剔除（池未加载 = 本来就是空的，跳过）
      if (this.cacheById) {
        for (const [id, b] of this.cacheById) {
          if (pathSet.has(b.path)) this.cacheById.delete(id);
        }
      }
      // 后写：新行进池
      for (const [p, rows] of fresh) {
        if (rows.length) this.cacheFileBlocks.set(p, rows);
        else this.cacheFileBlocks.delete(p);
        if (this.cacheById) {
          for (const b of rows) if (b.blockId) this.cacheById.set(b.blockId, b);
        }
      }
      // 扁平池/桶池：结构非按路径，保持全清（懒加载补）
      this.cacheAllTags = null;
      this.cacheCards = null;
      this.cacheSupertags = null;
      this.cacheSupertagInstances.clear();
      this.cacheTasksByMarker.clear();
      this.opts.onChange();
    } catch {
      this.invalidateCaches(); // daemon 忙/挂等失败：保守全清
    }
  }

  // ------------------------------------------------------------------
  // BlockIndex 兼容 API —— 同步（小缓存）
  // ------------------------------------------------------------------

  /** 有 id:: 的块（((引用)) 补全池）。同步读缓存；冷启动第一次返回空池并后台拉。 */
  withIds(): IndexedBlock[] {
    if (!this.cacheById) void this.prewarmById();
    return this.cacheById ? [...this.cacheById.values()] : [];
  }

  get(id: string): IndexedBlock | null {
    return this.cacheById?.get(id) ?? null;
  }

  allTags(): string[] {
    if (!this.cacheAllTags) void this.prewarmTags();
    return this.cacheAllTags ?? [];
  }

  allCards(): CardEntry[] {
    if (!this.cacheCards) void this.prewarmCards();
    return this.cacheCards ?? [];
  }

  supertagRegistry(): Map<string, SupertagDef> {
    if (!this.cacheSupertags) void this.prewarmSupertags();
    return this.cacheSupertags ?? new Map();
  }

  supertagDef(name: string): SupertagDef | null {
    return this.supertagRegistry().get(name.toLowerCase()) ?? null;
  }

  /** supertag 实例缓存（按 tag；同步读 + 后台填充 + onChange 唤醒消费方）。 */
  private cacheSupertagInstances = new Map<string, IndexedBlock[]>();

  supertagInstancesCached(tag: string): IndexedBlock[] {
    const hit = this.cacheSupertagInstances.get(tag);
    if (!hit) void this.fillSupertagInstances(tag);
    return hit ?? [];
  }

  private async fillSupertagInstances(tag: string): Promise<void> {
    const v0 = this.version;
    try {
      const bs = await this.supertagInstances(tag);
      if (this.version === v0 && bs && bs.length) {
        this.cacheSupertagInstances.set(tag, bs);
        this.opts.onChange();
      }
    } catch {
      /* daemon 忙/挂，下次访问再试 */
    }
  }

  /** 带任务标记的块缓存（TODO 面板数据源；按 marker 键控，'' = 全部标记块）。 */
  private cacheTasksByMarker = new Map<string, IndexedBlock[]>();

  tasksByMarkerCached(marker: string): IndexedBlock[] {
    const hit = this.cacheTasksByMarker.get(marker);
    if (!hit) void this.fillTasksByMarker(marker);
    return hit ?? [];
  }

  private async fillTasksByMarker(marker: string): Promise<void> {
    const v0 = this.version;
    try {
      const bs = await this.query<IndexedBlock[]>('tasksByMarker', { marker });
      if (this.version === v0 && bs) {
        this.cacheTasksByMarker.set(marker, bs);
        this.opts.onChange();
      }
    } catch {
      /* daemon 忙/挂，下次访问再试 */
    }
  }

  /** 单文件全部块（编辑器视图用）——缓存 + 异步补。 */
  blocksByPathSync(path: string): IndexedBlock[] {
    const hit = this.cacheFileBlocks.get(path);
    if (!hit) void this.fillFileBlocks(path);
    return hit ?? [];
  }

  private async fillFileBlocks(path: string): Promise<void> {
    const v0 = this.version;
    try {
      const bs = await this.query<IndexedBlock[]>('blocksByPath', { path });
      // 期间 daemon 又广播过 changed → 拿到的已过期：不写缓存、不再触发
      // onChange（否则 消费方→查询→onChange→消费方 成反馈环，daemon 频繁
      // 变更时滚雪球吃内存，2026-10-25）。
      if (this.version === v0 && bs && bs.length) {
        this.cacheFileBlocks.set(path, bs);
        this.opts.onChange();
      }
    } catch {
      /* daemon 忙/挂，下次访问再试 */
    }
  }

  // ------------------------------------------------------------------
  // 异步查询（消费方 await）
  // ------------------------------------------------------------------

  async backlinksTo(path: string): Promise<BacklinkEntry[]> {
    const page = pageNameOf(path);
    return this.query<BacklinkEntry[]>('backlinksTo', { page, selfPath: path });
  }

  async refsToBlock(id: string): Promise<BacklinkEntry[]> {
    return this.query<BacklinkEntry[]>('refsToBlock', { id });
  }

  async blocksByPath(path: string): Promise<IndexedBlock[]> {
    return this.query<IndexedBlock[]>('blocksByPath', { path });
  }

  async tagsByPath(path: string): Promise<string[]> {
    return this.query<string[]>('tagsByPath', { path });
  }

  async supertagInstances(tag: string): Promise<IndexedBlock[]> {
    return this.query<IndexedBlock[]>('supertagInstances', { tag });
  }

  /** 未连提及/块搜索的文本扫描（FTS5 trigram,中文子串毫秒级）。 */
  async scan(pattern: string, excludePath: string, limit = 200, onlyPath = ''): Promise<{ bkey: string; path: string; text: string }[]> {
    return this.query<{ bkey: string; path: string; text: string }[]>('scan', { pattern, excludePath, limit, onlyPath });
  }

  /**
   * 统一搜索查询面:调用方编译好的 FTS5 MATCH 表达式(token 已安全引用,
   * 见 unified-search/src/matchBuilder),返回带 block_id 的块命中(供 #^锚点)。
   */
  async ftsSearch(match: string, excludePath = '', limit = 50, onlyPath = ''): Promise<{ bkey: string; path: string; blockId: string; text: string; marker: string | null }[]> {
    return this.query<{ bkey: string; path: string; blockId: string; text: string; marker: string | null }[]>('fts', { match, excludePath, limit, onlyPath });
  }

  /**
   * 文件名/标签域搜索（omnisearch 统一索引模式,2026-11-04）:
   * tokens = 路径子串(全命中),tags = '#tag' 去前缀,返回文件路径 + 首块摘要。
   */
  async nameSearch(tokens: string[], tags: string[] = [], limit = 30): Promise<{ path: string; text: string }[]> {
    return this.query<{ path: string; text: string }[]>('nameSearch', { tokens, tags, limit });
  }

  // ------------------------------------------------------------------
  // 用户自定义文件属性(2026-11-22):daemon 库 file_props 表(权威数据,
  // 全量重建不清)。任意文件/文件夹的 key/value,CRUD 直通 op 通道。
  // ------------------------------------------------------------------

  /** upsert 单条属性（同 path+key 覆盖）。 */
  propsSet(path: string, key: string, value: string, isDir = false): Promise<{ ok: true }> {
    return this.call('propsSet', { path, key, value, isDir });
  }

  /** 删除属性：key 省略时清空该路径全部属性。 */
  propsDelete(path: string, key: string): Promise<{ ok: true }> {
    return this.call('propsDelete', { path, key });
  }

  propsList(path: string): Promise<{ path: string; props: { key: string; value: string; updatedAt: number }[] }> {
    return this.call('propsList', { path });
  }

  propsQuery(
    query: { key?: string; value?: string; folder?: string; ext?: string; path?: string; limit?: number },
  ): Promise<{ rows: { path: string; isDir: boolean; key: string; value: string; updatedAt: number }[] }> {
    return this.call('propsQuery', { query });
  }

  // ------------------------------------------------------------------
  // dataview 页面缓存（2026-11-23 收编，解析归一）：dv_pages 表是
  // parsePage 产物的唯一权威存储（全量重建不清，见 sqliteSchema.ts）。渲染端
  // dataviewBridge 经这组直通 op 取数；op 面与 file_props 同款。data 为
  // JSON 文本（Transferable + dehydrate，见 shared/dvSerialize）。
  // ------------------------------------------------------------------

  /** 单页取数：新鲜行（version+mtime+size 全匹配）直接回，否则现解析并落库。 */
  dvPage(path: string, version: string): Promise<{ version: string; time: number; data: string } | null> {
    return this.call('dvPage', { path, version });
  }

  /** 全量拉取（冷启动快照，一次请求；渲染端按自身文件 mtime/version 过滤）。 */
  dvPages(): Promise<{ rows: { path: string; version: string; time: number; mtime: number; size: number; data: string }[] }> {
    return this.call('dvPages', {});
  }

  /** 清扫不在 keep 清单里的行（FullIndex.synchronize 语义）。 */
  dvPrune(paths: string[]): Promise<{ dropped: number }> {
    return this.call('dvPrune', { paths });
  }

  /** 清空整表（dataview 的 reinitialize 路径）。 */
  dvRecreate(): Promise<{ ok: true }> {
    return this.call('dvRecreate', {});
  }

  // ------------------------------------------------------------------
  // 变更通道（main.ts 的 vault 事件转发进来）
  // ------------------------------------------------------------------

  /** 文件修改/新建（防抖由调用方做,与旧 sqlitePending 同语义）。 */
  async upsertFiles(paths: string[]): Promise<IndexUpsertOutcome> {
    if (!paths.length) return { files: 0 };
    return this.call<IndexUpsertOutcome>('upsert', { paths });
  }

  /** 索引库计数（files / blocks / tags / links / refs / cards…）。 */
  stats(): Promise<{
    files: number;
    blocks: number;
    tags?: number;
    links?: number;
    refs?: number;
    cards?: number;
    effRefs?: number;
    extFiles?: number;
    ftsEnabled?: boolean;
    freelistMB?: number;
  }> {
    return this.call('stats');
  }

  async deleteFiles(paths: string[]): Promise<void> {
    if (!paths.length) return;
    await this.call('delete', { paths });
  }

  async rebuild(): Promise<void> {
    await this.call('rebuild');
  }

  /** 增量同步（daemon 侧只处理变更文件,已同步则秒回）。 */
  async sync(): Promise<void> {
    await this.call('sync');
  }

  /** 挂载库外文件候选清单(ext 域):daemon 落 meta 后自行 stat 门控增量索引。 */
  async setExtFiles(files: { path: string; mtime: number }[]): Promise<{ files: number; updated: number; removed: number }> {
    return this.call('setExt', { files });
  }

  /** ext 域查询:token 逐个 MATCH/LIKE 后按 bkey 交集,排除项服务端过滤。 */
  async extSearch(tokens: string[], not: string[] = [], limit = 30): Promise<{ path: string; text: string }[]> {
    return this.call<{ path: string; text: string }[]>('extSearch', { tokens, not, limit });
  }

  /** 狂暴全量重建:并发池=os.cpus()*2,PRAGMA synchronous=OFF。 */
  async turboRebuild(onProgress?: (done: number, total: number) => void): Promise<{ files: number; blocks: number; ms: number }> {
    this.onTurboProgress = onProgress ?? null;
    try {
      return await this.call<{ files: number; blocks: number; ms: number }>('turbo', { mode: 'rebuild' });
    } finally {
      this.onTurboProgress = null;
    }
  }

  /** 狂暴增量:只补变更文件,同一并发池(日常编辑后的补索引)。 */
  async turboSync(onProgress?: (done: number, total: number) => void): Promise<{ files: number; blocks: number; ms: number }> {
    this.onTurboProgress = onProgress ?? null;
    try {
      return await this.call<{ files: number; blocks: number; ms: number }>('turbo', { mode: 'sync' });
    } finally {
      this.onTurboProgress = null;
    }
  }

  /**
   * 索引忽略名单热应用：推送当前规则（opts.ignore 现取）并触发一次增量同步
   * ——sync 按新规则重新走清单，新命中的文件被 forget、新放开的补索引。
   */
  async setIndexIgnore(): Promise<void> {
    await this.call('setConfig', { indexIgnore: this.opts.ignore?.() ?? EMPTY_INDEX_IGNORE });
    await this.call('sync');
  }

  // ------------------------------------------------------------------
  // 预热（后台,失败静默——缓存保持 null,下次访问再试）
  // ------------------------------------------------------------------

  private async prewarmById(): Promise<void> {
    try {
      const blocks = await this.query<IndexedBlock[]>('withIds');
      const m = new Map<string, IndexedBlock>();
      for (const b of blocks ?? []) if (b.blockId) m.set(b.blockId, b);
      this.cacheById = m;
    } catch {
      /* daemon 忙/挂,下次访问重试 */
    }
  }

  private async prewarmTags(): Promise<void> {
    try {
      this.cacheAllTags = (await this.query<string[]>('allTags')) ?? [];
    } catch {
      /* 同上 */
    }
  }

  private async prewarmCards(): Promise<void> {
    try {
      this.cacheCards = (await this.query<CardEntry[]>('allCards')) ?? [];
    } catch {
      /* 同上 */
    }
  }

  private async prewarmSupertags(): Promise<void> {
    try {
      const rows = (await this.query<{ name: string; path: string; fields: SupertagDef['fields']; parents: string[] }[]>('supertags')) ?? [];
      const m = new Map<string, SupertagDef>();
      for (const r of rows) m.set(r.name, { name: r.name, fields: r.fields, parents: r.parents });
      this.cacheSupertags = m;
    } catch {
      /* 同上 */
    }
  }
}

// ----------------------------------------------------------------------
// 纯工具
// ----------------------------------------------------------------------

/** 库根绝对路径（vaultBase）。 */
function vaultBase(app: App): string {
  const adapter = app.vault.adapter as unknown as { basePath?: string; getBasePath?: () => string };
  return (typeof adapter.getBasePath === 'function' ? adapter.getBasePath() : adapter.basePath) ?? '';
}

/** 插件目录里是否有 Rust 内核；缺 fs 时按“没有”处理，回落 Node 内核。 */
function fsExists(path: string): boolean {
  try {
    const req =
      (globalThis as { require?: (m: string) => unknown }).require ??
      (window as unknown as { require?: (m: string) => unknown }).require;
    const fs = req?.('fs') as { existsSync?: (p: string) => boolean } | undefined;
    return fs?.existsSync?.(path) === true;
  } catch {
    return false;
  }
}

/** vault 路径 → 规范页名（basename 小写,去 .md）——与 fileFacts 的 page 同式。 */
function pageNameOf(path: string): string {
  const name = path.split('/').pop() ?? path;
  // 与 query.normalizeLinkTarget 同语义：.md / .canvas 都是页面扩展名。
  return name.replace(/\.(?:md|canvas)$/i, '').toLowerCase();
}

/**
 * 兼容层：daemon 模式下把 vault 事件翻译成 daemon 调用。
 * 返回 unregister（main.ts registerEvent 语义）。
 */
export function forwardVaultEvents(
  plugin: { app: App; registerEvent(ref: EventRef): void },
  client: BlockIndexDaemonClient,
): void {
  const pending = new Set<string>();
  let timer = 0;
  const flush = (): void => {
    window.clearTimeout(timer);
    timer = 0;
    const paths = [...pending];
    pending.clear();
    void client.upsertFiles(paths).catch(() => {});
  };
  const watch = (file: TAbstractFile): void => {
    if (!(file instanceof TFile)) return;
    const lower = file.path.toLowerCase();
    if (!lower.endsWith('.md') && !lower.endsWith('.canvas')) return;
    pending.add(file.path);
    if (!timer) timer = window.setTimeout(flush, 2000);
  };
  plugin.registerEvent(plugin.app.vault.on('modify', watch));
  plugin.registerEvent(plugin.app.vault.on('create', watch));
  plugin.registerEvent(
    plugin.app.vault.on('rename', (file, oldPath) => {
      if (!(file instanceof TFile)) return;
      void client.deleteFiles([oldPath]).catch(() => {});
      watch(file);
    }),
  );
  plugin.registerEvent(
    plugin.app.vault.on('delete', (file) => {
      if (!(file instanceof TFile)) return;
      void client.deleteFiles([file.path]).catch(() => {});
    }),
  );
}
