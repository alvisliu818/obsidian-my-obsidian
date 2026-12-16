/**
 * HTTP/SSE 客户端传输（R1b，docs/kernel-separation-design.md §5/§6.1）。
 *
 * 与 `tine-kernel.exe --index --http`（proto 2）配对。启动序（§6.1）：
 *   读 discovery → /ping 探活 → 活：复用（跳过 spawn）→ 开 SSE
 *                              → 死：spawn --http → 轮询至活 → 开 SSE
 * 缓存/version/重启退避不属于本层——那是 BlockIndexDaemonClient 的职责；
 * 本层只做：连接建立、RPC（op-aware 超时）、事件流、停机。
 *
 * 平台纪律：顶层不得 import node builtin（主 bundle browser platform）——
 * fs/child_process 经 eval('require') 惰性获取（daemonClient 同款先例）。
 * 本文件被主 bundle 打包，被 vitest（node）与 client 冒烟直接运行。
 */

import { createDiscoveryIO, discoveryPath, OP_TIMEOUT_MS, type DiscoveryIO, type KernelEvent } from './kernelApi';

/** spawn 产物最小面（http 模式不需要 stdout 流）。 */
export interface HttpChild {
  pid: number | undefined;
  kill(): void;
  on(ev: 'exit', cb: (code: number | null) => void): unknown;
  unref?(): void;
}

export type HttpSpawnFn = (cmd: string, args: string[]) => HttpChild;

/** 同库并发 start() 串行化：挂在 globalThis 上，跨模块 bundle 共享。各模块
 *  各自打包一份本文件，模块级 Map 只能拦住自己，md-editor / file-props 仍会
 *  各起一个内核（2026-12-08 实测双内核）。 */
const startingByDb: Map<string, Promise<void>> =
  ((globalThis as { __tineKernelStartingByDb?: Map<string, Promise<void>> })
    .__tineKernelStartingByDb ??= new Map());

export interface HttpTransportOptions {
  /** discovery 锚点 = dbPath（§3）。 */
  dbPath: string;
  /** tine-kernel.exe 绝对路径（spawn 用；必须绝对——2026-10-25 教训）。 */
  scriptPath: string;
  /** vault 根绝对路径（探活匹配 + --vault）。 */
  vault: string;
  /** 附加 daemon 参数（--index-ignore <json> 等；--http 由本层自动追加）。 */
  extraArgs?: string[];
  /** Obsidian.exe 绝对路径（托盘「打开」动作直派协议 URL 用，R2c）。 */
  obsidianExe?: string;
  /** 兼容旧测试注入；Rust 内核不再需要系统 node。 */
  findNode?: () => Promise<string | null>;
  onEvent: (ev: KernelEvent) => void;
  /** SSE 流断开（= 内核退出/失联）；重启退避由上层管。 */
  onExit: () => void;
  spawnImpl?: HttpSpawnFn;
  fetchImpl?: typeof fetch;
  /** discovery IO 注入（测试用；生产 eval-require fs）。 */
  io?: DiscoveryIO;
  /** spawn 锁 IO 注入（测试用；生产 eval-require fs）。 */
  spawnLockFs?: SpawnLockFsLike;
  /** spawn 后等内核就绪的上限（测试注入短值）。 */
  probeTimeoutMs?: number;
  /**
   * R2a 常驻：detached + unref + stderr 重定向 <dbDir>/kernel-<slug>.log——
   * 内核脱离 Obsidian 生命周期，孤儿由空闲自退（--idle-exit-ms）兜底。
   */
  resident?: boolean;
}

/** spawn 锁最小 fs 面（测试可注入；生产从 eval('require')('fs') 取）。 */
export interface SpawnLockFsLike {
  openSync(path: string, flags: string): number;
  closeSync(fd: number): void;
  statSync(path: string): { mtimeMs: number };
  readFileSync(path: string, encoding: 'utf8'): string;
  unlinkSync(path: string): void;
  writeFileSync(path: string, data: string): void;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 已有内核进程活着、但 HTTP 暂时不可达：上层不得回落 stdio，否则会起第二份。 */
export class KernelAlreadyRunningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KernelAlreadyRunningError';
  }
}

