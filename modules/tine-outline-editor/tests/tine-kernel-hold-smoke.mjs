/**
 * Headless kernel smoke for the manual-save hold:
 *   hold on -> submit edits in memory (disk stays old, owed lists page)
 *   host.saveNow -> urgent save writes the file, owed empties
 *   host.wait runs outside the runtime lock, so a pending wait doesn't stall saveNow
 *
 * Usage: node modules/tine-outline-editor/tests/tine-kernel-hold-smoke.mjs
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const EXE = path.join(ROOT, "modules", "tine-kernel", "target", "release", "tine-kernel.exe");
if (!existsSync(EXE)) {
  console.error(`missing kernel: ${EXE}`);
  process.exit(2);
}

const temp = mkdtempSync(path.join(os.tmpdir(), "tine-hold-smoke-"));
const vault = path.join(temp, "vault");
mkdirSync(path.join(vault, "pages"), { recursive: true });
const notePath = path.join(vault, "pages", "hold-test.md");
const original = "- alpha block\n- beta block\n";
writeFileSync(notePath, original, "utf8");
const dbPath = path.join(temp, "index.sqlite");
const child = spawn(EXE, ["--index", "--db", dbPath, "--vault", vault, "--http", "--idle-exit-ms", "0"], {
  windowsHide: true,
});
const stderr = [];
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => stderr.push(chunk));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function discovery() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    for (const name of readdirSync(temp).filter((f) => /^kernel-.*\.json$/.test(f))) {
      try {
        const info = JSON.parse(readFileSync(path.join(temp, name), "utf8"));
        if (info.pid === child.pid && typeof info.port === "number") return info;
      } catch {}
    }
    await sleep(100);
  }
  throw new Error(`no discovery: ${stderr.join("").slice(0, 300)}`);
}

let info;
async function api(op, args = {}, timeoutMs = 30_000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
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

const events = [];
let sseAbort = null;
async function startSse() {
  const ctl = new AbortController();
  sseAbort = ctl;
  const res = await fetch(`http://127.0.0.1:${info.port}/events`, {
    headers: { "x-kernel-token": info.token },
    signal: ctl.signal,
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let at;
        while ((at = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, at);
          buf = buf.slice(at + 2);
          for (const line of frame.split("\n")) {
            if (!line.startsWith("data:")) continue;
            try {
              const evt = JSON.parse(line.slice(5).trim());
              events.push(evt);
            } catch {}
          }
        }
      }
    } catch {}
  })();
}

const checks = [];
const expect = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

try {
  info = await discovery();
  await startSse();
  const open = await api("tine.open", { vault: vault.replace(/\\/g, "/"), appData: path.join(temp, "appdata") });
  expect("tine.open host", open?.ok === true && open?.host === true, JSON.stringify(open).slice(0, 200));
  const opened = await api("tine.host.open", { session: 1, id: 1, path: "pages/hold-test.md", name: "hold-test" });
  expect("host.open", opened?.ok === true && opened?.json?.key === "pages/hold-test.md", JSON.stringify(opened));
  await sleep(300);
  const mailFor = (pred, ms = 3000) =>
    new Promise((resolve) => {
      const deadline = Date.now() + ms;
      const tick = () => {
        const hit = events.find((e) => e.event === "page-mail" && e.mail && pred(e.mail));
        if (hit) return resolve(hit.mail);
        if (Date.now() > deadline) return resolve(null);
        setTimeout(tick, 40);
      };
      tick();
    });
  let mail = await mailFor((m) => m.key === "pages/hold-test.md" && m.page);
  expect("open mail", !!mail && typeof mail.page.version === "number", JSON.stringify(mail)?.slice(0, 200));
  const pageVersion = mail?.page?.version ?? 0;
  const dto = mail?.page?.text?.kind === "page" ? mail.page.text.dto : null;
  expect("page dto", !!dto && dto.name === "hold-test" && Array.isArray(dto.blocks), JSON.stringify(dto)?.slice(0, 200));

  // Hold on, then submit an edit (append a block to pre_block? keep blocks and add paragraph via pre_block null not possible).
  const hold = await api("tine.host.hold", { hold: true });
  expect("host.hold", hold?.ok === true && hold?.hold === true, JSON.stringify(hold));

  const dto2 = structuredClone(dto);
  dto2.pre_block = dto2.pre_block ? `${dto2.pre_block}\n\n在内存里改的段落` : "在内存里改的段落";
  const sub = await api("tine.host.submit", {
    session: 1,
    id: 2,
    key: "pages/hold-test.md",
    dto: dto2,
    version: pageVersion,
    resolve: null,
    kinds: ["replace-page"],
  });
  expect("submit accepted", sub?.ok === true && sub?.refusal == null, JSON.stringify(sub));
  await sleep(1800);
  const afterSubmit = readFileSync(notePath, "utf8");
  expect("disk unchanged while held", afterSubmit === original, JSON.stringify(afterSubmit).slice(0, 120));
  const owed1 = await api("tine.host.owed", { session: 1, paths: null });
  const owedKeys = Array.isArray(owed1?.json) ? owed1.json.map((r) => r.key) : [];
  expect("owed lists dirty page", owedKeys.includes("pages/hold-test.md"), JSON.stringify(owed1));

  // Pending wait must not hold the runtime mutex: launch a 5s wait, then saveNow immediately.
  const waitStarted = Date.now();
  const waitPromise = api("tine.host.wait", {
    session: 1,
    needs: [{ key: "pages/hold-test.md", version: (mail?.page?.version ?? 0) + 1 }],
    boundMs: 5000,
    departure: false,
  });
  await sleep(80);
  const tSave = Date.now();
  const saved = await api("tine.host.saveNow", { session: 1, keys: ["pages/hold-test.md"] });
  const saveLatency = Date.now() - tSave;
  expect("saveNow not blocked by pending wait", saved?.ok === true && saveLatency < 1000, `${saveLatency}ms`);
  const waitResult = await waitPromise;
  expect("wait resolves after save", Array.isArray(waitResult?.json) && waitResult.json.length > 0, JSON.stringify(waitResult).slice(0, 160));

  let afterSave = "";
  for (let i = 0; i < 40; i++) {
    afterSave = readFileSync(notePath, "utf8");
    if (afterSave !== original) break;
    await sleep(100);
  }
  expect("saved edit reached disk", afterSave.includes("在内存里改的段落"), JSON.stringify(afterSave).slice(0, 160));
  const owed2 = await api("tine.host.owed", { session: 1, paths: null });
  expect("owed empty after save", Array.isArray(owed2?.json) && owed2.json.length === 0, JSON.stringify(owed2));

  await fetch(`http://127.0.0.1:${info.port}/shutdown`, { method: "POST", headers: { "x-kernel-token": info.token } }).catch(() => undefined);
} catch (error) {
  expect("smoke", false, String(error?.stack ?? error));
} finally {
  sseAbort?.abort();
  await sleep(300);
  try { child.kill(); } catch {}
  try { rmSync(temp, { recursive: true, force: true }); } catch {}
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}
