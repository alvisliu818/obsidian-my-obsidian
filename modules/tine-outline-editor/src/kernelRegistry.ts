/**
 * 内核访问的唯一入口。
 *
 * Tine 的 `Backend` 在原生里是 Rust 命令；在 Obsidian 里由插件持有常驻内核进程，
 * bridge 的 RPC 处理器通过这里拿到它。用注册表而不是构造参数，是为了让
 * bridge、视图、命令三处共享同一个进程，且不引入循环 import。
 */
import type { TineKernel } from "./kernel";

type Provider = () => Promise<TineKernel>;

let provider: Provider | null = null;
const eventListeners = new Set<(event: Record<string, unknown>) => void>();

export function setKernelProvider(next: Provider): void {
  provider = next;
}

/** 内核主动事件（PageHost 的 page-mail 等）。多个视图各自订阅。 */
export function onKernelEvent(callback: (event: Record<string, unknown>) => void): () => void {
  eventListeners.add(callback);
  return () => eventListeners.delete(callback);
}

export function emitKernelEvent(event: Record<string, unknown>): void {
  for (const listener of [...eventListeners]) listener(event);
}

export async function kernelCall(
  op: string,
  args: Record<string, unknown> = {},
  timeoutMs = 30_000,
): Promise<Record<string, unknown>> {
  if (!provider) throw new Error("内核未注册");
  const kernel = await provider();
  const reply = await kernel.call(op, args, timeoutMs);
  if (!reply.ok) throw new Error(String(reply.error ?? `${op} failed`));
  return reply as Record<string, unknown>;
}
