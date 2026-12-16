/**
 * 常驻索引内核客户端。
 *
 * Tine 的全部 RPC 都走 `tine-kernel.exe --index` 的 HTTP 面：读 discovery →
 * `/api/tine.*` → SSE page-mail。不再 spawn `--stdio` 子进程，也不再保留
 * 任何 Node/stdio 回落。
 */
import type { App } from "obsidian";
import { HttpTransport } from "../../unified-search/src/daemon/httpTransport";
import { kernelDbPath } from "../../shared/kernelPaths";

export interface KernelReply {
  ok: boolean;
  [key: string]: unknown;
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
    return kernelDbPath(base, md?.sqliteDbDir, app.vault.getName?.());
  } catch {
    return null;
  }
}

export interface TineKernelOptions {
  /** 索引库绝对路径；常驻内核必须与索引共用这个库。 */
  dbPath?: string | null;
  /** vault 根（discovery vault 匹配 + spawn --vault）。 */
  vault?: string | null;
  /** 桌面端：带上 `--tray`，内核挂托盘菜单与全局热键（Ctrl+Alt+L / K）。 */
  tray?: boolean;
}

export class TineKernel {
  private http: HttpTransport | null = null;
  private listeners = new Set<(event: Record<string, unknown>) => void>();
  private lastError = "";

  constructor(
    private readonly binaryPath: string,
    private readonly opts: TineKernelOptions = {},
  ) {}

  async start(): Promise<boolean> {
    if (!this.opts.dbPath || !this.opts.vault) {
      throw new Error("Tine 常驻内核需要索引库路径与 vault（不再支持 stdio 回落）");
    }
    // `HttpTransport` serializes starts per database across plugin bundles.
    // A sibling module can still hold the spawn lock through startup; retry
    // instead of surfacing "another starter holds the kernel spawn lock" to
    // the first Tine open (which would then have to boot the kernel again).
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.startHttp();
        return true;
      } catch (error) {
        lastError = error;
        const alreadyRunning = (error as { name?: string })?.name === "KernelAlreadyRunningError";
        if (!alreadyRunning || attempt === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
    throw lastError;
  }

  private async startHttp(): Promise<void> {
    const http = new HttpTransport({
      dbPath: this.opts.dbPath!,
      scriptPath: this.binaryPath,
      vault: this.opts.vault!,
      extraArgs: ['--idle-exit-ms', '600000', ...(this.opts.tray ? ['--tray'] : [])],
      onEvent: (event) => this.onKernelEvent(event as Record<string, unknown>),
      onExit: () => {
        if (this.http === http) this.http = null;
      },
      resident: true,
    });
    try {
      await http.start();
      this.http = http;
    } catch (error) {
      // 这次 start 自己 spawn 的内核（探活超时）必须先收掉，避免留下孤儿进程。
      const ownedChild = Boolean((http as unknown as { child?: unknown }).child);
      http.disconnect();
      if (ownedChild) await http.stop().catch(() => {});
      throw error;
    }
  }

  private onKernelEvent(event: Record<string, unknown>): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  /** PageHost 的 page-mail（以及将来其他内核事件）走这里，不进请求队列。 */
  onEvent(callback: (event: Record<string, unknown>) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  async call(op: string, args: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<KernelReply> {
    if (!this.http) return { ok: false, error: this.lastError || "内核未启动" };
    try {
      const data = await this.http.call<Record<string, unknown>>(`tine.${op}`, args, timeoutMs);
      return data && typeof data === 'object' ? (data as KernelReply) : { ok: false, error: `${op} 无回包` };
    } catch (error) {
      this.lastError = String((error as Error)?.message ?? error);
      return { ok: false, error: this.lastError };
    }
  }

  get stderr(): string {
    return this.lastError;
  }

  /** 视图/插件卸载：只断 SSE，不杀共享索引内核。 */
  stop(): void {
    const http = this.http;
    this.http = null;
    http?.disconnect();
  }

  /** 用户显式「关闭内核和 Obsidian」：HTTP 模式也发 /shutdown。 */
  async shutdown(): Promise<void> {
    const http = this.http;
    this.http = null;
    if (http) await http.stop().catch(() => {});
  }
}
