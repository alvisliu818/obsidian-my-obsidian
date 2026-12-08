/**
 * Rust 内核客户端。
 *
 * 默认走**常驻索引内核的 HTTP 面**（`tine-kernel.exe --index` 同一个进程里
 * 同时持有 Tine PageHost）：读 discovery → `/api/tine.*` → SSE page-mail。
 * 没有索引内核/HTTP 没起来时才回落旧的 `--stdio` 子进程。
 *
 * 进程用 `window.require` 拿 child_process：主 bundle 是 browser 平台，直接
 * import node 内建会被打包器处理掉（unified-search 那边同款先例）。
 */
import type { App } from "obsidian";
import { HttpTransport, KernelAlreadyRunningError } from "../../unified-search/src/daemon/httpTransport";
import { kernelDbPath } from "../../shared/kernelPaths";

export interface KernelReply {
  ok: boolean;
  [key: string]: unknown;
}

type RequireFn = (module: string) => unknown;

interface ChildLike {
  stdout: { on(event: "data", cb: (chunk: Buffer | string) => void): void } | null;
  stderr: { on(event: "data", cb: (chunk: Buffer | string) => void): void } | null;
  stdin: { write(data: string): void; end(): void } | null;
  on(event: "exit", cb: (code: number | null) => void): void;
  on(event: "error", cb: (error: Error) => void): void;
  kill(): void;
}

