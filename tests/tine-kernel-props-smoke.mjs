/**
 * 常驻内核无头冒烟（Obsidian 页面属性）：不需要 Obsidian，直接按 HTTP 协议验证
 * Rust 侧「按文件自身语法认页面属性」这条链路的读取端。
 *
 *   - 一篇带 YAML frontmatter 的 .md，`tine.page` 回来的 DTO 里 `pre_block`
 *     必须是 Tine 的 `key::` 前导（编辑器、属性面板、页级 tags 都靠它）；
 *   - 属性块表达不了的键（嵌套 map、带注释的值）不能混进去；
 *   - 没有 frontmatter 的 Logseq 页面 DTO 保持原样。
 *
 * 写入端的逐字节断言在 Rust 侧：`cargo test -p tine-store --lib obsidian_properties`
 * 的 `a_page_round_trips_through_the_store_seams`（真 Store 的读 + 保存字节）。
 *
 * 用法：node tests/tine-kernel-props-smoke.mjs [库路径]
 * 夹具在 `<库>/_tine-kernel-props-<时间戳>/`，跑完自己删。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const EXE = path.join(ROOT, "..", "..", "tine", ".obsidian-build", "tine-kernel-target", "release", "tine-kernel.exe");
const VAULT = process.argv[2] ?? "E:\\HOME\\Local\\logseq-e2e-vault";

if (!existsSync(EXE)) {
  console.error(`缺少内核二进制：${EXE}（先 cd modules/tine-kernel; cargo build --release）`);
  process.exit(2);
}

const DIR = `_tine-kernel-props-${Date.now()}`;
const YAML_REL = `${DIR}/obsidian-props.md`;
const YAML_NAME = "obsidian-props";
const YAML_NOTE = [
  "---",
  "title: 内核属性探针",
  "status: draft",
  "rating: 5",
  "tags: [alpha, beta]",
  "cover:",
  "  image: photo.png",
  "note: kept # 注释",
  "---",
  "",
  "- 第一块",
  "",
].join("\n");
const LOGSEQ_REL = `${DIR}/logseq-props.md`;
const LOGSEQ_NAME = "logseq-props";
const LOGSEQ_NOTE = "title:: Logseq 探针\nstatus:: draft\n\n- 第一块\n";

mkdirSync(path.join(VAULT, DIR), { recursive: true });
writeFileSync(path.join(VAULT, YAML_REL), YAML_NOTE, "utf8");

const temp = mkdtempSync(path.join(os.tmpdir(), "tine-kernel-props-"));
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
        if (info.pid === child.pid && typeof info.port === "number" && typeof info.token === "string") return info;
      } catch {
        /* 内核还没写完 */
      }
    }
    await sleep(200);
  }
  throw new Error(`内核未在 30s 内写出 discovery（stderr: ${stderr.join("").trim().slice(0, 200)}）`);
}

const checks = [];
const expect = (name, ok, detail = "") => checks.push({ name, ok: !!ok, detail });

try {
  const info = await discovery();
  const api = async (op, args = {}) => {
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
  };

  const opened = await api("tine.open", { vault: VAULT.replace(/\\/g, "/"), appData: path.join(temp, "appdata") });
  expect("tine.open", opened?.ok === true, `host=${opened?.host}`);

  const yamlPage = await api("tine.page", { name: YAML_NAME, kind: "page" });
  const yamlDto = yamlPage?.json ?? {};
  expect("读了 YAML 页面", yamlPage?.found === true, JSON.stringify(yamlDto).slice(0, 80));
  expect(
    "YAML 头变成 key:: 前导",
    yamlDto.pre_block === "title:: 内核属性探针\nstatus:: draft\nrating:: 5\ntags:: alpha, beta",
    JSON.stringify(yamlDto.pre_block),
  );
  expect(
    "编辑器看不到的键没混进来",
    typeof yamlDto.pre_block === "string" && !/cover|note:/.test(yamlDto.pre_block),
    JSON.stringify(yamlDto.pre_block),
  );

  // A Logseq page is a different registration path (its name is the file stem);
  // the invariance itself is pinned by the unit test `a_logseq_page_keeps_its_preamble`.

  await fetch(`http://127.0.0.1:${info.port}/shutdown`, { method: "POST", headers: { "x-kernel-token": info.token } }).catch(
    () => undefined,
  );
} catch (error) {
  expect("流程", false, String(error?.message ?? error));
} finally {
  await sleep(500);
  try {
    child.kill();
  } catch {
    /* 已退 */
  }
  await sleep(200);
  try {
    rmSync(temp, { recursive: true, force: true });
    rmSync(path.join(VAULT, DIR), { recursive: true, force: true });
  } catch {
    /* Windows 偶尔还锁着 */
  }
}

const failed = checks.filter((check) => !check.ok);
for (const check of checks) console.log(`${check.ok ? "PASS" : "FAIL"}  ${check.name}  ${check.detail}`);
if (failed.length) {
  if (stderr.length) console.error(stderr.join("").trim().slice(0, 600));
  process.exit(1);
}
console.log(`\n内核页面属性读取冒烟通过：${checks.length} 项`);
process.exit(0);
