/**
 * postMessage transport between the embedded Tine runtime and the Obsidian
 * host. Requests are strictly request/response; the host may also push
 * `__tineOutline: "event"` frames for vault changes.
 */

const params = new URLSearchParams(window.location.search);
export const sessionId = params.get("session") ?? "";
const token = params.get("token") ?? "";
const parent = window.parent;

export interface HostError {
  code: string;
  message: string;
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
};

let seq = 0;
const pending = new Map<number, Pending>();
const listeners = new Set<(name: string, payload: unknown) => void>();

function settle(id: number, ok: boolean, value: unknown) {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  window.clearTimeout(entry.timer);
  if (ok) entry.resolve(value);
  else {
    const err = value as Partial<HostError> | undefined;
    const error = new Error(err?.message || "Tine host request failed");
    error.name = err?.code || "HostError";
    entry.reject(error);
  }
}

window.addEventListener("message", (event) => {
  if (event.source !== parent) return;
  const data = event.data as
    | { __tineOutline?: string; session?: string; id?: number; ok?: boolean; result?: unknown; error?: HostError }
    | null;
  if (!data || typeof data !== "object") return;
  if (data.__tineOutline === "reply") {
    if (data.session !== sessionId || typeof data.id !== "number") return;
    settle(data.id, data.ok === true, data.ok === true ? data.result : data.error);
    return;
  }
  if (data.__tineOutline === "event" && data.session === sessionId) {
    for (const listener of listeners) {
      listener(String((data as { name?: string }).name ?? ""), (data as { payload?: unknown }).payload);
    }
  }
});

/** Call one host method. Rejects with an Error carrying the host error code. */
export function rpc<T = unknown>(method: string, payload?: unknown, timeoutMs = 60_000): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Tine host did not answer ${method}`));
    }, timeoutMs);
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    parent.postMessage(
      { __tineOutline: "request", session: sessionId, token, id, method, payload },
      "*"
    );
  });
}

export function onHostEvent(listener: (name: string, payload: unknown) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
