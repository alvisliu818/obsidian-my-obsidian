/**
 * Standalone preview harness for the embedded Tine runtime.
 *
 * It serves the built frontend, embeds it in a same-origin host page that
 * answers the same RPC methods as the Obsidian bridge, and drives it with a
 * real Chromium (Edge) through Playwright. This validates the upstream app
 * boots, opens a vault-relative page by path, and that editing writes the
 * serialized Markdown back to the file.
 *
 * Usage: node tests/standalone-preview.mjs [--keep]
 */
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const here = path.dirname(fileURLToPath(import.meta.url));
const moduleRoot = path.resolve(here, "..");
const dist = path.join(moduleRoot, "..", "..", "..", "..", "tine", ".obsidian-build", "tine-outline-editor-web-dist");
const vault = path.join(os.tmpdir(), "tine-outline-preview-vault");
const artifactDir = path.join(here, "artifacts");
const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
};

const PAGE = `- Welcome to **Tine** in Obsidian
  id:: 11111111-1111-4111-8111-111111111111
  - A nested block with \`inline code\`
  - Another child with a [[Link]] and #tag
- Second top-level block
  - Child two
`;

const YAML_PAGE = `---
title: Frontmatter Note
tags:
  - alpha
  - beta
cssclass: wide
---
# A heading
- first block
- second block
`;

const frontmatterCache = new Map();
function splitFrontmatter(text) {
  if (!/^---[ \t]*\r?\n/.test(text)) return { header: "", body: text };
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { header: "", body: text };
  return { header: match[0], body: text.slice(match[0].length) };
}

async function seedVault() {
  await fsp.rm(vault, { recursive: true, force: true });
  await fsp.mkdir(path.join(vault, "pages"), { recursive: true });
  await fsp.mkdir(path.join(vault, "assets"), { recursive: true });
  await fsp.writeFile(path.join(vault, "Getting Started.md"), PAGE, "utf8");
  await fsp.writeFile(path.join(vault, "Frontmatter.md"), YAML_PAGE, "utf8");
  await fsp.writeFile(path.join(vault, "pages", "Other Note.md"), "- other\n", "utf8");
  await fsp.writeFile(path.join(vault, "assets", "dot.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><circle cx="4" cy="4" r="4" fill="red"/></svg>');
}

function readSnapshot() {
  const paths = [];
  const texts = [];
  const times = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        walk(full);
      } else if (/\.(md|markdown)$/i.test(entry.name)) {
        const rel = path.relative(vault, full).split(path.sep).join("/");
        const raw = fs.readFileSync(full, "utf8");
        const split = splitFrontmatter(raw);
        if (split.header) frontmatterCache.set(rel, split.header);
        paths.push(rel);
        texts.push(split.body);
        times[rel] = Math.floor(fs.statSync(full).mtimeMs / 1000);
      }
    }
  };
  walk(vault);
  return { paths, texts, times, root: vault };
}

async function handleRpc(method, payload) {
  if (method === "graph.snapshot") return readSnapshot();
  if (method === "file.write") {
    const target = path.resolve(vault, payload.path);
    if (!target.startsWith(vault)) throw Object.assign(new Error("bad path"), { code: "invalid-path" });
    if (payload.text === null) {
      await fsp.rm(target, { force: true });
      return { path: payload.path, time: 0 };
    }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const text = (frontmatterCache.get(payload.path) ?? "") + payload.text;
    await fsp.writeFile(target, text, "utf8");
    return { path: payload.path, time: Math.floor((await fsp.stat(target)).mtimeMs / 1000) };
  }
  if (method === "file.delete") {
    await fsp.rm(path.resolve(vault, payload.path), { force: true });
    return { path: payload.path, time: 0 };
  }
  if (method === "asset.read") {
    const file = path.resolve(vault, payload.path);
    const bytes = await fsp.readFile(file);
    return { path: payload.path, base64: bytes.toString("base64") };
  }
  if (method === "asset.write") {
    const file = path.resolve(vault, payload.path.startsWith("assets/") ? payload.path : `assets/${payload.path}`);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, Buffer.from(payload.base64, "base64"));
    return { path: payload.path };
  }
  if (method === "open.external") return null;
  if (method === "open.link") return null;
  throw Object.assign(new Error(`unknown ${method}`), { code: "unknown-method" });
}

