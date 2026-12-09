/**
 * One local static server for the embedded Tine runtime.
 *
 * Obsidian's renderer cannot load module scripts and WASM from a `data:` or
 * `app://` iframe entry, so the built Tine frontend is served from a
 * loopback-only HTTP origin. The server reads only inside `assetRoot`; RPC
 * messages are separately authenticated by the per-session token in
 * `bridge.ts`.
 */
import * as http from "node:http";
import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".wav": "audio/wav",
  ".pdf": "application/pdf",
  ".map": "application/json; charset=utf-8",
};

let server: http.Server | null = null;
let rootDir = "";
let port = 0;
const token = randomBytes(24).toString("hex");

export function serverToken(): string {
  return token;
}

export function serverPort(): number {
  return port;
}

function insideRoot(candidate: string): boolean {
  const relative = path.relative(rootDir, candidate);
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export async function ensureStaticServer(assetRoot: string): Promise<number> {
  if (server && rootDir === assetRoot) return port;
  await stopStaticServer();
  rootDir = assetRoot;
  server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = decodeURIComponent(url.pathname);
      const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      let filePath = path.resolve(rootDir, relativePath);
      if (!insideRoot(filePath) && filePath !== path.resolve(rootDir, "index.html")) {
        res.writeHead(403).end("forbidden");
        return;
      }
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        // Single-entry SPA: unknown paths fall back to the shell.
        filePath = path.join(rootDir, "index.html");
        if (!fs.existsSync(filePath)) {
          res.writeHead(404).end("Tine frontend is not built");
          return;
        }
      }
      const stat = fs.statSync(filePath);
      // The shell must be revalidated (it points at new hashed assets), but
      // every other file is content-addressed and can stay in Chromium's cache.
      // Tine is often opened/closed within one Obsidian session; without this,
      // every cold iframe refetched the ~10MB bundle from this loopback server.
      const immutable = !filePath.toLowerCase().endsWith(".html");
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": stat.size,
        "Cache-Control": immutable
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      });
      fs.createReadStream(filePath).pipe(res);
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", () => {
      server!.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as { port: number }).port;
  return port;
}

export async function stopStaticServer(): Promise<void> {
  const current = server;
  server = null;
  port = 0;
  if (!current) return;
  await new Promise<void>((resolve) => current.close(() => resolve()));
}
