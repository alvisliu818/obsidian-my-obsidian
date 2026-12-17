/**
 * 常驻内核无头冒烟：不需要 Obsidian，按 HTTP 协议打一轮 Tine 关键 op。
 * 用法：node tests/tine-kernel-smoke.mjs [库路径]
 * 退出码 0 = 全通过；非 0 = 有一项断言失败（会打印是哪一项）。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const EXE = path.join(ROOT, "..", "..", "tine", ".obsidian-build", "tine-kernel-target", "release", "tine-kernel.exe");
const VAULT = process.argv[2] ?? "E:\\HOME\\Local\\logseq-e2e-vault";

if (!existsSync(EXE)) {
  console.error(`缺少内核二进制：${EXE}（先 cd modules/tine-kernel; cargo build --release）`);
  process.exit(2);
}

const temp = mkdtempSync(path.join(os.tmpdir(), "tine-kernel-smoke-"));
const dbPath = path.join(temp, "index.sqlite");
const child = spawn(EXE, ["--index", "--db", dbPath, "--vault", VAULT, "--http", "--idle-exit-ms", "0"], {
  windowsHide: true,
});
const stderr = [];
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => stderr.push(chunk));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function discovery() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    for (const name of readdirSync(temp).filter((file) => /^kernel-.*\.json$/.test(file))) {
      try {
        const info = JSON.parse(readFileSync(path.join(temp, name), "utf8"));
        if (info.pid === child.pid && typeof info.port === "number" && typeof info.token === "string") {
          return info;
        }
      } catch {
        /* 内核还没写完 */
      }
    }
    await sleep(200);
  }
  throw new Error(`内核未在 30s 内写出 discovery（stderr: ${stderr.join("").trim().slice(0, 200)}）`);
}

let info = null;
async function api(op, args = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60_000);
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/api/${encodeURIComponent(op)}`, {
      method: "POST",
      headers: { "x-kernel-token": info.token, "content-type": "application/json" },
      body: JSON.stringify(args),
      signal: ctl.signal,
    });
    const body = await res.json();
    if (!body.ok) throw new Error(`${op}: ${body.error}`);
    return body.data;
  } finally {
    clearTimeout(timer);
  }
}

const checks = [];
const expect = (name, ok, detail = "") => checks.push({ name, ok: !!ok, detail });

try {
  info = await discovery();
  const ping = await api("ping");
  expect("ping", ping?.pong === true && ping?.protocol === 2, JSON.stringify(ping));

  const tinePing = await api("tine.ping");
  expect("tine.ping", tinePing?.ok === true && tinePing?.protocol === 1, JSON.stringify(tinePing));

  const open = await api("tine.open", { vault: VAULT.replace(/\\/g, "/"), appData: path.join(temp, "appdata") });
  expect("tine.open", open?.ok === true && open?.host === true, `ms=${open?.ms} warmMs=${open?.warmMs} host=${open?.host}`);

  const inventory = await api("tine.inventory");
  const entries = Array.isArray(inventory?.json?.entries) ? inventory.json.entries : [];
  expect("inventory", inventory?.ok === true && entries.length > 0, `entries=${entries.length} rev=${inventory?.json?.rev}`);

  const backlinks = await api("tine.backlinks", { name: "vault-note" });
  expect("backlinks", backlinks?.ok === true && backlinks?.groups >= 1, `groups=${backlinks?.groups}`);

  const page = await api("tine.page", { name: "vault-note", kind: "page" });
  const blocks = Array.isArray(page?.json?.blocks) ? page.json.blocks.length : 0;
  expect("page", page?.ok === true && blocks > 0, `blocks=${blocks}`);

  await fetch(`http://127.0.0.1:${info.port}/shutdown`, {
    method: "POST",
    headers: { "x-kernel-token": info.token },
  }).catch(() => undefined);
} catch (error) {
  expect("手朮", false, String(error?.message ?? error));
} finally {
  await sleep(500);
  try {
    child.kill();
  } catch {
    /* 已退 */
  }
  await sleep(300);
  try {
    rmSync(temp, { recursive: true, force: true });
  } catch {
    /* Windows 偶尔还锁着 DB，留给系统临时目录 */
  }
}

const failed = checks.filter((check) => !check.ok);
for (const check of checks) {
  console.log(`${check.ok ? "PASS" : "FAIL"}  ${check.name.padEnd(10)} ${check.detail}`);
}
if (failed.length) {
  if (stderr.length) console.error(stderr.join("").trim().slice(0, 400));
  process.exit(1);
}
console.log(`\n内核冒烟通过：${checks.length} 项 (${VAULT})`);
