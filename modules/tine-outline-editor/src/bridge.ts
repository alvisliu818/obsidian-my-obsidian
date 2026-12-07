/**
 * The Obsidian side of the embedded Tine runtime's RPC.
 *
 * Tine keeps the whole graph in its own WASM core inside the iframe; this
 * bridge only gives it the vault (one snapshot to open the graph) and applies
 * the resulting page writes/deletes. That keeps block parsing, serialization,
 * references, backlinks, queries and search exactly as upstream Tine computes
 * them, while the bytes on disk stay Obsidian's files.
 */
import type { App, TFile } from "obsidian";
import { normalizePath, TFile as TFileClass } from "obsidian";
import { mergeProperties, pageTextForTine, splitFrontmatter } from "./properties";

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
  /** Whether frontmatter and page properties are kept in sync (default yes). */
  syncProperties?: () => boolean;
}

/** The host half of `links.*`: the view closes over its own leaf and plugin. */
export interface BridgeLinkHost {
  index(): Promise<unknown>;
  open(name: string, newTab: boolean): Promise<unknown>;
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

/** Read every Markdown file once, in path order, for the Tine graph open. */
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
      try {
        const text = await app.vault.cachedRead(file);
        entries[index] = {
          path: file.path,
          text,
          time: Math.floor(file.stat.mtime / 1000),
        };
      } catch {
        entries[index] = { path: file.path, text: "", time: Math.floor(file.stat.mtime / 1000) };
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
  private readonly times = new Map<string, number>();
  private readonly frontmatter = new Map<string, string>();
  private readonly lastOwnWrite = new Map<string, number>();
  private disposed = false;
  private snapshotPromise: Promise<SnapshotEntry[]> | null = null;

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
    this.hostWindow.addEventListener("message", this.onMessage);
  }

  dispose(): void {
    this.disposed = true;
    this.hostWindow.removeEventListener("message", this.onMessage);
  }

  private readonly onMessage = (event: MessageEvent): void => {
    if (this.disposed) return;
    if (event.source !== this.frame.contentWindow) return;
    if (event.origin !== this.origin) return;
    const data = event.data as RpcRequest | null;
    if (!data || data.__tineOutline !== "request") return;
    if (data.session !== this.session || data.token !== this.token) return;
    if (typeof data.id !== "number") return;
    void this.dispatch(data);
  };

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

  private async dispatch(request: RpcRequest): Promise<void> {
    try {
      const result = await this.run(request.method, request.payload);
      this.reply(request.id, true, result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as { code?: string })?.code ?? "host-error";
      if (this.onError && code !== "conflict" && code !== "stale") this.onError(message);
      this.reply(request.id, false, { code, message });
    }
  }

  private async run(method: string, payload: unknown): Promise<unknown> {
    switch (method) {
      case "graph.snapshot":
        return this.snapshot();
      case "file.write":
        return this.writeFile(payload as { path: string; text: string | null });
      case "file.delete":
        return this.deleteFile(payload as { path: string });
      case "asset.read":
        return this.readAsset(payload as { path: string });
      case "asset.write":
        return this.writeAsset(payload as { path: string; base64: string });
      case "open.external":
        return this.openExternal(payload as { url: string });
      case "open.link":
        return this.openLink(payload as { linktext: string });
      case "links.index":
        return this.linkIndex();
      case "links.open":
        return this.openTreeLink(payload as { name: string; newTab?: boolean });
      case "ping":
        return "pong";
      default:
        throw Object.assign(new Error(`Unknown host method ${method}`), { code: "unknown-method" });
    }
  }