function hostHtml(filePath) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#fff}iframe{border:0;width:100vw;height:100vh}</style></head>
<body><iframe id="frame"></iframe><script>
const filePath = ${JSON.stringify(filePath)};
const name = filePath.split("/").pop().replace(/\\.(md|markdown)$/i, "");
const frame = document.getElementById("frame");
frame.src = "/index.html?session=preview&token=preview&path=" + encodeURIComponent(filePath) + "&name=" + encodeURIComponent(name);
window.__errors = [];
window.addEventListener("error", (e) => window.__errors.push(String(e.message)));
window.addEventListener("unhandledrejection", (e) => window.__errors.push(String(e.reason)));
window.addEventListener("message", async (event) => {
  if (event.source !== frame.contentWindow) return;
  const data = event.data;
  if (!data || data.__tineOutline !== "request") return;
  let ok = true, result, error;
  try {
    const response = await fetch("/__rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: data.method, payload: data.payload }) });
    const body = await response.json();
    ok = body.ok; result = body.result; error = body.error;
  } catch (e) { ok = false; error = { code: "transport", message: String(e) }; }
  frame.contentWindow.postMessage({ __tineOutline: "reply", session: "preview", id: data.id, ok, result, error }, "*");
});
</script></body></html>`;
}

async function main() {
  if (!fs.existsSync(path.join(dist, "index.html"))) {
    throw new Error("web-dist is missing; run pnpm run build in the module first");
  }
  await seedVault();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/__rpc" && req.method === "POST") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        try {
          const result = await handleRpc(body.method, body.payload);
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result }));
        } catch (error) {
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: { code: error.code || "error", message: String(error.message || error) } }));
        }
        return;
      }
      if (url.pathname === "/host.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(hostHtml(url.searchParams.get("path") || "Getting Started.md"));
        return;
      }
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
      let file = path.join(dist, rel);
      if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        file = path.join(dist, "index.html");
      }
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/host.html?path=${encodeURIComponent("Getting Started.md")}`;
  console.log("preview:", url);

  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
    console.log(`[console.${message.type()}]`, message.text().slice(0, 400));
  });
  page.on("pageerror", (error) => {
    errors.push(String(error));
    console.log("[pageerror]", String(error).slice(0, 500));
  });

  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  console.log("frames:", page.frames().map((frame) => frame.url()));
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    console.log("frame body:", (await frame.locator("body").innerText().catch(() => "?")).slice(0, 400));
  }
  try {
    await page.frameLocator("#frame").locator(".ls-block").first().waitFor({ timeout: 60_000 });
  } catch (error) {
    await fsp.mkdir(artifactDir, { recursive: true });
    await page.screenshot({ path: path.join(artifactDir, "failed.png") });
    console.log("host body:", (await page.locator("body").innerText()).slice(0, 400));
    throw error;
  }
  await page.waitForTimeout(1500);
  await fsp.mkdir(artifactDir, { recursive: true });
  await page.screenshot({ path: path.join(artifactDir, "boot.png"), fullPage: false });
  const content = page.frameLocator("#frame");
  const text = await content.locator(".main-content").innerText();
  console.log("rendered text:\n", text.slice(0, 600));
  if (!text.includes("Welcome to")) throw new Error("page did not render");

  // Edit the first block and save with the shell shortcut.
  const first = content.locator(".ls-block").first();
  await first.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" EDIT");
  await page.keyboard.press("Control+S");
  await page.waitForTimeout(1200);
  const disk = await fsp.readFile(path.join(vault, "Getting Started.md"), "utf8");
  console.log("disk after save:\n", disk.slice(0, 300));
  if (!disk.includes("EDIT")) throw new Error("save did not reach the file");
  await page.screenshot({ path: path.join(artifactDir, "edited.png") });

  console.log("errors:", errors.length ? errors.slice(0, 10) : "none");

  // YAML frontmatter must stay an opaque header outside the Tine graph.
  const yamlUrl = `http://127.0.0.1:${port}/host.html?path=${encodeURIComponent("Frontmatter.md")}`;
  const yamlPage = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  yamlPage.on("pageerror", (error) => console.log("[yaml pageerror]", String(error).slice(0, 300)));
  await yamlPage.goto(yamlUrl, { waitUntil: "domcontentloaded" });
  const yamlContent = yamlPage.frameLocator("#frame");
  await yamlContent.locator(".ls-block").first().waitFor({ timeout: 60_000 });
  await yamlContent.locator(".ls-block").last().click();
  await yamlPage.keyboard.press("End");
  await yamlPage.keyboard.type(" YAML-EDIT");
  await yamlPage.keyboard.press("Control+S");
  await yamlPage.waitForTimeout(1200);
  const yamlDisk = await fsp.readFile(path.join(vault, "Frontmatter.md"), "utf8");
  console.log("frontmatter after save:\n", yamlDisk);
  if (!yamlDisk.startsWith("---\ntitle: Frontmatter Note\n")) throw new Error("YAML header was lost");
  if (!yamlDisk.includes("YAML-EDIT")) throw new Error("YAML page edit did not save");
  await yamlPage.screenshot({ path: path.join(artifactDir, "frontmatter.png") });

  if (!process.argv.includes("--keep")) await browser.close();
  server.close();
  console.log("OK");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