export class HttpTransport {
  private port = 0;
  private token = '';
  private child: HttpChild | null = null;
  private eventCtl: AbortController | null = null;
  private stopped = false;
  private readonly f: typeof fetch;
  private readonly io: DiscoveryIO;
  private readonly spawnImpl: HttpSpawnFn;
  /** probeOnce 失败原因诊断计数（≤3 条留痕,2026-11-06） */
  private probeLogs = 0;
  /**
   * 上次 ping 失败的 discovery 快照（port/token）。同一份已探活失败的
   * discovery 不再反复 1.5s 超时：daemon 每次启动都用随机 token + 新 pid
   * 原子覆盖 discovery，快照一旦被覆盖内容必然变化，跳过不会卡死复用。
   * 这就是启动期「ping throw (AbortError) ×2」刷日志的根因修复。
   */
  private failedDiscKey: string | null = null;
  private readonly lockFs: SpawnLockFsLike | null;

  constructor(private readonly opts: HttpTransportOptions) {
    // fetch 必须 bind——存字段后 this.f(...) 的 this 是 transport 实例,
    // 原生 fetch 直接 Illegal invocation（2026-11-06 实锤:渲染进程每次加载
    // spawn http 内核→探活全挂→回落 stdio,孤儿内核即此根源;node 侧 fetch
    // 不挑 this 所以冒烟/vitest 从未暴露）。1.15 起是原生 fetch 必炸。
    this.f = opts.fetchImpl ?? fetch.bind(globalThis);
    this.io =
      opts.io ??
      createDiscoveryIO(
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        eval('require')('fs') as Parameters<typeof createDiscoveryIO>[0],
      );
    this.lockFs =
      opts.spawnLockFs ??
      (() => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-var-requires
          return eval('require')('fs') as SpawnLockFsLike;
        } catch {
          return null;
        }
      })();
    this.spawnImpl =
      opts.spawnImpl ??
      ((): HttpSpawnFn => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const cp = eval('require')('child_process') as {
          spawn: (c: string, a: string[], o?: object) => HttpChild;
        };
        if (!opts.resident) {
          return (cmd: string, args: string[]) =>
            cp.spawn(cmd, args, { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
        }
        // 常驻（R2a）：detached 脱离父进程组 + unref 不挡父进程退出；
        // stderr 落 <dbDir>/kernel-<slug>.log（父进程死后诊断仍在）。
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const fsMod = eval('require')('fs') as {
          openSync(p: string, f: string): number;
          closeSync(fd: number): void;
        };
        const logPath = discoveryPath(opts.dbPath).replace(/\.json$/, '.log');
        return (cmd: string, args: string[]) => {
          let fd: number | null = null;
          try {
            fd = fsMod.openSync(logPath, 'a');
          } catch {
            fd = null;
          }
          const stdio: ('ignore' | number)[] = ['ignore', 'ignore', fd ?? 'ignore'];
          const child = cp.spawn(cmd, args, { detached: true, stdio, windowsHide: true });
          child.unref?.();
          if (fd !== null) {
            try {
              fsMod.closeSync(fd); // spawn 已复制 fd 给子进程,父侧副本关闭
            } catch {
              /* 已关 */
            }
          }
          return child;
        };
      })();
  }

  // ------------------------------------------------------------------
  // 生命周期
  // ------------------------------------------------------------------

  async start(): Promise<void> {
    // 同一库的并发启动去重（2026-12-08 用户：启动 Obsidian 冒出两个内核）：
    // md-editor 与别的消费者各自 new client 时，两边 probe 都失败会各起一个
    // 内核。按 dbPath 串行，后来者等前一个起来后直接复用。
    const key = this.opts.dbPath.replace(/\\/g, '/').toLowerCase();
    const inflight = startingByDb.get(key);
    if (inflight) await inflight;
    if (await this.probeOnce()) {
      this.openEvents();
      return;
    }
    const run = this.spawnAndWait();
    const settle = run.then(
      () => {},
      () => {},
    );
    startingByDb.set(key, settle);
    try {
      await run;
    } finally {
      if (startingByDb.get(key) === settle) startingByDb.delete(key);
    }
  }

  /** 探活失败后、起新内核前：discovery 里的 pid 还活着但 ping 不通时，绝不再
   *  起第二个内核（2026-12-08 双内核根因：旧 discovery 端口被新内核覆盖前，
   *  另一个模块拿陈旧端口探活超时，直接 spawn 了第二份）。 */
  private existingKernelAlive(): boolean {
    const d = this.io.read(this.opts.dbPath);
    // stopping=true 的内核仍然活着：它还要走完 SQLite 收尾并写最后一次
    // discovery。此时抢跑新内核会被旧进程的 stopping 写入覆盖，客户端
    // 随后一直看到「stopping」而反复重启。这里必须等旧进程真正退出。
    if (!d?.pid) return false;
    const proc = (globalThis as { process?: { kill?: (pid: number, sig?: number | string) => boolean } }).process;
    if (!proc?.kill) return true; // 没有 process.kill 时宁可等待，也不冒险起第二份
    try {
      proc.kill(d.pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  /** 清掉死内核留下的 discovery，避免下一个客户端再拿陈旧端口去 ping。 */
  private removeDiscovery(): void {
    try {
      const req = (globalThis as { require?: (m: string) => unknown }).require;
      const fs = req?.('fs') as { unlinkSync?: (p: string) => void } | undefined;
      fs?.unlinkSync?.(discoveryPath(this.opts.dbPath));
    } catch {
      /* 文件不存在 */
    }
  }

  private async spawnAndWait(): Promise<void> {
    // 进程内 Map 只对同一份 bundle 有效：各模块是各自打出的 bundle，共享不了
    // 那个 Map，于是两边仍会同时 spawn。用 discovery 同目录的锁文件做跨 bundle
    // （也是跨进程）的互斥：抢到锁的那一方起内核，抢不到的就等它起来再复用。
    const lockPath = discoveryPath(this.opts.dbPath).replace(/\.json$/, '.spawn.lock');
    // 持锁方最坏要等旧内核 graceful shutdown（30s）再 spawn（30s），等待方
    // 的预算必须覆盖这条完整链路，否则会在第一个 starter 即将成功时误报。
    const deadline = Date.now() + (this.opts.probeTimeoutMs ?? 30_000) + 30_000;
    let lock = this.acquireSpawnLock(lockPath);
    // 等锁期间不能只 ping 内核：持锁方可能 spawn 失败并释放锁，此时必须
    // 重新抢锁接手，否则会一直空等到超时并误报「another starter holds」。
    while (!lock && Date.now() < deadline) {
      if (await this.probeOnce()) {
        this.openEvents();
        return;
      }
      await sleep(200);
      lock = this.acquireSpawnLock(lockPath);
    }
    if (!lock) {
      if (await this.probeOnce()) {
        this.openEvents();
        return;
      }
      throw new KernelAlreadyRunningError('another starter holds the kernel spawn lock');
    }
    // 抢到锁这一刻再探一次：等锁期间别人可能已经把内核起好了。
    if (await this.probeOnce()) {
      this.releaseSpawnLock(lockPath, lock);
      this.openEvents();
      return;
    }
    if (this.existingKernelAlive()) {
      // 内核进程还在（可能刚启动还没开 HTTP，或正在 graceful shutdown）：
      // 等它就绪或退出，绝不抢跑第二份。
      const waitDeadline = Date.now() + 30_000;
      while (Date.now() < waitDeadline) {
        if (await this.probeOnce()) {
          this.releaseSpawnLock(lockPath, lock);
          this.openEvents();
          return;
        }
        if (!this.existingKernelAlive()) break;
        await sleep(200);
      }
      if (this.existingKernelAlive()) {
        this.releaseSpawnLock(lockPath, lock);
        throw new KernelAlreadyRunningError('existing kernel alive but not responding');
      }
    }
    this.removeDiscovery();
    try {
      await this.spawnInner();
    } finally {
      this.releaseSpawnLock(lockPath, lock);
    }
  }

  /** 排他锁：新建成功即持有（EEXIST = 别人在起）。锁文件写 `<pid>:<ts>`：
   *  持锁进程已经死了就立刻回收；旧格式（纯时间戳）或读不到 pid 时按
   *  mtime 超过 45s 视为遗留。清理陈旧锁后必须重新尝试创建——只删不抢
   *  会让当前启动空等 30s 后误报「another starter holds the lock」。 */
  private acquireSpawnLock(path: string): boolean {
    try {
      const fs = this.lockFs;
      if (!fs?.openSync) return true; // 拿不到 fs：维持原行为

      if (this.tryCreateSpawnLock(path, fs)) return true;

      let age = Number.POSITIVE_INFINITY;
      try {
        age = Date.now() - (fs.statSync(path).mtimeMs ?? 0);
      } catch {
        // 锁刚被别人删掉：直接重抢。
        return this.tryCreateSpawnLock(path, fs);
      }

      const ownerAlive = this.spawnLockOwnerAlive(path, fs);
      if (ownerAlive === true) return false;
      if (ownerAlive !== false && age < 45_000) return false;

      try {
        fs.unlinkSync(path);
      } catch {
        /* 已被另一个 starter 回收 */
      }
      return this.tryCreateSpawnLock(path, fs);
    } catch {
      return true;
    }
  }

  private tryCreateSpawnLock(path: string, fs: SpawnLockFsLike): boolean {
    let fd: number | null = null;
    try {
      fd = fs.openSync(path, 'wx');
      const pid = (globalThis as { process?: { pid?: number } }).process?.pid ?? 0;
      fs.writeFileSync(path, `${pid}:${Date.now()}`);
      return true;
    } catch {
      // 只有本进程刚创建成功（fd 非空）才清理半成品；openSync EEXIST
      // 说明锁属于别人，绝不能删。
      if (fd !== null) {
        try {
          fs.unlinkSync(path);
        } catch {
          /* 已被回收 */
        }
      }
      return false;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* 已关 */
        }
      }
    }
  }

  /** true=持锁进程还活着；false=确定已死；null=无法判断（旧格式/无 process）。 */
  private spawnLockOwnerAlive(
    path: string,
    fs: Pick<SpawnLockFsLike, 'readFileSync'>,
  ): boolean | null {
    try {
      const text = fs.readFileSync(path, 'utf8') ?? '';
      const pid = Number.parseInt(String(text).trim().split(/[:\s]/, 1)[0] ?? '', 10);
      if (!Number.isFinite(pid) || pid <= 0) return null;
      const proc = (globalThis as { process?: { kill?: (pid: number, sig?: number | string) => boolean } }).process;
      if (!proc?.kill) return null;
      proc.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private releaseSpawnLock(path: string, held: boolean): void {
    if (!held) return;
    try {
      this.lockFs?.unlinkSync(path);
    } catch {
      /* 已删 */
    }
  }

  private async spawnInner(): Promise<void> {
    const args = [
      '--index',
      '--db',
      this.opts.dbPath,
      '--vault',
      this.opts.vault,
      ...(this.opts.extraArgs ?? []),
      '--http',
      ...(this.opts.obsidianExe ? ['--obsidian-exe', this.opts.obsidianExe] : []),
    ];
    const child = this.spawnImpl(this.opts.scriptPath, args);
    this.child = child;
    child.on('exit', () => {
      if (!this.stopped) this.opts.onExit();
    });
    // 轮询 discovery+ping：新内核要覆盖写 discovery 才可发现（旧文件陈旧也算未就绪）
    // 30s（2026-11-06）：大索引库（主库 1.56GB）冷开 node 起进程+开库 >10s,
// 10s 探活必超时 → 客户端整个 start 失败。UI 已不阻塞(defer),这里等就等。
    const deadline = Date.now() + (this.opts.probeTimeoutMs ?? 30_000);
    while (Date.now() < deadline) {
      if (this.stopped) throw new Error('kernel transport disposed during start');
      if (await this.probeOnce()) {
        this.openEvents();
        return;
      }
      await sleep(150);
    }
    throw new Error('kernel did not come up (discovery/ping timeout)');
  }

  /** 停机：断 SSE + 优雅 /shutdown + kill 兜底（R1b 保留 kill 语义）。 */
  async stop(): Promise<void> {
    this.stopped = true;
    try {
      this.eventCtl?.abort();
    } catch {
      /* 已断 */
    }
    if (this.token) {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 3_000);
        await this.f(`http://127.0.0.1:${this.port}/shutdown`, {
          method: 'POST',
          headers: { 'x-kernel-token': this.token },
          signal: ctl.signal,
        });
        clearTimeout(t);
      } catch {
        /* best effort */
      }
    }
    try {
      this.child?.kill();
    } catch {
      /* 已死 */
    }
    this.child = null;
  }

  /** 常驻模式断连（R2a）：只断 SSE，不杀进程不 shutdown——孤儿由空闲自退兜底。 */
  disconnect(): void {
    this.stopped = true;
    try {
      this.eventCtl?.abort();
    } catch {
      /* 已断 */
    }
    this.child = null;
  }

  // ------------------------------------------------------------------
  // RPC
  // ------------------------------------------------------------------

  async call<T = unknown>(
    op: string,
    extra: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<T> {
    if (!this.token) throw new Error('kernel transport not started');
    const timeout = timeoutMs ?? OP_TIMEOUT_MS[op] ?? 60_000;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await this.f(`http://127.0.0.1:${this.port}/api/${encodeURIComponent(op)}`, {
        method: 'POST',
        headers: { 'x-kernel-token': this.token, 'content-type': 'application/json' },
        body: JSON.stringify(extra),
        signal: ctl.signal,
      });
      const body = (await res.json()) as { ok: boolean; data?: unknown; error?: string };
      if (!body.ok) throw new Error(String(body.error ?? `kernel ${op} failed`));
      return body.data as T;
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw new Error(`kernel call timeout: ${op}`);
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  // ------------------------------------------------------------------
  // 内部：探活 / 事件流
  // ------------------------------------------------------------------

  private normVault(p: string): string {
    // Windows 下同一个库的路径两侧可能一边反斜杠、一边正斜杠；只 trim 尾部分隔符
    // 会让 Tine 传入的 `E:/...` 与 md-editor discovery 里的 `E:\...` 对不上，
    // 进而误判「内核活着但不可达」而拒绝复用。
    return p.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
  }

  /** 读 discovery → /ping（1.5s 超时）；成功则记住 port/token。 */
  private async probeOnce(): Promise<boolean> {
    const d = this.io.read(this.opts.dbPath);
    if (!d || d.proto !== 2 || !d.port || !d.token) {
      // 诊断留痕（2026-11-06 stdio 困局）：discovery 缺失/坏值。首次启动本来
      // 就没有 discovery，走 debug 不进 warn（避免控制台刷「错误」）。
      if ((this.probeLogs = (this.probeLogs ?? 0) + 1) <= 3) {
        console.debug(`[http-transport] probe: discovery missing/bad (attempt ${this.probeLogs})`);
      }
      return false;
    }
    // 已显式停机（托盘退出/停用）的 discovery 不能再复用：否则「内核无法关闭」。
    if (d.stopping === true) {
      if ((this.probeLogs = (this.probeLogs ?? 0) + 1) <= 3) {
        console.debug(`[http-transport] probe: discovery stopping (port ${d.port})`);
      }
      return false;
    }
    // 同一份已探活失败的 discovery 直接跳过：旧 daemon 已死，ping 它只会每次
    // 白等 1.5s 超时（用户实测启动期连刷两条 ping throw/AbortError）。
    // 新 daemon 覆盖 discovery 时 token/pid 必然变化，届时自动恢复探测。
    const discKey = `${d.port}/${d.token}`;
    if (discKey === this.failedDiscKey) return false;
    if (d.vault && this.opts.vault && this.normVault(d.vault) !== this.normVault(this.opts.vault)) {
      if ((this.probeLogs = (this.probeLogs ?? 0) + 1) <= 3) {
        console.warn(`[http-transport] probe: vault mismatch disc=${d.vault} opts=${this.opts.vault}`);
      }
      this.failedDiscKey = discKey;
      return false;
    }
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1_500);
    try {
      const res = await this.f(`http://127.0.0.1:${d.port}/ping`, {
        headers: { 'x-kernel-token': d.token },
        signal: ctl.signal,
      });
      if (!res.ok) {
        if ((this.probeLogs = (this.probeLogs ?? 0) + 1) <= 3) {
          console.warn(`[http-transport] probe: ping ${res.status} (port ${d.port})`);
        }
        this.failedDiscKey = discKey;
        return false;
      }
      const info = (await res.json()) as { proto?: number };
      if (info.proto !== 2) {
        if ((this.probeLogs = (this.probeLogs ?? 0) + 1) <= 3) {
          console.warn(`[http-transport] probe: proto mismatch ${info.proto}`);
        }
        this.failedDiscKey = discKey;
        return false;
      }
      this.probeLogs = 0;
      this.failedDiscKey = null;
      this.port = d.port;
      this.token = d.token;
      return true;
    } catch (e) {
      this.failedDiscKey = discKey;
      // 主动 1.5s 超时（AbortError）是「旧 daemon 已死」的正常竞态结果，走
      // debug；真正的网络异常仍以 warn 留痕（≤3 条）。
      const aborted = (e as Error)?.name === 'AbortError';
      if ((this.probeLogs = (this.probeLogs ?? 0) + 1) <= 3) {
        const text = aborted
          ? `[http-transport] probe: reuse ping timeout (port ${d.port}) — stale daemon, falling through to spawn`
          : `[http-transport] probe: ping throw (port ${d.port}): ${String(e).slice(0, 120)}`;
        (aborted ? console.debug : console.warn)(text);
      }
      return false;
    } finally {
      clearTimeout(t);
    }
  }

  /** 开 SSE 事件流（单流；断开 → onExit 一次，重启退避在上层）。 */
  private openEvents(): void {
    void this.eventLoop();
  }

  private async eventLoop(): Promise<void> {
    const ctl = new AbortController();
    this.eventCtl = ctl;
    try {
      const res = await this.f(`http://127.0.0.1:${this.port}/events`, {
        headers: { 'x-kernel-token': this.token },
        signal: ctl.signal,
      });
      if (!res.ok || !res.body) throw new Error(`events ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            try {
              this.opts.onEvent(JSON.parse(payload) as KernelEvent);
            } catch {
              /* 坏帧跳过 */
            }
          }
        }
      }
    } catch {
      /* 流断（含 abort） */
    }
    if (!this.stopped) this.opts.onExit();
  }
}