/** 宿主 data.json 里 md-editor 的 sqliteDbDir；Tine 和索引内核用同一个库。 */
export function resolveTineIndexDb(app: App): string | null {
  try {
    const base = (app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "";
    if (!base) return null;
    const host = (
      app as unknown as {
        plugins?: {
          plugins?: Record<string, { settings?: { modules?: Record<string, { data?: unknown }> } }>;
        };
      }
    ).plugins?.plugins?.['obsidian-my-obsidian'];
    const md = host?.settings?.modules?.['md-editor']?.data as { sqliteDbDir?: unknown } | undefined;
    return kernelDbPath(base, md?.sqliteDbDir);
  } catch {
    return null;
  }
}

export interface TineKernelOptions {
  /** 索引库绝对路径；有它才尝试 HTTP 常驻内核。 */
  dbPath?: string | null;
  /** vault 根（discovery vault 匹配 + spawn --vault）。 */
  vault?: string | null;
}

export class TineKernel {
  private child: ChildLike | null = null;
  private http: HttpTransport | null = null;
  private pending: Array<(line: string) => void> = [];
  private listeners = new Set<(event: Record<string, unknown>) => void>();
  private buffer = "";
  private stderrTail = "";
  private lastError = "";

  constructor(
    private readonly binaryPath: string,
    private readonly opts: TineKernelOptions = {},
  ) {}

  async start(): Promise<boolean> {
    if (this.opts.dbPath && this.opts.vault) {
      try {
        if (await this.startHttp()) return true;
      } catch (error) {
        if (error instanceof KernelAlreadyRunningError) throw error;
        this.lastError = `HTTP 内核启动失败：${String((error as Error)?.message ?? error)}`;
      }
    }
    return this.startStdio();
  }

  private async startHttp(): Promise<boolean> {
    const dbPath = this.opts.dbPath!;
    const vault = this.opts.vault!;
    const http = new HttpTransport({
      dbPath,
      scriptPath: this.binaryPath,
      engine: 'rust',
      vault,
      extraArgs: ['--idle-exit-ms', '600000'],
      findNode: async () => null,
      onEvent: (event) => this.onKernelEvent(event as Record<string, unknown>),
      onExit: () => {
        if (this.http === http) this.http = null;
      },
      resident: true,
    });
    try {
      await http.start();
      this.http = http;
      this.pending.splice(0).forEach((resolve) => resolve(""));
      return true;
    } catch (error) {
      // 这次 start 自己 spawn 的内核（探活超时）必须先收掉，否则回落 stdio
      // 会同时留下两个内核——正是 2026-12-08 双内核事故的形状。
      const ownedChild = Boolean((http as unknown as { child?: unknown }).child);
      http.disconnect();
      if (ownedChild) await http.stop().catch(() => {});
      throw error;
    }
  }

  private startStdio(): boolean {
    const requireFn = (window as unknown as { require?: RequireFn }).require;
    const cp = requireFn?.("child_process") as
      | { spawn: (file: string, args: string[], opts: object) => ChildLike }
      | undefined;
    if (!cp?.spawn) throw new Error("child_process 不可用");
    const parentPid = (globalThis as { process?: { pid?: number } }).process?.pid ?? 0;
    const inheritedEnv = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const child = cp.spawn(this.binaryPath, ["--stdio", "--tray"], {
      windowsHide: true,
      env: { ...inheritedEnv, TINE_PARENT_PID: String(parentPid) },
    });
    this.child = child;
    this.http = null;
    child.stdout?.on("data", (chunk) => this.onData(chunk));
    child.stderr?.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + String(chunk)).slice(-400);
    });
    child.on("exit", () => {
      this.child = null;
      this.pending.splice(0).forEach((resolve) => resolve(""));
    });
    // spawn 的失败是异步 error 事件（ENOENT/EACCES），不监听就会「无异常无日志」
    // 地静默失败——2026-12-08 自检里踩到的就是这个。
    child.on("error", (error) => {
      this.lastError = `spawn 失败：${error?.message ?? String(error)}`;
      this.child = null;
      this.pending.splice(0).forEach((resolve) => resolve(""));
    });
    return true;
  }

  private onKernelEvent(event: Record<string, unknown>): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  private onData(chunk: Buffer | string): void {
    this.buffer += String(chunk);
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) {
        // host 的 page-mail 事件和请求回包共用 stdout：事件行不是任何请求的
        // 回包，先分发给监听者，绝不能 shift 掉等待中的请求。
        let event: Record<string, unknown> | null = null;
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (typeof parsed.event === "string") event = parsed;
        } catch {
          /* 不是 JSON 就按回包走，让调用方拿到明确错误 */
        }
        if (event) {
          for (const listener of [...this.listeners]) listener(event);
        } else {
          const resolve = this.pending.shift();
          resolve?.(line);
        }
      }
      index = this.buffer.indexOf("\n");
    }
  }

  /** PageHost 的 page-mail（以及将来其他内核事件）走这里，不进请求队列。 */
  onEvent(callback: (event: Record<string, unknown>) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  async call(op: string, args: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<KernelReply> {
    if (this.http) {
      try {
        const data = await this.http.call<Record<string, unknown>>(`tine.${op}`, args);
        return data && typeof data === 'object' ? (data as KernelReply) : { ok: false, error: `${op} 无回包` };
      } catch (error) {
        return { ok: false, error: String((error as Error)?.message ?? error) };
      }
    }
    const child = this.child;
    if (!child?.stdin) return Promise.reject(new Error(this.lastError || "内核未启动"));
    return new Promise<KernelReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.pending.indexOf(handler);
        if (index >= 0) this.pending.splice(index, 1);
        reject(new Error(`内核无响应：${op}`));
      }, timeoutMs);
      const handler = (line: string): void => {
        clearTimeout(timer);
        if (!line) {
          reject(new Error("内核进程已退出"));
          return;
        }
        try {
          resolve(JSON.parse(line) as KernelReply);
        } catch (error) {
          reject(new Error(`内核回包不是 JSON：${String(error)}`));
        }
      };
      this.pending.push(handler);
      const stdin = child.stdin;
      if (!stdin) return Promise.reject(new Error("内核 stdin 不可用"));
      stdin.write(`${JSON.stringify({ op, ...args })}\n`);
    });
  }

  get stderr(): string {
    return this.stderrTail || this.lastError;
  }

  /** 视图/插件卸载：HTTP 模式只断 SSE，不杀共享索引内核；stdio 模式杀子进程。 */
  stop(): void {
    const http = this.http;
    this.http = null;
    if (http) {
      http.disconnect();
      return;
    }
    const child = this.child;
    this.child = null;
    this.pending.splice(0).forEach((resolve) => resolve(""));
    try {
      child?.stdin?.end();
      child?.kill();
    } catch {
      /* 已退 */
    }
  }

  /** 用户显式「关闭内核和 Obsidian」：HTTP 模式也发 /shutdown。 */
  async shutdown(): Promise<void> {
    const http = this.http;
    this.http = null;
    if (http) {
      await http.stop().catch(() => {});
      return;
    }
    this.stop();
  }
}
