/**
 * 索引守护进程（档位 2 · 进程级隔离，思源同款）。
 *
 * 一个独立的 Node 进程独占 logseq-index.sqlite：全量重建/增量 upsert/全部
 * 查询都发生在这里，渲染进程只是 stdio 上的瘦客户端。收益：
 *   - 渲染进程不再驻留 ~99 万块的对象图（JS 堆 -160~190MB）
 *   - 写入/重建/慢查询永不阻塞 UI 线程（物理隔离，不是调度让步）
 *   - 渲染进程崩溃不牵连索引——DB 在磁盘上，守护进程还活着
 *
 * 协议（stdio，一行一个 JSON）：
 *   → {id, op, ...}          请求；op ∈ ping|rebuild|sync|upsert|delete|
 *                              setConfig|stats|query|close
 *   ← {id, ok, data}         应答（ok=false 时 data=error 字符串）
 *   ← {ev:'hello', proto, pid}          启动握手
 *   ← {ev:'progress', done, total}      重建/同步进度
 *   ← {ev:'changed', version}           任何变更后广播（客户端据此失效缓存）
 *
 * 复用面：fileFacts.extractFile（唯一提取器）+ SqliteIndex（写入管道）+
 * sqliteSchema（含 eff_refs/cards/supertags 物化表）——与渲染进程旧路径
 * 同源，二者对同一文件永远一致。
 *
 * CLI 一次性模式（构建/调试/基准）：
 *   node MyKernel.cjs --db <file> --vault <dir> [--index-ignore <json>] --rebuild
 *   node MyKernel.cjs ... --sync
 *   node MyKernel.cjs ... --query '{"q":"backlinksTo","args":{"page":"foo"}}'
 */

import * as fs from 'fs';
import * as path from 'path';
import { SqliteIndex, type SqliteFileSource } from '../../../md-editor/src/index/sqliteIndex';
import { buildFileStatements, deleteFileStatements, type Stmt } from '../../../md-editor/src/index/sqliteIndex';
import { extractFile } from '../../../md-editor/src/index/fileFacts';
import { hashText } from '../../../md-editor/src/index/sqliteSchema';
import { SCHEMA_SQL, FTS_STATEMENTS } from '../../../md-editor/src/index/sqliteSchema';
import * as os from 'os';
import * as crypto from 'crypto';
import type { SqliteFileMeta } from '../../../md-editor/src/index/sqliteSchema';
import type { SqliteRuntimeLike } from '../../../md-editor/src/index/sqliteRuntime';
import {
  compileIndexIgnore,
  isIndexDirPruned,
  isIndexIgnored,
  normalizeIgnoreConfig,
  EMPTY_INDEX_IGNORE,
  type IndexIgnoreConfig,
  type IndexIgnoreRules,
} from '../../../shared/indexIgnore';
import { KERNEL_PROTO, buildOpenVaultUrl, createDiscoveryIO, makeToken, parseRegistryCommand, vaultDisplayName, type KernelEvent } from './kernelApi';
import { startKernelHttpServer } from './httpServer';
import { startKernelTray, type TrayHandle } from './kernelTray';
import { dvStoreStatements, parseDvPage } from './dvImport';

// ---------------------------------------------------------------------
// argv
// ---------------------------------------------------------------------

interface Args {
  db: string;
  vault: string;
  indexIgnore: IndexIgnoreConfig;
  oneShot: 'rebuild' | 'sync' | 'query' | null;
  query: unknown;
  http: boolean;
  idleExitMs: number;
  tray: boolean;
  obsidianExe: string;
}

/** `--index-ignore` 的 JSON 值解析；坏 JSON 当空规则（索引照常可用）。 */
function parseIgnoreArg(raw: string): IndexIgnoreConfig {
  try {
    return normalizeIgnoreConfig(JSON.parse(raw));
  } catch {
    return { ...EMPTY_INDEX_IGNORE };
  }
}

function parseArgs(argv: string[]): Args {
  const out: Args = { db: '', vault: '', indexIgnore: { ...EMPTY_INDEX_IGNORE }, oneShot: null, query: null, http: false, idleExitMs: 600_000, tray: false, obsidianExe: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') out.db = argv[++i] ?? '';
    else if (a === '--vault') out.vault = argv[++i] ?? '';
    else if (a === '--index-ignore') out.indexIgnore = parseIgnoreArg(argv[++i] ?? '');
    else if (a === '--rebuild') out.oneShot = 'rebuild';
    else if (a === '--sync') out.oneShot = 'sync';
    else if (a === '--query') { out.oneShot = 'query'; out.query = JSON.parse(argv[++i] ?? '{}'); }
    else if (a === '--http') out.http = true;
    else if (a === '--idle-exit-ms') out.idleExitMs = Math.max(0, Number(argv[++i] ?? '') || 0);
    else if (a === '--tray') out.tray = true;
    else if (a === '--obsidian-exe') out.obsidianExe = argv[++i] ?? '';
  }
  return out;
}

// ---------------------------------------------------------------------
// FsSource：SqliteIndex 的文件源（vault 直读，路径用 '/' 相对分隔）
// ---------------------------------------------------------------------

// ---------------------------------------------------------------------
// better-sqlite3 运行时(FTS5 预编译):守护进程优先;不可用回落 node:sqlite。
// require 在函数体内——裸 node 从插件目录 node_modules 解析(构建期 external)。
// ---------------------------------------------------------------------

type BetterSqlite3Db = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...p: unknown[]): unknown;
    all(...p: unknown[]): Record<string, unknown>[];
    get(...p: unknown[]): Record<string, unknown> | undefined;
  };
  close(): void;
};

class BetterSqliteRuntime implements SqliteRuntimeLike {
  private stmtCache = new Map<string, { run(...p: unknown[]): unknown; all(...p: unknown[]): Record<string, unknown>[] }>();

  private constructor(private db: BetterSqlite3Db) {}

  /** 语句缓存(C4,2026-11-19):批量写路径逐条 prepare 是 turbo 的 CPU 主项
   *  之一;SQL 形态固定(几十条),Map 缓存零失效成本。 */
  private stmtOf(sql: string): { run(...p: unknown[]): unknown; all(...p: unknown[]): Record<string, unknown>[] } {
    let s = this.stmtCache.get(sql);
    if (!s) {
      s = this.db.prepare(sql) as { run(...p: unknown[]): unknown; all(...p: unknown[]): Record<string, unknown>[] };
      this.stmtCache.set(sql, s);
    }
    return s;
  }

