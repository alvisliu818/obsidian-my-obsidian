/**
 * The ws library, loaded on first use. It needs Node.js, which only the
 * desktop app has, so it is not imported at the top of a module: that would
 * run its code on phones too, where it fails as the plugin loads.
 *
 * esbuild emits `import('ws')` as a Promise around the module namespace. For a
 * CommonJS build that namespace is `{ default: module.exports }`, while the
 * ESM wrapper (`ws/wrapper.mjs`) exposes the named exports directly. Normalise
 * both shapes here so callers can always use `WebSocketServer` / `WebSocket`.
 */
type WsModule = typeof import('ws');

let loaded: WsModule | null = null;
let loading: Promise<WsModule> | null = null;

function normalizeWs(mod: unknown): WsModule {
  const namespace = mod as Record<string, unknown> | null;
  const direct =
    namespace && typeof namespace.WebSocket === 'function' ? namespace : null;
  const fallback = namespace?.default as Record<string, unknown> | undefined;
  const resolved =
    direct ??
    (fallback && typeof fallback.WebSocket === 'function' ? fallback : null);

  if (!resolved) {
    throw new Error('ws Node.js entry is unavailable in this runtime');
  }
  return resolved as unknown as WsModule;
}

export function loadWs(): Promise<WsModule> {
  loading ??= import('ws').then(
    (ws) => (loaded = normalizeWs(ws)),
    (err: unknown) => {
      loading = null;
      throw err;
    },
  );
  return loading;
}

/** The library if loadWs already finished, else null. */
export function loadedWs(): WsModule | null {
  return loaded;
}
