/**
 * 内核无头冒烟：不需要 Obsidian，直接按 stdio 协议打一轮关键 op。
 * 用法：node tests/tine-kernel-smoke.mjs [库路径]
 * 退出码 0 = 全通过；非 0 = 有一项断言失败（会打印是哪一项）。
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const EXE = path.join(ROOT, "modules", "tine-kernel", "target", "release", "tine-kernel.exe");
const VAULT = process.argv[2] ?? "E:\\HOME\\Local\\logseq-e2e-vault";

if (!existsSync(EXE)) {
  console.error(`缺少内核二进制：${EXE}（先 cd modules/tine-kernel; cargo build --release）`);
  process.exit(2);
}

const child = spawn(EXE, ["--stdio"], { windowsHide: true });
const waiters = [];
let buffer = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const index = buffer.indexOf("\n");
    if (index < 0) break;
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const waiter = waiters.shift();
    if (waiter) waiter(line);
  }
});
const stderr = [];
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => stderr.push(chunk));

let seq = 0;
function call(op, args = {}) {
  const payload = JSON.stringify({ op, ...args });
  return new Promise((resolve, reject) => {
    waiters.push((line) => {
      try {
        resolve(JSON.parse(line));
      } catch (error) {
        reject(new Error(`无法解析 ${op} 的回复: ${line.slice(0, 80)}`));
      }
    });
    child.stdin.write(`${payload}\n`);
    setTimeout(() => reject(new Error(`${op} 超时`)), 30_000).unref?.();
    seq += 1;
  });
}

const checks = [];
const expect = (name, ok, detail = "") => checks.push({ name, ok: !!ok, detail });

try {
  const ping = await call("ping");
  expect("ping", ping?.ok === true && ping?.pong === true, JSON.stringify(ping));

  const open = await call("open", { vault: VAULT.replace(/\\/g, "/") });
  expect("open", open?.ok === true, `ms=${open?.ms} warmMs=${open?.warmMs}`);

  const inventory = await call("inventory");
  const payload = inventory?.json ?? {};
  const entries = Array.isArray(payload.entries) ? payload.entries : [];
  expect("inventory", inventory?.ok === true && entries.length > 0, `entries=${entries.length} rev=${payload.rev} bytes=${inventory?.bytes}`);

  const backlinks = await call("backlinks", { name: "vault-note" });
  const groups = Array.isArray(backlinks?.groups) ? backlinks.groups : [];
  expect("backlinks", backlinks?.ok === true && backlinks?.groups >= 1, `groups=${backlinks?.groups} jsonLen=${String(backlinks?.json ?? "").length}`);

  const page = await call("page", { name: "vault-note", kind: "page" });
  const text = String(page?.text ?? page?.json ?? "");
  expect("page", page?.ok === true && text.length > 0, `textLen=${text.length}`);

  await call("exit");
} catch (error) {
  expect("手朮", false, String(error?.message ?? error));
} finally {
  child.kill();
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
