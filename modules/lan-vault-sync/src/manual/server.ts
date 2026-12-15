/**
 * Desktop-only LAN sync HTTP server.
 *
 * Protocol (JSON, auth header `x-lansync-token`):
 *   GET  /api/lan-sync/ping
 *   GET  /api/lan-sync/revision?rootId=...
 *   GET  /api/lan-sync/list?rootId=...
 *   GET  /api/lan-sync/read?rootId=&path=[&offset=&length=]
 *   POST /api/lan-sync/write {rootId,path,data,mtimeMs[,offset,total]}
 *   GET  /api/lan-sync/upload-status?rootId=&path=&total=&mtimeMs=
 *   POST /api/lan-sync/delete {rootId,path}
 *
 * The mobile app never constructs this class. Its node:* imports are
 * resolved to the mobile stub at build time, and `start()` is guarded by the
 * desktop host.
 */

import * as fs from "node:fs";
import * as http from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { decryptLanJsonText, encryptLanPayload, LAN_SYNC_ENC_HEADER } from "./crypto";
import { isInternalRel, normalizeVaultRel } from "./paths";

const CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_BODY_BYTES = 96 * 1024 * 1024;
const MAX_SCAN_FILES = 50_000;

export interface LanServerShare {
  id: string;
  name: string;
  /** Absolute OS path. */
  absPath: string;
}

export interface LanSyncServerOptions {
  port: number;
  token: string;
  getShares: () => LanServerShare[];
  /** 删除前把文件收进插件回收站；返回 false/抛错时拒绝删除，不再直接 unlink。 */
  trash?: (absPath: string, rel: string) => Promise<boolean>;
  log?: (message: string) => void;
}

interface FileFact {
  size: number;
  mtimeMs: number;
}

export class LanSyncServer {
  private server: Server | null = null;
  private listeningPort = 0;
  private readonly options: LanSyncServerOptions;
  /** Cheap change detector for live sync; invalidated as soon as we write. */
  private readonly revisionCache = new Map<
    string,
    { at: number; revision: string; updatedAt: number; files: number }
  >();

  constructor(options: LanSyncServerOptions) {
    this.options = options;
  }

  isRunning(): boolean {
    return this.server !== null;
  }

  getPort(): number {
    return this.listeningPort;
  }