  private async snapshot(): Promise<{ paths: string[]; texts: string[]; times: Record<string, number>; root: string }> {
    this.snapshotPromise ??= readVaultSnapshot(this.app);
    const entries = await this.snapshotPromise;
    const times: Record<string, number> = {};
    for (const entry of entries) {
      const parts = splitFrontmatter(entry.text);
      if (parts.raw) this.frontmatter.set(entry.path, parts.raw);
      // Tine has no YAML: show the header as its own `key:: value` page
      // properties, so the note's properties are visible and editable there.
      entry.text = this.syncProperties() ? pageTextForTine(parts.raw, parts.body) : parts.body;
      times[entry.path] = entry.time;
      this.times.set(entry.path, entry.time);
    }
    return {
      paths: entries.map((entry) => entry.path),
      texts: entries.map((entry) => entry.text),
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

  private async writeFile(payload: { path: string; text: string | null }): Promise<{ path: string; time: number } | null> {
    const path = validRelative(payload.path);
    if (!path) throw Object.assign(new Error("Invalid vault path"), { code: "invalid-path" });
    if (payload.text === null) return this.deleteFile({ path });
    if (typeof payload.text !== "string") {
      throw Object.assign(new Error("Invalid page text"), { code: "invalid-text" });
    }
    // Fold the page properties Tine shows back into the YAML header.
    const original = this.frontmatter.get(path) ?? "";
    let text: string;
    if (this.syncProperties()) {
      const merged = mergeProperties(original, payload.text);
      text = merged.header ? `${merged.header}\n${merged.body}` : merged.body;
      this.frontmatter.set(path, merged.header);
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

    if (existing) {
      await this.app.vault.modify(existing as TFile, text);
    } else {
      const folder = path.split("/").slice(0, -1).join("/");
      if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
        await this.app.vault.createFolder(folder).catch(() => undefined);
      }
      await this.app.vault.create(path, text);
    }
    this.lastOwnWrite.set(path, Date.now());
    const time = (await this.currentTime(path)) ?? Math.floor(Date.now() / 1000);
    this.times.set(path, time);
    if (!existing) this.invalidateLinks();
    return { path, time };
  }

  private async deleteFile(payload: { path: string }): Promise<{ path: string; time: number }> {
    const path = validRelative(payload.path);
    if (!path) throw Object.assign(new Error("Invalid vault path"), { code: "invalid-path" });
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFileClass) await this.app.vault.delete(existing, true);
    this.times.delete(path);
    this.frontmatter.delete(path);
    this.lastOwnWrite.set(path, Date.now());
    this.invalidateLinks();
    return { path, time: Math.floor(Date.now() / 1000) };
  }

  /** Tine changed the vault: rebuild link targets on the next request. */
  private invalidateLinks(): void {
    this.links?.invalidate?.();
    this.notify("links.changed");
  }

  private async readAsset(payload: { path: string }): Promise<{ path: string; base64: string }> {
    const requested = validRelative(payload.path);
    if (!requested) throw Object.assign(new Error("Invalid asset path"), { code: "invalid-path" });
    const candidates = requested.startsWith("assets/") ? [requested] : [`assets/${requested}`, requested];
    for (const candidate of candidates) {
      const file = this.app.vault.getAbstractFileByPath(candidate);
      if (!(file instanceof TFileClass)) continue;
      if (file.stat.size > MAX_ASSET_BYTES) {
        throw Object.assign(new Error("Asset is too large"), { code: "asset-too-large" });
      }
      const bytes = await this.app.vault.readBinary(file);
      return { path: file.path, base64: toBase64(bytes) };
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
    await this.app.workspace.openLinkText(linktext, "", true);
  }

  // ------------------------------------------------- `[[...]]` tree links

  /** The vault changed outside Tine: tell the iframe its link index is stale. */
  notifyLinksChanged(): void {
    this.notify("links.changed");
  }

  private async linkIndex(): Promise<unknown> {
    if (!this.links) return { entries: [], truncated: false };
    return this.links.index();
  }

  private async openTreeLink(payload: { name: string; newTab?: boolean }): Promise<unknown> {
    const name = String(payload?.name ?? "");
    if (!name) return { opened: false, reason: "empty" };
    if (!this.links) return { opened: false, reason: "host-missing" };
    return this.links.open(name, payload?.newTab === true);
  }
}