  static open(file: string): BetterSqliteRuntime {
    // 重试加载（2026-11-06）：部署换血窗口期 spawn 的内核会撞上边车半拷贝
    // （bindings/file-uri-to-path 尚未就位）→ require 失败 → 静默降级
    // node:sqlite，整个内核生命周期无 FTS5。实测复现过。短暂重试等拷贝完成,
    // 仍失败才回落（真正的坏边车也只多花几秒）。
    let Database: unknown;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        Database = require('better-sqlite3');
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        const wait = Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000);
        if (wait === 'timed-out') continue;
        // Atomics.wait 不可用（主线程限制?daemon 是独立 node,不会发生）→ 同步睡
        const end = Date.now() + 2_000;
        while (Date.now() < end) { /* spin */ }
      }
    }
    if (lastErr || !Database) {
      throw lastErr ?? new Error('better-sqlite3 require failed');
    }
    const db = new (Database as new (f: string) => BetterSqlite3Db)(file);
    db.exec('PRAGMA journal_mode=WAL');
    db.exec('PRAGMA synchronous=NORMAL');
    // mmap(C7,2026-11-19):1GB 级库文件的 FTS 查询走文件映射,省 read 拷贝;
    // 文件页可被系统回收,不计入常驻堆。
    db.exec('PRAGMA mmap_size=268435456');
    return new BetterSqliteRuntime(db);
  }

  async run(sql: string, params?: unknown[]): Promise<void> {
    if (params && params.length > 0) this.stmtOf(sql).run(...params);
    else this.db.exec(sql);
  }

  async all(sql: string, params?: unknown[], limit = 1000) {
    const stmt = this.stmtOf(sql);
    const rowsIn = params && params.length > 0 ? stmt.all(...params) : stmt.all();
    const rows = rowsIn.slice(0, limit).map((row) => Object.values(row));
    return { columns: rowsIn.length > 0 ? Object.keys(rowsIn[0]) : [], rows };
  }

  async batch(queries: string[], params?: unknown[][]): Promise<number> {
    try {
      this.db.exec('BEGIN IMMEDIATE');
      for (let i = 0; i < queries.length; i++) {
        const pr = params?.[i];
        if (pr && pr.length > 0) this.stmtOf(queries[i]).run(...pr);
        else this.db.exec(queries[i]);
      }
      this.db.exec('COMMIT');
      return 0;
    } catch (e) {
      process.stderr.write(`[bs3-batch] ${String(e).slice(0, 200)} | first sql: ${(queries[0] ?? '').slice(0, 80)}
`);
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* 已回滚 */
      }
      return -1;
    }
  }

  exportImage(): Uint8Array {
    return new Uint8Array(0);
  }

  async integrityCheck(): Promise<boolean> {
    try {
      return this.db.prepare('PRAGMA quick_check').get()?.quick_check === 'ok';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

/** 打开库:better-sqlite3(FTS5)优先,node:sqlite 兜底(无 FTS5,LIKE 回落)。 */
async function openRuntime(file: string): Promise<SqliteRuntimeLike> {
  try {
    return BetterSqliteRuntime.open(file);
  } catch (e) {
    process.stderr.write(
      `[MyKernel] better-sqlite3 unavailable (${String(e).slice(0, 900)}), fallback node:sqlite (no FTS5)\n`,
    );
    const { NodeSqliteRuntime } = (await import(
      '../../../md-editor/src/index/nodeSqlite'
    )) as typeof import('../../../md-editor/src/index/nodeSqlite');
    return NodeSqliteRuntime.open(file);
  }
}

const HIDDEN_DIRS = new Set(['.obsidian', '.trash', '.git', '.logseq-editor', '.versions(SH)']);

/** 块索引的“页面文件”：Markdown 与 Canvas（其余附件不进）。 */
function isIndexableFileName(name: string): boolean {
  const n = name.toLowerCase();
  return n.endsWith('.md') || n.endsWith('.canvas');
}

class FsSource implements SqliteFileSource {
  /** 索引忽略（黑白名单正则，2026-11-28）：扫描/单文件 stat 共用同一份规则。 */
  private rules: IndexIgnoreRules;

  constructor(private vault: string, ignore: IndexIgnoreConfig) {
    this.rules = compileIndexIgnore(ignore);
  }

  /** 运行时热更新（客户端 setConfig 推送）；改动后由调用方触发一次 sync 收敛。 */
  setIndexIgnore(config: IndexIgnoreConfig): void {
    this.rules = compileIndexIgnore(config);
  }

  listMarkdownFiles(): SqliteFileMeta[] {
    const out: SqliteFileMeta[] = [];
    const walk = (abs: string, rel: string): void => {
      let names: fs.Dirent[];
      try {
        names = fs.readdirSync(abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const n of names) {
        if (n.name.startsWith('.')) continue;
        const childRel = rel ? `${rel}/${n.name}` : n.name;
        if (n.isDirectory()) {
          if (HIDDEN_DIRS.has(n.name)) continue;
          // 目录整棵命中黑名单（且没配白名单）就不进——node_modules 这类巨树
          // 不该边走边丢文件，连 opendir 都省。
          if (isIndexDirPruned(childRel, this.rules)) continue;
          walk(path.join(abs, n.name), childRel);
        } else if (n.isFile() && isIndexableFileName(n.name)) {
          if (isIndexIgnored(childRel, this.rules)) continue;
          let st: fs.Stats;
          try {
            st = fs.statSync(path.join(abs, n.name));
          } catch {
            continue;
          }
          out.push({ path: childRel, mtime: Math.floor(st.mtimeMs), size: st.size });
        }
      }
    };
    walk(this.vault, '');
    return out;
  }

  async read(rel: string): Promise<string> {
    return fs.promises.readFile(path.join(this.vault, rel), 'utf8');
  }

  /**
   * 单文件签名（2026-11-04）:O(1) stat 替代全库遍历——syncFile 的
   * upsert 洪峰（几千个排队）每个都 listMarkdownFiles() 全库 walk 时,
   * 网盘 vault 上就是小时级空转。返回 null = 文件不在/非 md/被排除
   * （调用方据此 forgetFile）。未在清单里出现过的路径约定返回 null 而
   * 非 undefined（undefined 语义 = "本源不支持 statFile,回落清单"）。
   *
   * 索引忽略也在这里判定：设置热改后，被新规则命中的文件经 upsert/sync
   * 走到这里返回 null，索引行随之 forget，不需要等一次全库重建。
   */
  statFile(rel: string): SqliteFileMeta | null {
    if (!isIndexableFileName(rel)) return null;
    if (isIndexIgnored(rel, this.rules)) return null;
    const segs = rel.split('/');
    if (segs.some((s) => s.startsWith('.') || HIDDEN_DIRS.has(s))) return null;
    let st: fs.Stats;
    try {
      st = fs.statSync(path.join(this.vault, rel));
    } catch {
      return null;
    }
    if (!st.isFile()) return null;
    return { path: rel, mtime: Math.floor(st.mtimeMs), size: st.size };
  }
}

// ---------------------------------------------------------------------
// 查询层：BlockIndex 的 API 形状，纯 SQL（物化表见 sqliteSchema）
// ---------------------------------------------------------------------

/** 与 IndexedBlock 同形（客户端零适配）。 */
export interface DaemonBlock {
  bkey: string;
  path: string;
  blockId: string;
  text: string;
  marker: string | null;
  tags: string[];
  links: string[];
  props: Record<string, string>;
  blockProps: Record<string, string>;
  parentId: string;
}

export interface DaemonBacklink {
  sourcePath: string;
  blockId: string;
  text: string;
  marker: string | null;
  refs: string[];
}

export interface DaemonCard {
  path: string;
  blockId: string;
  question: string;
  answer: string;
  marker: string | null;
  props: Record<string, string>;
}

class Queries {
  private rt: SqliteRuntimeLike;

  constructor(rt: SqliteRuntimeLike) {
    this.rt = rt;
  }

  private async rows(sql: string, params: unknown[]): Promise<Record<string, unknown>[]> {
    const res = await this.rt.all(sql, params, 100000);
    return res.rows.map((r) => {
      const o: Record<string, unknown> = {};
      res.columns.forEach((c, i) => (o[c] = r[i]));
      return o;
    });
  }

  private static hydrate(
    r: Record<string, unknown>,
    tags: string | null,
    links: string | null,
    propsJson: string | null,
  ): DaemonBlock {
    let props: Record<string, string> = {};
    try {
      if (propsJson) props = JSON.parse(propsJson) as Record<string, string>;
    } catch {
      /* 容错 */
    }
    return {
      bkey: String(r.bkey ?? ''),
      path: String(r.path ?? ''),
      blockId: String(r.block_id ?? ''),
      text: String(r.text ?? ''),
      marker: r.marker == null ? null : String(r.marker),
      tags: tags ? tags.split('\u0001').filter(Boolean) : [],
      links: links ? links.split('\u0001').filter(Boolean) : [],
      props: {},
      blockProps: props,
      parentId: String(r.parent_id ?? ''),
    };
  }

  /** 块行 + tags/links/props 一次 JOIN 水化（GROUP_CONCAT 以 \u0001 分隔避免撞逗号）。 */
  private static readonly BLOCK_SQL = `
    SELECT b.bkey, b.block_id, b.path, b.ord, b.depth, b.parent_id, b.text, b.marker,
      (SELECT group_concat(t.tag, char(1)) FROM tags t WHERE t.bkey = b.bkey) AS tags,
      (SELECT group_concat(l.target, char(1)) FROM links l WHERE l.bkey = b.bkey) AS links,
      (SELECT json_group_object(p.key, p.value) FROM props p WHERE p.bkey = b.bkey) AS props_json
    FROM blocks b`;

  async getById(blockId: string): Promise<DaemonBlock | null> {
    const rs = await this.rows(`${Queries.BLOCK_SQL} WHERE b.block_id = ? LIMIT 1`, [blockId]);
    return rs[0] ? Queries.hydrate(rs[0], rs[0].tags as string, rs[0].links as string, rs[0].props_json as string) : null;
  }

  async withIds(): Promise<DaemonBlock[]> {
    const rs = await this.rows(`${Queries.BLOCK_SQL} WHERE b.block_id != ''`, []);
    return rs.map((r) => Queries.hydrate(r, r.tags as string, r.links as string, r.props_json as string));
  }

  async blocksByPath(p: string): Promise<DaemonBlock[]> {
    const rs = await this.rows(`${Queries.BLOCK_SQL} WHERE b.path = ? ORDER BY b.ord`, [p]);
    return rs.map((r) => Queries.hydrate(r, r.tags as string, r.links as string, r.props_json as string));
  }

  async allTags(): Promise<string[]> {
    const rs = await this.rows('SELECT DISTINCT tag FROM tags ORDER BY tag', []);
    return rs.map((r) => String(r.tag));
  }

  async tagsByPath(p: string): Promise<string[]> {
    const rs = await this.rows(
      'SELECT DISTINCT t.tag FROM tags t JOIN blocks b ON b.bkey = t.bkey WHERE b.path = ? ORDER BY t.tag',
      [p],
    );
    return rs.map((r) => String(r.tag));
  }

  /** 页面级反链（links 命中目标页名，排除自身文件）。 */
  async backlinksTo(page: string, selfPath: string): Promise<DaemonBacklink[]> {
    const rs = await this.rows(
      `SELECT b.path, b.block_id, b.text, b.marker,
         (SELECT group_concat(e.target, char(1)) FROM eff_refs e WHERE e.bkey = b.bkey) AS refs
       FROM links l JOIN blocks b ON b.bkey = l.bkey
       WHERE l.target = ? AND lower(b.path) != lower(?)`,
      [page, selfPath],
    );
    return rs.map((r) => ({
      sourcePath: String(r.path),
      blockId: String(r.block_id ?? ''),
      text: String(r.text ?? ''),
      marker: r.marker == null ? null : String(r.marker),
      refs: r.refs ? String(r.refs).split('\u0001').filter(Boolean) : [],
    }));
  }

  /** 块引用反链（((id)) 命中，排除自身块）。 */
  async refsToBlock(id: string): Promise<DaemonBacklink[]> {
    const rs = await this.rows(
      `SELECT b.path, b.block_id, b.text, b.marker,
         (SELECT group_concat(e.target, char(1)) FROM eff_refs e WHERE e.bkey = b.bkey) AS refs
       FROM refs r JOIN blocks b ON b.bkey = r.bkey
       WHERE r.target_id = ? AND b.block_id != ?`,
      [id, id],
    );
    return rs.map((r) => ({
      sourcePath: String(r.path),
      blockId: String(r.block_id ?? ''),
      text: String(r.text ?? ''),
      marker: r.marker == null ? null : String(r.marker),
      refs: r.refs ? String(r.refs).split('\u0001').filter(Boolean) : [],
    }));
  }

  async allCards(): Promise<DaemonCard[]> {
    const rs = await this.rows('SELECT path, block_id, question, answer, marker, props_json FROM cards', []);
    return rs.map((r) => {
      let props: Record<string, string> = {};
      try {
        if (r.props_json) props = JSON.parse(String(r.props_json)) as Record<string, string>;
      } catch {
        /* 容错 */
      }
      return {
        path: String(r.path),
        blockId: String(r.block_id ?? ''),
        question: String(r.question ?? ''),
        answer: String(r.answer ?? ''),
        marker: r.marker == null ? null : String(r.marker),
        props,
      };
    });
  }

  async supertags(): Promise<{ name: string; path: string; fields: unknown[]; parents: string[] }[]> {
    const rs = await this.rows('SELECT name, path, props_json FROM supertags', []);
    return rs.map((r) => {
      let parsed: { fields?: unknown[]; parents?: string[] } = {};
      try {
        parsed = JSON.parse(String(r.props_json ?? '{}')) as { fields?: unknown[]; parents?: string[] };
      } catch {
        /* 容错 */
      }
      return { name: String(r.name), path: String(r.path), fields: parsed.fields ?? [], parents: parsed.parents ?? [] };
    });
  }

  async supertagInstances(tag: string): Promise<DaemonBlock[]> {
    const rs = await this.rows(
      `${Queries.BLOCK_SQL} WHERE b.bkey IN (SELECT t.bkey FROM tags t WHERE t.tag = ?)`,
      [tag.toLowerCase()],
    );
    return rs.map((r) => Queries.hydrate(r, r.tags as string, r.links as string, r.props_json as string));
  }

  /** 带任务标记的块（TODO 面板数据源）。marker 空 = 全部标记块。 */
  async tasksByMarker(marker: string): Promise<DaemonBlock[]> {
    const where = marker ? 'WHERE b.marker = ?' : "WHERE b.marker IS NOT NULL AND b.marker != ''";
    const args = marker ? [marker] : [];
    const rs = await this.rows(`${Queries.BLOCK_SQL} ${where} ORDER BY b.path, b.ord`, args);
    return rs.map((r) => Queries.hydrate(r, r.tags as string, r.links as string, r.props_json as string));
  }

  /**
   * 未连提及/块搜索扫描。FTS5 可用且 >=3 字符 → trigram MATCH(中文子串,
   * 毫秒级);否则 LIKE 全库扫(~237ms,可接受——老内存版 scanFor 也是全库扫)。
   */
  /**
   * 统一搜索(unified-search modal)的查询面:调用方把用户查询编译成 FTS5
   * MATCH 表达式(所有 token 已双引号包裹、内部引号转义——用户输入永不直通,
   * 见 unified-search/src/matchBuilder)。JOIN blocks 取 block_id 供 #^锚点
   * 打开;trigram tokenizer,子串命中,中文毫秒级。
   */
  async fts(match: string, excludePath: string, limit: number, onlyPath = ''): Promise<{ bkey: string; path: string; blockId: string; text: string }[]> {
    const lim = Math.max(1, Math.min(limit || 50, 500));
    // onlyPath 非空 → 限定单文件（omnisearch 的文件内搜索）；excludePath 仍生效
    const scope = onlyPath ? ' AND path = ?' : '';
    const params: unknown[] = onlyPath ? [match, excludePath, onlyPath, lim] : [match, excludePath, lim];
    const rs = await this.rows(
      `SELECT s.bkey, s.path, s.text, b.block_id, b.marker FROM
         (SELECT bkey, path, text, rank FROM blocks_fts WHERE blocks_fts MATCH ? AND path != ?${scope} ORDER BY rank LIMIT ?) s
       JOIN blocks b ON b.bkey = s.bkey ORDER BY s.rank`,
      params,
    );
    return rs.map((r) => ({
      bkey: String(r.bkey ?? ''),
      path: String(r.path ?? ''),
      blockId: String(r.block_id ?? ''),
      text: String(r.text ?? ''),
      marker: r.marker == null ? null : String(r.marker),
    }));
  }

  async scan(pattern: string, excludePath: string, limit: number, fts: boolean, onlyPath = ''): Promise<{ bkey: string; path: string; text: string }[]> {
    const lim = Math.max(1, Math.min(limit || 200, 2000));
    const scope = onlyPath ? ' AND path = ?' : '';
    let rs: Record<string, unknown>[];
    if (fts && pattern.length >= 3) {
      const q = '"' + pattern.replace(/"/g, '""') + '"';
      rs = await this.rows(
        `SELECT bkey, path, text FROM blocks_fts WHERE blocks_fts MATCH ? AND path != ?${scope} LIMIT ?`,
        onlyPath ? [q, excludePath, onlyPath, lim] : [q, excludePath, lim],
      );
    } else {
      const esc = pattern.replace(/([%_\\])/g, '\\$1');
      rs = await this.rows(
        `SELECT bkey, path, text FROM blocks WHERE text LIKE ? ESCAPE '\\' AND path != ?${scope} LIMIT ?`,
        onlyPath ? [`%${esc}%`, excludePath, onlyPath, lim] : [`%${esc}%`, excludePath, lim],
      );
    }
    return rs.map((r) => ({ bkey: String(r.bkey), path: String(r.path), text: String(r.text) }));
  }

  /**
   * 文件名/标签域搜索（omnisearch 统一索引模式新增,2026-11-04）。
   *
   * tokens 全部为路径子串（大小写不敏感 LIKE,files 表仅 ~万行,毫秒级）；
   * tags（'#tag' 去前缀）经 tags JOIN blocks 反查包含该标签的文件。
   * 文件名命中是强信号,排序在内容命中之前。text 附该文件首块前 400 字符
   * 供结果摘要,免一次客户端回读。
   */
  async nameSearch(tokens: string[], tags: string[], limit: number): Promise<{ path: string; text: string }[]> {
    const lim = Math.max(1, Math.min(limit || 30, 100));
    const likeEsc = (s: string): string => s.replace(/([%_\\])/g, '\\$1');
    const out: { path: string; text: string }[] = [];
    const seen = new Set<string>();

    if (tokens.length) {
      const conds = tokens.map(() => "lower(path) LIKE ? ESCAPE '\\'");
      const params = tokens.map((t) => `%${likeEsc(t.toLowerCase())}%`);
      const rs = await this.rows(
        `SELECT path FROM files WHERE ${conds.join(' AND ')} ORDER BY path LIMIT ?`,
        [...params, lim],
      );
      for (const r of rs) {
        const p = String(r.path);
        if (!seen.has(p)) {
          seen.add(p);
          out.push({ path: p, text: '' });
        }
      }
    }
    if (tags.length) {
      const ph = tags.map(() => '?').join(', ');
      const rs = await this.rows(
        `SELECT DISTINCT b.path FROM tags t JOIN blocks b ON b.bkey = t.bkey
         WHERE lower(t.tag) IN (${ph}) LIMIT ?`,
        [...tags.map((t) => t.toLowerCase()), lim],
      );
      for (const r of rs) {
        const p = String(r.path);
        if (!seen.has(p)) {
          seen.add(p);
          out.push({ path: p, text: '' });
        }
      }
    }
    // 摘要:首块前 400 字符（一次 IN 查询批量取,比逐文件问快）
    if (out.length) {
      const ph = out.map(() => '?').join(', ');
      const rs = await this.rows(
        `SELECT path, text FROM blocks WHERE path IN (${ph}) ORDER BY path, ord LIMIT 4000`,
        out.map((o) => o.path),
      );
      const first = new Map<string, string>();
      for (const r of rs) {
        const p = String(r.path);
        if (!first.has(p)) first.set(p, String(r.text ?? '').slice(0, 400));
      }
      for (const o of out) o.text = first.get(o.path) ?? '';
    }
    return out;
  }
}

// ---------------------------------------------------------------------
// 主循环
// ---------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.db || !args.vault) {
    process.stderr.write('usage: MyKernel.cjs --db <file> --vault <dir> [--index-ignore <json>] [--rebuild|--sync|--query <json>] [--http]\n');
    process.exit(2);
  }

  const source = new FsSource(args.vault, args.indexIgnore);
  const write = (obj: unknown): void => {
    process.stdout.write(JSON.stringify(obj) + '\n');
  };
  // 事件出口：stdio 模式 = write（JSON 行）；HTTP 模式（--http）在守护模式
  // 段被改道为 SSE 广播（R1a，docs/kernel-separation-design.md §5）。
  let emit: (ev: KernelEvent) => void = write;

  const idx = new SqliteIndex({
    source,
    runtimeFactory: () => openRuntime(args.db),
    onProgress: (done, total) => {
      if (!args.oneShot) emit({ ev: 'progress', done, total });
    },
  });

  let version = 0;
  let queries: Queries | null = null;
  let fts = false;
  /** 宿主退出出口（HTTP 模式在 server 就绪后接线；stdio/一次性模式恒 null）。 */
  let hostQuit: (() => number) | null = null;
  const ftsEnabled = (): boolean => fts;

  // SqliteIndex.open() 惰性（首个操作触发）——为查询层先显式 open 一次。
  const ensureOpen = async (): Promise<void> => {
    await idx.open();
    if (idx.lastError) throw new Error(String(idx.lastError));
    const rt = (idx as unknown as { rt?: SqliteRuntimeLike | null }).rt;
    if (!rt) throw new Error('runtime unavailable');
    if (!queries) queries = new Queries(rt);
    const wasFts = fts;
    fts = (idx as unknown as { ftsEnabled?: boolean }).ftsEnabled === true;
    if (!args.oneShot && fts !== wasFts) emit({ ev: 'fts', enabled: fts });
  };

  // mutate 进行中标志：空闲自退的豁免条件（turbo/upsert 期间不许退,§6.3）。
  let mutateRunning = false;
  /** 变更报告（og tx-report 思路）：op 侧把本轮变更的文件路径带进 changed
   *  广播；缺省 = 全量失效语义（rebuild 等）。fn 返回 stats 时自动抽取
   *  changedPaths（sync 路径）。 */
  const mutate = async (
    fn: () => Promise<unknown>,
    report?: { paths?: string[] },
  ): Promise<unknown> => {
    mutateRunning = true;
    try {
      const r = await fn();
      version++;
      if (!args.oneShot) {
        const statsPaths =
          (r as { changedPaths?: string[] } | null | undefined)?.changedPaths;
        emit({ ev: 'changed', version, paths: report?.paths ?? statsPaths });
      }
      return r;
    } finally {
      mutateRunning = false;
    }
  };

  /**
   * 狂暴重建:读+解析并发(纯函数,无共享状态),写入侧单线程批量事务。
   * 与 idx.rebuild() 的差别:不排队(enqueue 直接短路)、并发池吃满 CPU、
   * PRAGMA synchronous=OFF(崩溃也只是索引重建,可丢)。结果 stats 同形。
   */
  const turboRebuild = async (
    idxT: SqliteIndex,
    src: FsSource,
    onProgress: (done: number, total: number) => void,
  ): Promise<{ files: number; blocks: number }> => {
    await idxT.open();
    if (idxT.lastError) throw new Error(String(idxT.lastError));
    const rt = (idxT as unknown as { rt?: SqliteRuntimeLike }).rt;
    if (!rt) throw new Error('runtime unavailable');
    const fts = (idxT as unknown as { ftsEnabled?: boolean }).ftsEnabled === true;
    // 狂暴 pragma:重建期间允许丢(索引可重建),换最大写入吞吐。
    await rt.run('PRAGMA synchronous=OFF').catch(() => {});
    await rt.run('PRAGMA cache_size=-262144').catch(() => {}); // 256MB 页缓存
    await (idxT as unknown as { dropAll?: (rt: SqliteRuntimeLike) => Promise<void> }).dropAll?.(rt);
    for (const sql of SCHEMA_SQL) await rt.run(sql);
    await rt.run('PRAGMA user_version = 0').catch(() => {});
    await rt.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', ['schema_version', '3']).catch(() => {});
    if (fts) {
      for (const sql of FTS_STATEMENTS) await rt.run(sql).catch(() => {});
    }

    const files = src.listMarkdownFiles();
    let done = 0;
    let blocks = 0;
    let okFiles = 0;
    // 并发读+解析(纯 CPU,extractFile 无状态)。解析结果**流式进库**:
    // 旧实现把全库语句攒在 parsed[] 里最后统一写——主库(1.43GB)实测
    // daemon 内存涨到 GB 级。现在走写链串行 batch,读快于写时用
    // outstanding 上限做背压,内存有界。
    const concurrency = Math.max(4, Math.min(32, (os.cpus()?.length ?? 8) * 2));
    let writeChain: Promise<void> = Promise.resolve();
    let outstanding = 0;
    let writeFailed: string | null = null;
    const enqueueWrite = (stmts: Stmt[]): void => {
      outstanding++;
      writeChain = writeChain
        .then(async () => {
          await rt.batch(stmts.map((st) => st.sql), stmts.map((st) => st.params));
          okFiles++;
        })
        .catch((e) => {
          writeFailed = writeFailed ?? String(e).slice(0, 200);
        })
        .finally(() => {
          outstanding--;
        });
    };
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < files.length) {
        const i = cursor++;
        const f = files[i];
        try {
          if (f.size <= 2_000_000) {
            const content = await src.read(f.path);
            const facts = extractFile(f.path, content);
            const stmts = buildFileStatements(facts, f, hashText(content), fts);
            // dataview 收编（2026-11-23）：同批解析页面数据进 dv_pages（解析归一，
            // 见 dvImport.ts 与 modules/dataview/NOTICE.md）。失败不挡主索引。
            try {
              // dataview 只解析 Markdown；Canvas 的 JSON 别喂给它。
              if (f.path.toLowerCase().endsWith('.md')) {
                stmts.push(...dvStoreStatements(parseDvPage(f.path, content, { ctime: f.mtime, mtime: f.mtime, size: f.size })));
              }
            } catch { /* dv 解析失败不挡主索引 */ }
            enqueueWrite(stmts);
          }
        } catch {
          /* 单文件失败不挡全库(与渲染内路径同语义) */
        }
        done++;
        if (done % 25 === 0 || done === files.length) onProgress(done, files.length);
        if (outstanding > 128) await writeChain; // 背压:写入落后就等一等
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    await writeChain;
    if (writeFailed) throw new Error(`turbo write failed: ${writeFailed}`);
    const counts = await rt.all('SELECT (SELECT COUNT(*) FROM blocks) b, (SELECT COUNT(*) FROM files) f', [], 4);
    blocks = Number(counts.rows[0]?.[0] ?? 0);
    const totalFiles = Number(counts.rows[0]?.[1] ?? okFiles);
    // 恢复安全 pragma + 记录完成时间。
    await rt.run('PRAGMA synchronous=NORMAL').catch(() => {});
    await rt.run('PRAGMA cache_size=-2000').catch(() => {});
    await rt.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', ['built_at', String(Date.now())]).catch(() => {});
    return { files: totalFiles, blocks };
  };

  /**
   * 狂暴增量(sync):files 表对 mtime/size,只重读变更文件——变更集同样走
   * 并发读+解析池。日常编辑后的补索引用这条(几百 ms 级),全量重建才用
   * turboRebuild。
   */
  const turboSync = async (
    idxS: SqliteIndex,
    src: FsSource,
    onProgress: (done: number, total: number) => void,
  ): Promise<{ files: number; blocks: number }> => {
    await idxS.open();
    if (idxS.lastError) throw new Error(String(idxS.lastError));
    const rt = (idxS as unknown as { rt?: SqliteRuntimeLike }).rt;
    if (!rt) throw new Error('runtime unavailable');
    const fts = (idxS as unknown as { ftsEnabled?: boolean }).ftsEnabled === true;
    await rt.run('PRAGMA synchronous=OFF').catch(() => {});
    const vault = src.listMarkdownFiles();
    const idxRes = await rt.all('SELECT path, mtime, size FROM files', undefined, 500_000);
    const known = new Map<string, [number, number]>();
    for (const r of idxRes.rows) known.set(String(r[0]), [Number(r[1]), Number(r[2])]);
    const pending = vault.filter((f) => {
      const k = known.get(f.path);
      return !k || k[0] !== f.mtime || k[1] !== f.size;
    });
    // 删除:库里有而盘上没有的。
    const onDisk = new Set(vault.map((f) => f.path));
    for (const [p] of known) {
      if (!onDisk.has(p)) {
        const stmts = deleteFileStatements(p);
        stmts.push({ sql: 'DELETE FROM dv_pages WHERE path = ?', params: [p] });
        await rt.batch(stmts.map((st) => st.sql), stmts.map((st) => st.params));
      }
    }
    let done = 0;
    const concurrency = Math.max(4, Math.min(32, (os.cpus()?.length ?? 8) * 2));
    // 同 turboRebuild:流式进库 + 背压,不全库攒语句。
    let writeChain: Promise<void> = Promise.resolve();
    let outstanding = 0;
    let writeFailed: string | null = null;
    const enqueueWrite = (stmts: Stmt[]): void => {
      outstanding++;
      writeChain = writeChain
        .then(async () => {
          await rt.batch(stmts.map((st) => st.sql), stmts.map((st) => st.params));
        })
        .catch((e) => {
          writeFailed = writeFailed ?? String(e).slice(0, 200);
        })
        .finally(() => {
          outstanding--;
        });
    };
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < pending.length) {
        const i = cursor++;
        const f = pending[i];
        try {
          if (f.size <= 2_000_000) {
            const content = await src.read(f.path);
            const facts = extractFile(f.path, content);
            const stmts = buildFileStatements(facts, f, hashText(content), fts);
            // dataview 收编（2026-11-23）：同批重解析 dv_pages，同 turbo。
            try {
              // dataview 只解析 Markdown；Canvas 的 JSON 别喂给它。
              if (f.path.toLowerCase().endsWith('.md')) {
                stmts.push(...dvStoreStatements(parseDvPage(f.path, content, { ctime: f.mtime, mtime: f.mtime, size: f.size })));
              }
            } catch { /* dv 解析失败不挡主索引 */ }
            enqueueWrite(stmts);
          }
        } catch {
          /* 单文件失败不挡全库 */
        }
        done++;
        if (done % 10 === 0 || done === pending.length) onProgress(done, pending.length);
        if (outstanding > 128) await writeChain;
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    await writeChain;
    if (writeFailed) throw new Error(`turbo write failed: ${writeFailed}`);
    await rt.run('PRAGMA synchronous=NORMAL').catch(() => {});
    const counts = await rt.all('SELECT (SELECT COUNT(*) FROM blocks) b, (SELECT COUNT(*) FROM files) f', [], 4);
    return { files: Number(counts.rows[0]?.[1] ?? 0), blocks: Number(counts.rows[0]?.[0] ?? 0) };
  };

  // ------------------------------------------------------------------
  // ext 域(挂载库外文件,2026-10-25):候选清单由客户端推送(unified-search
  // 的 extpolicy 过滤后),daemon 自己 stat 门控增量读;索引在 ext_files +
  // ext_fts,与 vault 域完全独立(dropAll/rebuild 不碰)。
  // ------------------------------------------------------------------

  const EXT_LIST_KEY = 'ext_list';
  const EXT_MAX_BYTES = 2_000_000;
  const normPath = (p: string): string => p.replace(/\\/g, '/');

  const rtOf = async (): Promise<SqliteRuntimeLike> => {
    await ensureOpen();
    const rt = (idx as unknown as { rt?: SqliteRuntimeLike | null }).rt;
    if (!rt) throw new Error('runtime unavailable');
    return rt;
  };

  const metaGetRaw = async (rt: SqliteRuntimeLike, key: string): Promise<string | null> => {
    const res = await rt.all('SELECT value FROM meta WHERE key = ?', [key], 1);
    return (res.rows[0]?.[0] as string) ?? null;
  };

  const deleteExtRows = async (rt: SqliteRuntimeLike, p: string): Promise<void> => {
    await rt.run('DELETE FROM ext_files WHERE path = ?', [p]);
    await rt.run('DELETE FROM ext_fts WHERE path = ?', [p]);
  };

  const syncExt = async (): Promise<{ files: number; updated: number; removed: number }> => {
    const rt = await rtOf();
    // extFtsEnabled 关：倒排索引不重建——收敛清理(setConfig 关时已清,这里兜
    // 内核晚开库/清空失败的情形;空表上重复 DELETE 幂等零成本)。
    if (!extFtsEnabled) await rt.run('DELETE FROM ext_fts').catch(() => {});
    let cands: { path: string; mtime: number }[] = [];
    try {
      cands = JSON.parse((await metaGetRaw(rt, EXT_LIST_KEY)) ?? '[]') as { path: string; mtime: number }[];
    } catch {
      cands = [];
    }
    const keep = new Map(cands.map((c) => [normPath(c.path), c]));
    const known = new Map<string, [number, number]>();
    const kres = await rt.all('SELECT path, mtime, size FROM ext_files', [], 500_000);
    for (const r of kres.rows) known.set(String(r[0]), [Number(r[1]), Number(r[2])]);
    let updated = 0;
    let removed = 0;
    // 已索引但不在候选清单(策略滤掉/挂载移除/盘上消失)→ 删
    for (const p of [...known.keys()]) {
      if (!keep.has(p)) {
        await deleteExtRows(rt, p);
        known.delete(p);
        removed++;
      }
    }
    for (const [p, c] of keep) {
      let st: fs.Stats | null = null;
      try {
        st = fs.statSync(c.path);
      } catch {
        st = null;
      }
      if (!st?.isFile() || st.size > EXT_MAX_BYTES) {
        if (known.has(p)) {
          await deleteExtRows(rt, p);
          known.delete(p);
          removed++;
        }
        continue;
      }
      const mtime = Math.floor(st.mtimeMs);
      const k = known.get(p);
      // stat 门:未变免读。extFts 重建待办时跳过门(否则关→开的重建会被
      // "未变"短路,FTS 行永远补不回来——实测 updated=0 的根因)。
      if (!extFtsRebuildPending && k && k[0] === mtime && k[1] === st.size) continue;
      let content: string;
      try {
        content = await fs.promises.readFile(c.path, 'utf8');
      } catch {
        continue;
      }
      await deleteExtRows(rt, p);
      // extFtsEnabled 关（2026-11-19 round2）：只存 path/mtime/size（文件清单
      // 供回落扫描与名称搜索），内容不进倒排索引——省 ~300MB（结构放大 9×）。
      const stmts: string[] = ['INSERT OR REPLACE INTO ext_files (path, mtime, size) VALUES (?, ?, ?)'];
      const stmtParams: unknown[][] = [[p, mtime, st.size]];
      if (extFtsEnabled) {
        stmts.push('INSERT INTO ext_fts (bkey, path, text) VALUES (?, ?, ?)');
        stmtParams.push(['ext:' + p, p, content]);
      }
      await rt.batch(stmts, stmtParams);
      known.set(p, [mtime, st.size]);
      updated++;
    }
    extFtsRebuildPending = false; // 重建完成,恢复 stat 门
    return { files: known.size, updated, removed };
  };

  const likeEscape = (s: string): string => s.replace(/([%_\\])/g, '\\$1');

  /**
   * ext 域查询:token 逐个命中(trigram ≥3 字符走 MATCH,否则 LIKE)后按
   * bkey 交集,排除项客户端语义(text 不含)。整文件一行,text 是全文——
   * LIMIT 放大倍数给交集留余量。
   */
  /**
   * ext 域回落扫描（extFtsEnabled 关,2026-11-19 round2）：不建倒排索引,
   * 按需逐文件读盘匹配。候选 = EXT_LIST_KEY（与索引同一份清单 + 同一 size
   * 门）,全部 token 大小写不敏 includes 交集,not 排除,凑满 limit 即止——
   * ~30MB 文本单次 ≈ 百 ms 级,只在用户真搜库外内容时付费。
   */
  const extSearchFallback = async (
    tokens: string[],
    not: string[],
    limit: number,
  ): Promise<{ path: string; text: string }[]> => {
    const rt = await rtOf();
    let cands: { path: string; mtime: number }[] = [];
    try {
      cands = JSON.parse((await metaGetRaw(rt, EXT_LIST_KEY)) ?? '[]') as { path: string; mtime: number }[];
    } catch {
      return [];
    }
    const lower = tokens.map((t) => t.toLowerCase());
    if (lower.length === 0) return [];
    const notLower = not.map((n) => n.toLowerCase());
    const out: { path: string; text: string }[] = [];
    for (const c of cands) {
      let st: fs.Stats | null = null;
      try {
        st = fs.statSync(c.path);
      } catch {
        st = null;
      }
      if (!st?.isFile() || st.size > EXT_MAX_BYTES) continue;
      let content: string;
      try {
        content = await fs.promises.readFile(c.path, 'utf8');
      } catch {
        continue;
      }
      const lc = content.toLowerCase();
      if (!lower.every((t) => lc.includes(t))) continue;
      if (notLower.some((n) => lc.includes(n))) continue;
      out.push({ path: c.path, text: content });
      if (out.length >= limit) break;
    }
    return out;
  };

  const extSearch = async (tokens: string[], not: string[], limit: number): Promise<{ path: string; text: string }[]> => {
    if (!extFtsEnabled) return extSearchFallback(tokens, not, limit);
    const rt = await rtOf();
    const lim = Math.max(1, Math.min(limit || 30, 200));
    const fetch = Math.min(lim * 6, 2000);
    let base: Map<string, { bkey: string; path: string; text: string }> | null = null;
    for (const t of tokens) {
      let rows: { bkey: string; path: string; text: string }[];
      if (t.length >= 3) {
        const res = await rt.all('SELECT bkey, path, text FROM ext_fts WHERE ext_fts MATCH ? LIMIT ?', [JSON.stringify(t).slice(1, -1).replace(/"/g, '""'), fetch]);
        rows = res.rows.map((r) => ({ bkey: String(r[0]), path: String(r[1]), text: String(r[2]) }));
      } else {
        const res = await rt.all("SELECT bkey, path, text FROM ext_fts WHERE text LIKE ? ESCAPE '\\' LIMIT ?", [`%${likeEscape(t)}%`, fetch]);
        rows = res.rows.map((r) => ({ bkey: String(r[0]), path: String(r[1]), text: String(r[2]) }));
      }
      const m = new Map(rows.map((r) => [r.bkey, r]));
      if (base === null) base = m;
      else for (const k of [...base.keys()]) if (!m.has(k)) base.delete(k);
      if (base.size === 0) return [];
    }
    let out = [...(base ?? new Map()).values()];
    for (const n of not) {
      const ln = n.toLowerCase();
      out = out.filter((r) => !r.text.toLowerCase().includes(ln));
    }
    return out.slice(0, lim).map((r) => ({ path: r.path, text: r.text }));
  };

  // ---- 「打开 Obsidian」派发链（托盘 + open op 共用） ----
  // exe 决策：运行时配置（argv --obsidian-exe 或 setConfig 推送，常驻内核可能
  // 由旧构建/外部脚本拉起——配置必须能在运行时到达）→ 注册表 obsidian:// 关联
  // （复刻其 %1 原样行为）。explorer.exe 中间商已证伪（对带 query 的协议 URL
  // 派发不可靠,2026-11-05 实测打开的是资源管理器窗口）——永远不在候选里,
  // 两个来源都空就明确拒绝并留痕。
  // 库名决策同构：spawn argv 只带路径（basename 可能与用户改过的库名不一致），
  // 客户端 setConfig 推送 app.vault.getName() 显示名后以推送为准。
  let openObsidianExe = args.obsidianExe;
  // 库外内容倒排索引开关（2026-11-19 round2）：客户端 setConfig 推送。关 =
  // syncExt 跳过 ext_fts 写入 + 一次性清空现有条目 + extSearch 回落按需读盘
  // 扫描（~30MB 文本 ≈ 百 ms 级/次）——盘上省 ~300MB（代码文本 trigram 放大 9×）。
  let extFtsEnabled = true;
  /** 重建待办(2026-11-19 round2):toggle-on 置位 → syncExt 一次性跳过 stat 门
   *  (关时删了 ext_fts 但 ext_files 的 mtime/size 知识还在,门会误判"未变")。 */
  let extFtsRebuildPending = false;
  let openExeSource: 'argv' | 'setConfig' = 'argv';
  let openVaultName = '';
  const resolveOpenExeFromRegistry = (): string => {
    try {
      const cp = require('child_process') as { execFileSync: (f: string, a: string[], o: object) => string };
      const reg = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\reg.exe`;
      for (const key of ['HKCU\\Software\\Classes\\obsidian\\shell\\open\\command', 'HKEY_CLASSES_ROOT\\obsidian\\shell\\open\\command']) {
        try {
          const out = cp.execFileSync(reg, ['query', key, '/ve'], { encoding: 'utf8', timeout: 3_000, windowsHide: true });
          const exe = parseRegistryCommand(out);
          if (exe) return exe;
        } catch {
          /* 该注册表视图无关联,试下一个 */
        }
      }
    } catch {
      /* require 不可用（不应发生:daemon 是 node 环境） */
    }
    return '';
  };
  const dispatchOpen = (): { ok: boolean; via: string; exe: string } => {
    let exe = openObsidianExe;
    let via: string = exe ? openExeSource : '';
    if (!exe) {
      exe = resolveOpenExeFromRegistry();
      via = exe ? 'registry' : 'none';
    }
    if (!exe) {
      process.stderr.write('[kernel-tray] open failed: no exe source (runtime/setConfig/registry all empty)\n');
      return { ok: false, via, exe: '' };
    }
    try {
      const { spawn: spawnChild } = require('child_process') as {
        spawn: (c: string, a: string[], o?: object) => { unref?(): void; on?: (ev: string, cb: (e: Error) => void) => void };
      };
      // URL 作为 argv 直派 exe（=注册表 HKCU...obsidian\shell\open\command 的
      // 原样行为）。注意:**不能** windowsHide——我们要的就是窗口。vault=
      // 名称形态（2026-11-06 实测）：path= 形态的正斜杠路径与注册表反斜杠
      // 路径分隔符不匹配 →「Vault not found」对话框；vault= 按库名匹配，
      // 冷启动/运行中都可靠。库名 = setConfig 推送的显示名，缺省回落
      // argv 路径 basename（basename 提取必须双分隔符——Windows 反斜杠路径
      // 只按 / 切会把整条路径当库名，2026-11-17 实测复现「Vault not found」）。
      const url = buildOpenVaultUrl(args.vault, openVaultName);
      const child = spawnChild(exe, [url], { detached: true, stdio: 'ignore' });
      child.unref?.();
      child.on?.('error', (e: Error) => process.stderr.write(`[kernel-tray] open failed: ${String(e).slice(0, 120)}\n`));
      process.stderr.write(`[kernel-tray] open dispatched via ${exe} (${via})\n`);
      return { ok: true, via, exe };
    } catch (e) {
      process.stderr.write(`[kernel-tray] open failed: ${String(e).slice(0, 120)}\n`);
      return { ok: false, via: 'error', exe };
    }
  };

  const handle = async (msg: {
    id?: number;
    op?: string;
    paths?: string[];
    path?: string;
    q?: string;
    args?: Record<string, unknown>;
  }): Promise<unknown> => {
    switch (msg.op) {
      case 'ping':
        return 'pong';
      case 'setConfig': {
        // 空串不覆盖——拒绝把已有配置洗掉（客户端推送空值=「我不知道」）
        const exe = String((msg as { obsidianExe?: unknown }).obsidianExe ?? '').trim();
        if (exe) {
          openObsidianExe = exe;
          openExeSource = 'setConfig';
        }
        const pushedName = String((msg as { vaultName?: unknown }).vaultName ?? '').trim();
        if (pushedName) {
          openVaultName = pushedName;
          tray?.setVaultName(pushedName);
        }
        // 索引忽略（2026-11-28）：客户端连接/热改时推送。规则立即生效，
        // 客户端随后调 sync 收敛（新命中的文件被 forget，新放开的补索引）。
        const pushedIgnore = (msg as { indexIgnore?: unknown }).indexIgnore;
        if (pushedIgnore !== undefined) source.setIndexIgnore(normalizeIgnoreConfig(pushedIgnore));
        // extFtsEnabled 热切换（2026-11-19 round2）：关=清空 ext_fts（省盘上
        // 空间,syncExt 同步跳过重建）;开=重建（syncExt 补齐）。库不存在时
        // (未 open)仅记标志——下一次 syncExt/open 生效。
        const pushedExtFts = (msg as { extFtsEnabled?: unknown }).extFtsEnabled;
        if (typeof pushedExtFts === 'boolean' && pushedExtFts !== extFtsEnabled) {
          extFtsEnabled = pushedExtFts;
          process.stderr.write('[extfts] toggle -> ' + extFtsEnabled + '\n');
          void (async () => {
            try {
              const rt = await rtOf();
              if (extFtsEnabled) {
                extFtsRebuildPending = true;
                const r = await syncExt();
                process.stderr.write('[extfts] rebuild done: ' + JSON.stringify(r) + '\n');
              } else {
                await rt.run('DELETE FROM ext_fts');
                process.stderr.write('[extfts] cleared\n');
              }
            } catch (e) {
              process.stderr.write('[extfts] ERR: ' + String(e).slice(0, 160) + '\n');
            }
          })();
        } else if (typeof pushedExtFts === 'boolean') {
          process.stderr.write('[extfts] push same value (' + pushedExtFts + ') - no-op\n');
        }
        return { ok: true, obsidianExe: openObsidianExe || null, vaultName: openVaultName || vaultDisplayName(args.vault) };
      }
      case 'open':
        return dispatchOpen();
      case 'hostQuit':
        // 只请宿主退出，内核自身不停（「退出内核并退出 Obsidian」的组合动作
        // 由托盘/调用方决定后续停机）。宿主不在时广播无人接收，返回 0。
        return { clients: hostQuit?.() ?? 0 };
      case 'exitAll':
        // 完整「退出内核并退出 Obsidian」（顶栏退出菜单 2026-11-29）：走托盘
        // 第 5 项同一条 exitKernelWithHost —— 广播 quitApp → 等断连(10s) → 停机。
        // 先回包再停机（exitKernelWithHost 内部是 setInterval 异步），宿主能收到应答。
        exitKernelWithHost();
        return { ok: true };
      case 'rebuild':
        return mutate(() => idx.rebuild());
      case 'turbo': {
        // 狂暴模式(用户指定,2026-10-25):尽可能占资源跑索引——读+解析全并发
        // (extractFile 是纯函数,Promise 池=os.cpus()*2),写入是大批量事务,
        // PRAGMA synchronous=OFF 让盘也狂。mode=sync 走增量(只补变更文件),
        // 否则全量重建。两条路径同一个并发池。
        const mode = (msg as { mode?: string }).mode ?? 'rebuild';
        return mutate(async () => {
          const t0 = Date.now();
          const r =
            mode === 'sync'
              ? await turboSync(idx, source, (done, total) => {
                  if (!args.oneShot) write({ ev: 'progress', done, total });
                })
              : await turboRebuild(idx, source, (done, total) => {
                  if (!args.oneShot) write({ ev: 'progress', done, total });
                });
          const ms = Date.now() - t0;
          // 计时落内核日志(C3 测量,2026-11-19):walk+diff vs 写入占比,
          // 后续按数据决定是否做 walk 缓存/跳过。
          process.stderr.write(`[turbo] mode=${mode} files=${r.files} blocks=${r.blocks} ms=${ms}\n`);
          return { ...r, ms };
        });
      }
      case 'sync':
        return mutate(() => idx.sync());
      case 'upsert': {
        const paths = msg.paths ?? [];
        return mutate(async () => {
          // 操作合并单事务（og 深度吸收⑤）：一批路径一次批量落库;
          // 变更报告 = 实际写库/删除的路径(mutate 自动抽取 changedPaths)
          const r = await idx.syncFiles(paths);
          // dataview 收编（2026-11-23）：变更文件同步重解析 dv_pages（与 turbo
          // 同语义，ctime 用真实 birthtime；单文件失败不挡主索引）。
          const rt = await rtOf().catch(() => null);
          if (rt) {
            for (const p of r.written) {
              try {
                const meta = source.statFile(p);
                if (!meta || meta.size > 2_000_000) continue;
                const content = await source.read(p);
                let ctime = meta.mtime;
                try {
                  const st = fs.statSync(path.join(args.vault, p));
                  ctime = Math.floor(st.birthtimeMs || st.ctimeMs) || meta.mtime;
                } catch { /* stat 不可得退 mtime */ }
                const row = parseDvPage(p, content, { ctime, mtime: meta.mtime, size: meta.size });
                const stmts = dvStoreStatements(row);
                await rt.batch(stmts.map((s) => s.sql), stmts.map((s) => s.params));
              } catch { /* 单文件失败不挡 */ }
            }
          }
          return { files: r.written.length + r.forgotten.length, changedPaths: [...r.written, ...r.forgotten] };
        });
      }
      case 'delete': {
        const paths = msg.paths ?? [];
        return mutate(
          async () => {
            for (const p of paths) {
              await (idx as unknown as { forgetFile?: (p: string) => Promise<void> }).forgetFile?.(p);
              await rtOf()
                .then((rt) => rt.run('DELETE FROM dv_pages WHERE path = ?', [p]))
                .catch(() => {});
            }
            return { files: paths.length };
          },
          { paths },
        );
      }
      case 'setExt': {
        // 候选清单落 meta(守护进程重启后不需要客户端重推也能自愈重扫)
        const files = (msg as { files?: { path: string; mtime: number }[] }).files ?? [];
        const rt = await rtOf();
        await rt.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [
          EXT_LIST_KEY,
          JSON.stringify(files.map((f) => ({ path: normPath(String(f.path)), mtime: Number(f.mtime) || 0 }))),
        ]);
        return syncExt();
      }
      case 'extSearch':
        return extSearch(
          ((msg as { tokens?: unknown }).tokens ?? []) as string[],
          ((msg as { not?: unknown }).not ?? []) as string[],
          Number((msg as { limit?: unknown }).limit ?? 30),
        );
      case 'stats': {
        // 修复(2026-11-19):旧实现 `await idx` 后调不存在的 stats 方法,永远
        // 返回 null——内存/体积盘点少了官方探针。真实现:行数 + 体积 + 碎片。
        await ensureOpen();
        const rt = await rtOf();
        const num = async (sql: string): Promise<number> => {
          try {
            const r = await rt.all(sql, undefined, 1);
            return Number(r.rows[0]?.[0] ?? 0);
          } catch {
            return -1;
          }
        };
        const pageSize = await num('PRAGMA page_size');
        const freelist = await num('PRAGMA freelist_count');
        return {
          files: await num('SELECT COUNT(*) FROM files'),
          blocks: await num('SELECT COUNT(*) FROM blocks'),
          effRefs: await num('SELECT COUNT(*) FROM eff_refs'),
          extFiles: await num('SELECT COUNT(*) FROM ext_files'),
          ftsEnabled: ftsEnabled(),
          freelistMB: pageSize > 0 && freelist >= 0 ? Math.round((freelist * pageSize) / 1024 / 1024) : -1,
        };
      }
      case 'vacuum': {
        // VACUUM(2026-11-19):churn 碎片回收(主库实测 freelist 237MB)。
        // mutate 序列化:与索引写互斥;1.6GB 库约 1-2 分钟,调用方自行计时。
        return mutate(async () => {
          const t0 = Date.now();
          const rt = await rtOf();
          await rt.run('VACUUM');
          return { ms: Date.now() - t0 };
        });
      }
      case 'shutdown':
        await idx.close();
        return { closing: true };
      case 'close':
        await idx.close();
        return { closing: true };
      case 'query': {
        await ensureOpen();
        const q = queries as unknown as Record<string, ((...a: unknown[]) => Promise<unknown>) | undefined>;
        const fn = q[msg.q ?? ''];
        if (typeof fn !== 'function') throw new Error(`unknown query: ${String(msg.q)}`);
        const a = msg.args ?? {};
        // 参数名按查询各自约定
        if (msg.q === 'getById') return fn.call(queries, String(a.blockId ?? ''));
        if (msg.q === 'blocksByPath' || msg.q === 'tagsByPath') return fn.call(queries, String(a.path ?? ''));
        if (msg.q === 'backlinksTo') return fn.call(queries, String(a.page ?? ''), String(a.selfPath ?? ''));
        if (msg.q === 'refsToBlock') return fn.call(queries, String(a.id ?? ''));
        if (msg.q === 'supertagInstances') return fn.call(queries, String(a.tag ?? ''));
        if (msg.q === 'tasksByMarker') return fn.call(queries, String(a.marker ?? ''));
        if (msg.q === 'scan')
          return fn.call(queries, String(a.pattern ?? ''), String(a.excludePath ?? ''), Number(a.limit ?? 200), ftsEnabled(), String(a.onlyPath ?? ''));
        if (msg.q === 'fts')
          return fn.call(queries, String(a.match ?? ''), String(a.excludePath ?? ''), Number(a.limit ?? 50), String(a.onlyPath ?? ''));
        if (msg.q === 'nameSearch') {
          const toks = Array.isArray(a.tokens) ? (a.tokens as unknown[]).map(String) : [];
          const tgs = Array.isArray(a.tags) ? (a.tags as unknown[]).map(String) : [];
          return fn.call(queries, toks, tgs, Number(a.limit ?? 30));
        }
        return fn.call(queries);
      }
      // ---- 用户自定义文件属性(2026-11-22):file_props 表是权威数据,独立于
      // 派生缓存表(见 sqliteSchema.ts)。写入路径不经 mutate()——不触发索引
      // 变更广播,属性编辑不应惊动整个索引消费链。
      case 'propsSet': {
        const path = String(msg.path ?? '');
        const key = String((msg as { key?: unknown }).key ?? '').trim();
        const value = String((msg as { value?: unknown }).value ?? '');
        const isDir = (msg as { isDir?: unknown }).isDir === true ? 1 : 0;
        if (!path || !key) throw new Error('propsSet: path and key are required');
        const rt = await rtOf();
        await rt.run(
          'INSERT INTO file_props (path, is_dir, key, value, updated_at) VALUES (?, ?, ?, ?, ?) ' +
            'ON CONFLICT(path, key) DO UPDATE SET is_dir=excluded.is_dir, value=excluded.value, updated_at=excluded.updated_at',
          [path, isDir, key, value, Date.now()],
        );
        return { ok: true };
      }
      case 'propsDelete': {
        const path = String(msg.path ?? '');
        const key = String((msg as { key?: unknown }).key ?? '').trim();
        if (!path) throw new Error('propsDelete: path is required');
        const rt = await rtOf();
        if (key) await rt.run('DELETE FROM file_props WHERE path = ? AND key = ?', [path, key]);
        else await rt.run('DELETE FROM file_props WHERE path = ?', [path]);
        return { ok: true };
      }
      case 'propsList': {
        const path = String(msg.path ?? '');
        if (!path) throw new Error('propsList: path is required');
        const rt = await rtOf();
        const res = await rt.all('SELECT key, value, updated_at FROM file_props WHERE path = ? ORDER BY key', [path], 1000);
        return {
          path,
          props: res.rows.map((r) => ({ key: String(r[0] ?? ''), value: String(r[1] ?? ''), updatedAt: Number(r[2] ?? 0) })),
        };
      }
      case 'propsQuery': {
        // 筛选组合 AND,全部可选:key 精确 / value 子串 / folder 目录前缀 /
        // ext 扩展名 / path 路径子串 / limit 行数上限。WHERE 片段全是常量,
        // 用户输入一律走占位符——无注入面。
        const q = (msg as { query?: Record<string, unknown> }).query ?? {};
        const where: string[] = [];
        const params: unknown[] = [];
        const key = typeof q.key === 'string' ? q.key.trim() : '';
        if (key) {
          where.push('key = ?');
          params.push(key);
        }
        const value = typeof q.value === 'string' ? q.value.trim() : '';
        if (value) {
          where.push("value LIKE '%' || ? || '%' ESCAPE '\\'");
          params.push(likeEscape(value));
        }
        const folder = typeof q.folder === 'string' ? q.folder.trim().replace(/[\\/]+$/, '') : '';
        if (folder) {
          where.push('(path LIKE ? ESCAPE \'\\\' OR path LIKE ? ESCAPE \'\\\')');
          params.push(likeEscape(folder) + '/%', likeEscape(folder) + '\\%');
        }
        const ext = typeof q.ext === 'string' ? q.ext.trim().replace(/^\./, '').replace(/[^\w]/g, '') : '';
        if (ext) {
          where.push("lower(path) LIKE '%.' || ?");
          params.push(ext.toLowerCase());
        }
        const pathQ = typeof q.path === 'string' ? q.path.trim() : '';
        if (pathQ) {
          where.push("path LIKE '%' || ? || '%' ESCAPE '\\'");
          params.push(pathQ.replace(/[\\%_]/g, (ch) => '\\' + ch));
        }
        const limit = Math.min(1000, Math.max(1, Number(q.limit ?? 200) || 200));
        const rt = await rtOf();
        const sql =
          'SELECT path, is_dir, key, value, updated_at FROM file_props' +
          (where.length ? ' WHERE ' + where.join(' AND ') : '') +
          ' ORDER BY path, key LIMIT ' + String(limit);
        const res = await rt.all(sql, params, limit);
        return {
          rows: res.rows.map((r) => ({
            path: String(r[0] ?? ''),
            isDir: Number(r[1] ?? 0) === 1,
            key: String(r[2] ?? ''),
            value: String(r[3] ?? ''),
            updatedAt: Number(r[4] ?? 0),
          })),
        };
      }
      // ---- dataview 页面缓存直通 op（2026-11-23 收编）：dv_pages 是
      // parsePage 产物的权威存储（不进 TABLE_NAMES，全量重建不清）。渲染端
      // dataviewBridge 经这组 op 取数；op 面与 file_props 同款。
      case 'dvPage': {
        const p = String(msg.path ?? '');
        if (!p) throw new Error('dvPage: path is required');
        const version = String((msg as { version?: unknown }).version ?? '');
        const meta = source.statFile(p);
        if (!meta) return null;
        const rt = await rtOf();
        const hit = await rt.all('SELECT version, time, mtime, size, data FROM dv_pages WHERE path = ?', [p], 1);
        const row = hit.rows[0];
        if (row && String(row[0]) === version && Number(row[2]) === meta.mtime && Number(row[3]) === meta.size) {
          return { version: String(row[0]), time: Number(row[1]), data: String(row[4]) };
        }
        const content = await source.read(p);
        let ctime = meta.mtime;
        try {
          const st = fs.statSync(path.join(args.vault, p));
          ctime = Math.floor(st.birthtimeMs || st.ctimeMs) || meta.mtime;
        } catch { /* stat 不可得退 mtime（file.cday 近似，见 NOTICE） */ }
        const fresh = parseDvPage(p, content, { ctime, mtime: meta.mtime, size: meta.size });
        if (version) fresh.version = version;
        const stmts = dvStoreStatements(fresh);
        await rt.batch(stmts.map((s) => s.sql), stmts.map((s) => s.params));
        return { version: fresh.version, time: fresh.time, data: fresh.data };
      }
      case 'dvPages': {
        const rt = await rtOf();
        const res = await rt.all('SELECT path, version, time, mtime, size, data FROM dv_pages', undefined, 1_000_000);
        return {
          rows: res.rows.map((r) => ({
            path: String(r[0]),
            version: String(r[1]),
            time: Number(r[2]),
            mtime: Number(r[3]),
            size: Number(r[4]),
            data: String(r[5]),
          })),
        };
      }
      case 'dvPrune': {
        const keep = ((msg as { paths?: unknown }).paths ?? []) as string[];
        const keepSet = new Set(keep);
        const rt = await rtOf();
        const res = await rt.all('SELECT path FROM dv_pages', undefined, 1_000_000);
        const stale = res.rows.map((r) => String(r[0])).filter((p) => !keepSet.has(p));
        for (const p of stale) await rt.run('DELETE FROM dv_pages WHERE path = ?', [p]);
        return { dropped: stale.length };
      }
      case 'dvRecreate': {
        const rt = await rtOf();
        await rt.run('DELETE FROM dv_pages');
        return { ok: true as const };
      }
      default:
        throw new Error(`unknown op: ${String(msg.op)}`);
    }
  };

  // ---- 一次性模式 ----
  if (args.oneShot) {
    await ensureOpen().catch((e) => {
      process.stderr.write(`open failed: ${String(e)}\n`);
      process.exit(1);
    });
    try {
      if (args.oneShot === 'rebuild') {
        const t0 = Date.now();
        const st = await idx.rebuild();
        process.stderr.write(`rebuilt: ${JSON.stringify(st)} in ${Date.now() - t0}ms\n`);
      } else if (args.oneShot === 'sync') {
        const t0 = Date.now();
        const st = await idx.sync();
        process.stderr.write(`synced: ${JSON.stringify(st)} in ${Date.now() - t0}ms\n`);
      } else if (args.oneShot === 'query') {
        const msg = args.query as { q?: string; args?: Record<string, unknown> };
        const data = await handle({ op: 'query', q: msg.q, args: msg.args });
        write(data);
      }
    } catch (e) {
      process.stderr.write(`failed: ${String(e)}\n`);
      process.exit(1);
    }
    await idx.close();
    return;
  }

  // ---- 守护模式 ----
  // ext 域周期重扫(30min):stat 门下未变文件免读,开销是清单 stat 一轮;
  // 挂载文件无 vault 事件,靠这个兜底(与旧 unified-search 引擎同语义)。
  const extTimer = setInterval(() => {
    void syncExt().catch(() => {});
  }, 30 * 60_000);
  extTimer.unref?.();

  if (!args.http) {
    // 旧 stdio JSON 行协议（proto 1）：R1a 默认。现役客户端 spawn 时不带
    // --http，必须字节级兼容；R1b 客户端切 HttpTransport 后由客户端带
    // --http，稳定后再把默认翻过来（docs/kernel-separation-design.md §10）。
    emit({ ev: 'hello', proto: 1, pid: process.pid });
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg: { id?: number };
        try {
          msg = JSON.parse(line) as { id?: number };
        } catch {
          write({ id: null, ok: false, data: 'bad json' });
          continue;
        }
        void handle(msg as Parameters<typeof handle>[0])
          .then((data) => write({ id: msg.id, ok: true, data }))
          .catch((e) => write({ id: msg.id, ok: false, data: String(e) }))
          .then(() => {
            const op = (msg as { op?: string }).op;
            if (op === 'close' || op === 'shutdown') {
              setTimeout(() => process.exit(0), 50);
            }
          });
      }
    });
    process.stdin.on('close', () => {
      void idx.close().finally(() => process.exit(0));
    });
    return;
  }

  // HTTP/SSE（kernelApi proto 2，思源式内核传输——R1a 仅传输升级，生命周期
  // 仍由客户端管理；detached 常驻/空闲自退/discovery 复用属 R1b/R2，§6）。
  const token = makeToken((n) => crypto.randomBytes(n));
  const startedAt = Date.now();
  let idleTimer: ReturnType<typeof setInterval> | null = null;
  let tray: TrayHandle | null = null;
  // 停机收敛点：/shutdown、空闲自退、托盘退出共用同一条路径（§6.7 退出语义）。
  let stopping = false;
  const gracefulStop = async (reason: string): Promise<void> => {
    // 重入保护：exitAll 与 SSE 断连/空闲自退可能同时进来，重复 close 会互相
    // 顶住（close 的回调只跑一次）。
    if (stopping) return;
    stopping = true;
    // 硬兜底（2026-12-08 用户：菜单「关闭 Obsidian 和内核」只关了 Obsidian，
    // 内核留后台）：收尾里 server.close / idx.close 任一挂住，下面的
    // process.exit 就到不了；这里先排一个强退，停机语义不允许无限等。
    const hardExit = setTimeout(() => {
      process.stderr.write(`[MyKernel] forced exit after hang: ${reason}\n`);
      process.exit(0);
    }, 3_000);
    hardExit.unref?.();
    try {
      tray?.killSync(); // 防孤儿图标:先杀 helper
    } catch {
      /* 已死 */
    }
    if (idleTimer) clearInterval(idleTimer);
    clearInterval(extTimer);
    // 停机标记写进 discovery（先于一切可能挂住的收尾）：客户端 onDaemonExit
    // 读到 stopping 就不复活内核——否则「退出内核」退出后立刻被退避重启拉回
    // 来，托盘永远关不掉（2026-11-17 用户实测）。崩溃退出不走这里，无标记
    // → 照常重启。
    try {
      createDiscoveryIO(fs).write(args.db, {
        proto: KERNEL_PROTO,
        pid: process.pid,
        port: server?.port ?? 0,
        token,
        vault: args.vault,
        dbPath: args.db,
        startedAt,
        stopping: true,
      });
    } catch {
      /* 标记写不进去不挡停机 */
    }
    try {
      await server.close();
    } catch {
      /* 已关 */
    }
    try {
      await idx.close();
    } catch {
      /* 已关 */
    }
    process.stderr.write(`[MyKernel] stopped: ${reason}\n`);
    clearTimeout(hardExit);
    process.exit(0);
  };
  /**
   * 托盘「退出内核并退出 Obsidian」（2026-11-28 用户需求）：先经 SSE 请宿主
   * 退出（客户端走 Electron remote.app.quit，与菜单 Quit 同一条链路，保存
   * 拦截/提示照常），等宿主真的断连再停机——宿主不在（只有内核在托盘里）时
   * 这一步就是全部语义。保存提示可能让宿主拖很久，但托盘语义是「退出」：
   * 10s 上限兜底，不把内核永远留在后台（用户点取消也只影响宿主，内核照退）。
   */
  const exitKernelWithHost = (): void => {
    const clients = hostQuit?.() ?? 0;
    if (clients === 0) {
      void gracefulStop('tray exit (host not running)');
      return;
    }
    const t0 = Date.now();
    const timer = setInterval(() => {
      const left = server.clientCount();
      if (left > 0 && Date.now() - t0 < 10_000) return;
      clearInterval(timer);
      void gracefulStop(`tray exit (host ${left === 0 ? 'closed' : 'quit timeout'})`);
    }, 200);
    timer.unref?.();
  };
  // 托盘（R2c）:helper 挂掉 → 内核无头继续（降级纪律）。各动作走 handle 同
  // 一条 op 路径;退出走 gracefulStop（与 /shutdown 同语义）。
  if (args.tray) {
    tray = startKernelTray({
      onOpen: () => {
        // 派发链见 dispatchOpen 定义处（runtime exe → 注册表 → 拒绝,无 explorer）
        dispatchOpen();
      },
      onSync: () => void handle({ op: 'sync' } as Parameters<typeof handle>[0]).catch(() => {}),
      onExit: () => void gracefulStop('tray exit'),
      onExitAll: () => exitKernelWithHost(),
    }, { vaultName: vaultDisplayName(args.vault) });
    // 异常退出兜底:防孤儿图标（exit 钩子只允许同步操作）
    process.on('exit', () => {
      try {
        tray?.killSync();
      } catch {
        /* 已死 */
      }
    });
  }
  const server = await startKernelHttpServer({
    token,
    info: () => ({ proto: KERNEL_PROTO, pid: process.pid, vault: args.vault, dbPath: args.db, startedAt }),
    handle: (msg) => handle(msg as unknown as Parameters<typeof handle>[0]),
    onShutdown: () => gracefulStop('shutdown request'),
  });
  // 事件改道：changed/progress/fts → SSE 广播，stdout 不再承载事件。
  emit = (ev) => server.broadcast(ev);
  // 宿主退出出口接线（op hostQuit / 托盘组合动作共用）：广播 quitApp 给全部
  // SSE 客户端（= Obsidian 各窗口），返回广播时的客户端数。
  hostQuit = () => {
    const clients = server.clientCount();
    server.broadcast({ ev: 'quitApp' });
    process.stderr.write(`[kernel] host quit requested (clients=${clients})\n`);
    return clients;
  };
  server.broadcast({ ev: 'hello', proto: KERNEL_PROTO, pid: process.pid });
  // discovery 落盘失败不挡服务（客户端 R1b 靠它发现；R1a 仅有探针消费）。
  try {
    createDiscoveryIO(fs).write(args.db, {
      proto: KERNEL_PROTO,
      pid: process.pid,
      port: server.port,
      token,
      vault: args.vault,
      dbPath: args.db,
      startedAt,
    });
  } catch (e) {
    process.stderr.write(`[MyKernel] discovery write failed: ${String(e).slice(0, 120)}\n`);
  }
  process.stderr.write(`[MyKernel] kernel on 127.0.0.1:${server.port} (proto ${KERNEL_PROTO})\n`);
  // 空闲自退（§6.3）：无 SSE 客户端 且 idleExitMs 内无任何请求 且 mutate 不在跑
  // → 优雅停机。孤儿内核兜底（常驻 spawn 后 Obsidian 崩溃/未回访场景）。
  // R2c 托盘开启时互斥关闭（托盘即常驻语义——客户端 spawn 传 --idle-exit-ms 0）。
  if (args.idleExitMs > 0 && !args.tray) {
    const period = Math.min(60_000, Math.max(1_000, Math.floor(args.idleExitMs / 4)));
    idleTimer = setInterval(() => {
      if (mutateRunning || server.clientCount() > 0) return;
      if (Date.now() - server.lastActivityMs() < args.idleExitMs) return;
      void gracefulStop(`idle ${Math.round(args.idleExitMs / 1000)}s without clients`);
    }, period);
    idleTimer.unref?.();
  }
}

void main().catch((e) => {
  process.stderr.write(`daemon fatal: ${String(e)}\n`);
  process.exit(1);
});