  getAddresses(): string[] {
    const addresses: string[] = [];
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      for (const entry of entries ?? []) {
        if ((entry.family !== "IPv4" && (entry.family as unknown as number) !== 4) || entry.internal) {
          continue;
        }
        addresses.push(entry.address);
      }
    }
    return Array.from(new Set(addresses));
  }

  async start(): Promise<void> {
    this.stop();
    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch((error) => {
        this.respond(res, 500, { error: errorMessage(error) });
      });
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.removeListener("listening", onListening);
        try {
          server.close();
        } catch {
          // Ignore close races.
        }
        reject(new Error(`端口 ${this.options.port} 监听失败: ${error.message}`));
      };
      const onListening = (): void => {
        server.removeListener("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.options.port, "0.0.0.0");
    });
    this.server = server;
    const address = server.address();
    this.listeningPort =
      address && typeof address === "object" ? address.port : this.options.port;
    this.options.log?.(`LAN sync server listening on 0.0.0.0:${this.listeningPort}`);
  }

  stop(): void {
    if (this.server) {
      try {
        this.server.close();
        (
          this.server as Server & { closeAllConnections?: () => void }
        ).closeAllConnections?.();
      } catch {
        // Ignore close races.
      }
      this.server = null;
    }
    this.listeningPort = 0;
    this.revisionCache.clear();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawUrl = String(req.url ?? "");
    const pathname = rawUrl.split("?")[0] ?? "";
    const query = new URLSearchParams(rawUrl.split("?")[1] ?? "");

    if (req.method === "OPTIONS") {
      this.respond(res, 200, { ok: true });
      return;
    }

    const token = String(req.headers["x-lansync-token"] ?? "");
    if (!this.options.token || token !== this.options.token) {
      this.respond(res, 401, { error: "令牌不匹配" });
      return;
    }
    // A client that asks for encryption gets every response wrapped with the
    // token-derived AES-GCM key; old clients that omit the header stay on
    // plaintext JSON.
    const encrypted = String(req.headers[LAN_SYNC_ENC_HEADER] ?? "") === "1";
    if (encrypted) {
      (res as ServerResponse & { __lansyncEncSecret?: string }).__lansyncEncSecret =
        this.options.token;
    }
    const readJson = async (): Promise<Record<string, unknown>> => {
      const raw = (await readBody(req)).toString("utf8") || "{}";
      const text = encrypted ? await decryptLanJsonText(raw, this.options.token) : raw;
      const parsed = JSON.parse(text || "{}") as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    };

    if (pathname === "/api/lan-sync/ping" && req.method === "GET") {
      this.respond(res, 200, {
        device: "Obsidian",
        roots: this.options.getShares().map((share) => ({
          id: share.id,
          name: share.name,
          chunked: true,
        })),
      });
      return;
    }

    if (pathname === "/api/lan-sync/revision" && req.method === "GET") {
      const root = this.findRoot(query.get("rootId") ?? "");
      if (!root) {
        this.respond(res, 404, { error: "共享根不存在" });
        return;
      }
      const cached = this.revisionCache.get(root.id);
      if (cached && Date.now() - cached.at < 1_000) {
        this.respond(res, 200, {
          revision: cached.revision,
          updatedAt: cached.updatedAt,
          files: cached.files,
        });
        return;
      }
      const revision = await revisionOf(root.absPath);
      this.revisionCache.set(root.id, { at: Date.now(), ...revision });
      this.respond(res, 200, revision);
      return;
    }

    if (pathname === "/api/lan-sync/list" && req.method === "GET") {
      const root = this.findRoot(query.get("rootId") ?? "");
      if (!root) {
        this.respond(res, 404, { error: "共享根不存在" });
        return;
      }
      const files: Record<string, FileFact> = {};
      const state = { count: 0 };
      await walkFiles(root.absPath, "", files, state);
      this.respond(res, 200, {
        files,
        truncated: state.count >= MAX_SCAN_FILES,
      });
      return;
    }

    if (pathname === "/api/lan-sync/read" && req.method === "GET") {
      const root = this.findRoot(query.get("rootId") ?? "");
      const rel = query.get("path") ?? "";
      if (!root || !rel) {
        this.respond(res, 400, { error: "参数无效" });
        return;
      }
      let full: string;
      try {
        full = safeRealJoin(root.absPath, rel);
      } catch (error) {
        this.respond(res, 400, { error: errorMessage(error) });
        return;
      }
      try {
        const stat = fs.statSync(full);
        if (!stat.isFile()) {
          this.respond(res, 404, { error: "文件不存在" });
          return;
        }
        const hasOffset = query.has("offset");
        const offset = hasOffset
          ? Math.max(0, Math.min(Number(query.get("offset")) || 0, stat.size))
          : 0;
        const length = hasOffset
          ? Math.max(0, Math.min(Number(query.get("length")) || CHUNK_BYTES, stat.size - offset))
          : stat.size;
        let data: Buffer;
        if (hasOffset) {
          data = Buffer.alloc(length);
          const fd = fs.openSync(full, "r");
          let read = 0;
          try {
            while (read < length) {
              const count = fs.readSync(fd, data, read, length - read, offset + read);
              if (!count || count <= 0) break;
              read += count;
            }
          } finally {
            fs.closeSync(fd);
          }
          data = data.subarray(0, read);
        } else {
          data = await fs.promises.readFile(full);
        }
        const after = fs.statSync(full);
        this.respond(res, 200, {
          data: data.toString("base64"),
          size: data.length,
          total: after.size,
          offset,
          eof: offset + data.length >= after.size,
          mtimeMs: after.mtimeMs,
        });
      } catch (error) {
        this.respond(res, 500, { error: errorMessage(error) });
      }
      return;
    }

    if (pathname === "/api/lan-sync/write" && req.method === "POST") {
      try {
        const body = await readJson();
        const root = this.findRoot(String(body.rootId ?? ""));
        const rel = String(body.path ?? "");
        if (!root || !rel) {
          this.respond(res, 400, { error: "参数无效" });
          return;
        }
        this.revisionCache.delete(root.id);
        let full: string;
        try {
          full = safeRealJoin(root.absPath, rel);
        } catch (error) {
          this.respond(res, 400, { error: errorMessage(error) });
          return;
        }
        ensureParent(full);
        const mtimeMs = Number(body.mtimeMs) || 0;
        const data = Buffer.from(String(body.data ?? ""), "base64");
        const hasOffset = body.offset !== undefined && body.offset !== null;
        if (hasOffset) {
          const total = Number(body.total) || 0;
          if (!Number.isFinite(total) || total <= 0) {
            this.respond(res, 400, { error: "分片参数无效" });
            return;
          }
          const mtimeKey = Number.isFinite(mtimeMs) && mtimeMs > 0 ? Math.round(mtimeMs) : 0;
          const temp = `${full}.lansync-upload-${total}-${mtimeKey}`;
          let current = 0;
          try {
            current = fs.statSync(temp).size;
          } catch {
            current = 0;
          }
          const offset = Number(body.offset) || 0;
          if (offset !== current) {
            this.respond(res, 200, {
              ok: true,
              resync: true,
              offset: current,
              size: current,
              mtimeMs: 0,
              done: false,
            });
            return;
          }
          if (current === 0) fs.writeFileSync(temp, data);
          else fs.appendFileSync(temp, data);
          const after = current + data.length;
          if (after > total) {
            this.respond(res, 400, { error: "分片长度超出文件总大小" });
            return;
          }
          if (after < total) {
            this.respond(res, 200, {
              ok: true,
              offset: after,
              size: after,
              mtimeMs: 0,
              done: false,
            });
            return;
          }
          fs.renameSync(temp, full);
          if (mtimeMs > 0) {
            try {
              fs.utimesSync(full, new Date(mtimeMs), new Date(mtimeMs));
            } catch {
              // mtime is advisory.
            }
          }
          const stat = fs.statSync(full);
          this.respond(res, 200, {
            ok: true,
            done: true,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
          });
          return;
        }
        await fs.promises.writeFile(full, data);
        if (mtimeMs > 0) {
          try {
            fs.utimesSync(full, new Date(mtimeMs), new Date(mtimeMs));
          } catch {
            // mtime is advisory.
          }
        }
        const stat = fs.statSync(full);
        this.respond(res, 200, { ok: true, done: true, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch (error) {
        this.respond(res, 500, { error: errorMessage(error) });
      }
      return;
    }

    if (pathname === "/api/lan-sync/upload-status" && req.method === "GET") {
      const root = this.findRoot(query.get("rootId") ?? "");
      const rel = query.get("path") ?? "";
      if (!root || !rel) {
        this.respond(res, 400, { error: "参数无效" });
        return;
      }
      let full: string;
      try {
        full = safeRealJoin(root.absPath, rel);
      } catch (error) {
        this.respond(res, 400, { error: errorMessage(error) });
        return;
      }
      const total = Number(query.get("total")) || 0;
      const mtimeKey = Math.round(Number(query.get("mtimeMs")) || 0);
      let offset = 0;
      try {
        offset = fs.statSync(`${full}.lansync-upload-${total}-${mtimeKey}`).size;
      } catch {
        offset = 0;
      }
      this.respond(res, 200, { offset, total });
      return;
    }

    if (pathname === "/api/lan-sync/delete" && req.method === "POST") {
      try {
        const body = await readJson();
        const root = this.findRoot(String(body.rootId ?? ""));
        const rel = String(body.path ?? "");
        if (!root || !rel) {
          this.respond(res, 400, { error: "参数无效" });
          return;
        }
        this.revisionCache.delete(root.id);
        let full: string;
        try {
          full = safeRealJoin(root.absPath, rel);
        } catch (error) {
          this.respond(res, 400, { error: errorMessage(error) });
          return;
        }
        try {
          if (!fs.existsSync(full)) {
            this.respond(res, 200, { ok: true });
            return;
          }
          if (this.options.trash) {
            const archived = await this.options.trash(full, rel);
            if (!archived) throw new Error("移入回收站失败");
          } else {
            fs.unlinkSync(full);
          }
        } catch (error) {
          if (!this.options.trash && (error as NodeJS.ErrnoException).code === "ENOENT") {
            this.respond(res, 200, { ok: true });
            return;
          }
          throw error;
        }
        this.respond(res, 200, { ok: true });
      } catch (error) {
        this.respond(res, 500, { error: errorMessage(error) });
      }
      return;
    }

    this.respond(res, 404, { error: "未知端点" });
  }

  private findRoot(id: string): LanServerShare | null {
    return this.options.getShares().find((share) => share.id === id) ?? null;
  }

  private respond(res: ServerResponse, status: number, body: unknown): void {
    const secret = (res as ServerResponse & { __lansyncEncSecret?: string })
      .__lansyncEncSecret;
    if (secret) {
      void encryptLanPayload(body, secret).then(
        (payload) => this.writeJson(res, status, JSON.stringify(payload)),
        (error) => this.writeJson(res, 500, JSON.stringify({ error: errorMessage(error) })),
      );
      return;
    }
    this.writeJson(res, status, JSON.stringify(body));
  }

  private writeJson(res: ServerResponse, status: number, payload: string): void {
    if (res.writableEnded) return;
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(payload),
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": `Content-Type, x-lansync-token, ${LAN_SYNC_ENC_HEADER}`,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    res.end(payload);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function safeJoin(root: string, rel: string): string {
  const normalized = normalizeVaultRel(rel);
  if (!normalized) throw new Error("路径为空");
  const full = path.resolve(root, normalized);
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (full !== root && !full.startsWith(rootWithSep)) {
    throw new Error("路径越界");
  }
  return full;
}

/** Lexical safety is not enough: a symlink inside the share must not be able
 *  to read or write outside it. */
function safeRealJoin(root: string, rel: string): string {
  const full = safeJoin(root, rel);
  const realRoot = fs.realpathSync(root);
  let realFull: string;
  try {
    realFull = fs.realpathSync(full);
  } catch {
    let probe = path.dirname(full);
    while (!fs.existsSync(probe)) {
      const next = path.dirname(probe);
      if (next === probe) break;
      probe = next;
    }
    const realProbe = fs.realpathSync(probe);
    realFull = path.join(realProbe, path.relative(probe, full));
  }
  const rootWithSep = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
  if (realFull !== realRoot && !realFull.startsWith(rootWithSep)) {
    throw new Error("路径越过共享根");
  }
  return full;
}

function ensureParent(full: string): void {
  fs.mkdirSync(path.dirname(full), { recursive: true });
}

async function walkFiles(
  absDir: string,
  relDir: string,
  out: Record<string, FileFact>,
  state: { count: number },
): Promise<void> {
  if (state.count >= MAX_SCAN_FILES) return;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(absDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (state.count >= MAX_SCAN_FILES) return;
    if (entry.isSymbolicLink()) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (isInternalRel(rel)) continue;
    const abs = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(abs, rel, out, state);
    } else if (entry.isFile()) {
      try {
        const stat = await fs.promises.stat(abs);
        out[rel] = { size: stat.size, mtimeMs: stat.mtimeMs };
        state.count++;
      } catch {
        // A file disappearing during the scan is not fatal.
      }
    }
  }
}

async function revisionOf(root: string): Promise<{
  revision: string;
  updatedAt: number;
  files: number;
}> {
  let hash = 2166136261;
  let files = 0;
  let updatedAt = 0;
  const mix = (text: string): void => {
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  };
  const walk = async (absDir: string, relDir: string): Promise<void> => {
    if (files >= MAX_SCAN_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files >= MAX_SCAN_FILES) return;
      if (entry.isSymbolicLink()) continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (isInternalRel(rel)) continue;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs, rel);
      } else if (entry.isFile()) {
        try {
          const stat = await fs.promises.stat(abs);
          files++;
          if (stat.mtimeMs > updatedAt) updatedAt = stat.mtimeMs;
          mix(`${rel}\u0000${stat.size}\u0000${Math.round(stat.mtimeMs)}\n`);
        } catch {
          // A file disappearing while the revision is computed is fine.
        }
      }
    }
  };
  await walk(root, "");
  return {
    revision: `${files.toString(36)}-${(hash >>> 0).toString(36)}`,
    updatedAt,
    files,
  };
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** Resolve a vault-relative share root against the desktop vault path. */
export function resolveVaultSharePath(vaultBasePath: string, root: string): string {
  const normalized = normalizeVaultRel(root);
  const full = path.resolve(vaultBasePath, normalized);
  const base = path.resolve(vaultBasePath);
  const baseWithSep = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
  if (full !== base && !full.startsWith(baseWithSep)) {
    throw new Error("共享根越界");
  }
  return full;
}
