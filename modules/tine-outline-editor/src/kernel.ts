/**
 * Rust 内核客户端（第一版，最小面）。
 *
 * 协议是这个进程自己的 stdout/stdin 一行一个 JSON：写一行 op，读一行结果。
 * 只用于「自检」这条路——真正的图数据切换要等 load-probe 在 rust 模式下跑通。
 *
 * 进程用 `window.require` 拿 child_process：主 bundle 是 browser 平台，直接
 * import node 内建会被打包器处理掉（unified-search 那边同款先例）。
 */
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

export class TineKernel {
  private child: ChildLike | null = null;
  private pending: Array<(line: string) => void> = [];
  private listeners = new Set<(event: Record<string, unknown>) => void>();
  private buffer = "";
  private stderrTail = "";
  private lastError = "";

  constructor(private readonly binaryPath: string) {}

  start(): boolean {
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

  call(op: string, args: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<KernelReply> {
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

  stop(): void {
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
}
