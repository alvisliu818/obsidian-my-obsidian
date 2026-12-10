/**
 * 全局单例编辑器：预加载、换页、跨标签页接管。
 *
 * Tine 的图在 iframe 里用 WASM 从整库构建，重载一次 iframe 就要把每个 Markdown
 * 读一遍再全量解析——实测冷开一篇 307 篇的库要 31s。这个探针盯住省掉这笔开销的
 * 证据：打开、换页、关掉再开、打开图里没有的新笔记，全都还是预加载时那一个 frame，
 * 而且只读被打开的那一篇。
 *
 *   1. 启动后、还没开任何 Tine 标签页时，编辑器已经在后台预加载
 *   2. 第一次打开接管预加载的 frame，不再重建
 *   3. 同一标签页换页、关掉标签页再开：同一个 frame，只读一篇
 *   4. 建在图之后的新笔记也能直接打开，不触发重建
 *   5. 开第二个 Tine 标签页：全局仍只有一个 frame，另一个标签页显示接管卡片
 *
 * 用法：node tests/load-probe.mjs [--screenshot out.png]
 */
import fs from "node:fs";
import path from "node:path";

const CDP = process.env.TINE_PROBE_CDP || "http://127.0.0.1:9261";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** CDP 往返加超时：目标被销毁时 WebSocket 不会报错，只会永远不回。 */
async function session(wsUrl, label) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  };
  const send = (method, params = {}, timeoutMs = 30_000) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${label}: ${method} timed out`));
      }, timeoutMs);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression, timeoutMs) => {
    const answer = await send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      timeoutMs
    );
    const details = answer.result?.exceptionDetails;
    if (details) return { error: details.exception?.description ?? details.text };
    return answer.result?.result?.value;
  };
  await send("Runtime.enable");
  return { send, evaluate };
}

const failures = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${detail ?? ""}`);
  if (!ok) failures.push(name);
};

const targets = await (await fetch(`${CDP}/json/list`)).json();
const page = targets.find(
  (target) => target.type === "page" && (target.url ?? "").includes("obsidian.md/index.html")
);
const host = await session(page.webSocketDebuggerUrl, "host");
await host.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);

/** The iframe document currently running the editor; it is a different target
 * every time the frame is rebuilt, so the session is re-opened on change. */
let viewState = { id: "", session: null };
async function view() {
  for (let i = 0; i < 120; i += 1) {
    const list = await (await fetch(`${CDP}/json/list`)).json();
    const frame = list.find(
      (target) =>
        target.type === "iframe" &&
        (target.url ?? "").startsWith("http://127.0.0.1") &&
        (target.url ?? "").includes("session=")
    );
    if (!frame) {
      await sleep(250);
      continue;
    }
    if (viewState.id !== frame.id || !viewState.session) {
      const opened = await session(frame.webSocketDebuggerUrl, "view").catch(() => null);
      if (!opened) {
        await sleep(250);
        continue;
      }
      await opened.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);
      viewState = { id: frame.id, session: opened };
    }
    return viewState.session;
  }
  return null;
}

async function waitTitle(title, timeoutMs = 20_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const frame = await view();
    if (!frame) return null;
    const shown = await frame
      .evaluate(`document.querySelector(".page-title")?.innerText ?? ""`)
      .catch(() => "");
    if (typeof shown === "string" && shown.includes(title)) return Date.now() - started;
    await sleep(100);
  }
  return null;
}

const DIR = `_tine-load-${Date.now()}`;
const NOTE = (letter) => `${DIR}/${letter}.md`;
const BODY = (title) =>
  `---\ntitle: ${title}\nstatus: draft\n---\n\n` +
  Array.from({ length: 12 }, (_, i) => `- ${title} 的第 ${i + 1} 块\n`).join("");
const TITLES = { a: "载入甲", b: "载入乙", c: "载入丙" };

const setup = await host.evaluate(`
(async () => {
  const dir = ${JSON.stringify(DIR)};
  if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  for (const [letter, text] of Object.entries(${JSON.stringify({
    a: BODY(TITLES.a),
    b: BODY(TITLES.b),
  })})) {
    const filePath = dir + "/" + letter + ".md";
    if (!app.vault.getAbstractFileByPath(filePath)) await app.vault.create(filePath, text);
  }
  window.__reads = { count: 0, chars: 0 };
  const original = app.vault.cachedRead.bind(app.vault);
  app.vault.cachedRead = async (file) => {
    const text = await original(file);
    window.__reads.count += 1;
    window.__reads.chars += text.length;
    return text;
  };
  const plugin = app.plugins.plugins["obsidian-my-obsidian"];
  // The root plugin registers its modules asynchronously; wait for the Tine
  // instance instead of reading it on the first tick.
  let tine = null;
  for (let i = 0; i < 120; i += 1) {
    tine = plugin?.moduleInstance?.("tine-outline-editor");
    if (tine) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return {
    markdown: app.vault.getFiles().filter((file) => /\\.md$/i.test(file.path)).length,
    preload: tine?.settings?.preloadEditor ?? null,
    singleton: typeof tine?.editor?.show === "function",
    live: tine?.editor?.live ?? null,
  };
})()
`);
console.log("setup:", JSON.stringify(setup));
check("module keeps one editor host", setup?.singleton === true, JSON.stringify(setup));
check("preload is on by default", setup?.preload === true, JSON.stringify(setup));

// ------------------------------------------------------- 1. preloaded frame
let parked = null;
for (let i = 0; i < 80; i += 1) {
  parked = await host.evaluate(`
(() => {
  const frame = document.querySelector(".tine-outline-parking iframe.tine-outline-frame");
  if (!frame) return null;
  return {
    id: (frame.dataset.probeId ??= String(Date.now())),
  };
})()
`);
  if (parked) break;
  await sleep(500);
}
check("editor preloads before any Tine tab opens", !!parked, JSON.stringify(parked));
check(
  "no Tine view is open yet",
  (await host.evaluate(`app.workspace.getLeavesOfType("tine-outline-editor-view").length`)) === 0,
  ""
);

/** Where the one frame is and whether it kept its identity since preload. */
async function frameId() {
  return host.evaluate(`
(() => {
  const frame = document.querySelector("iframe.tine-outline-frame");
  if (!frame) return null;
  const carrier = frame.parentElement;
  return {
    id: (frame.dataset.probeId ??= String(Date.now())),
    // The frame never leaves its carrier; "parked" means the carrier is the
    // transparent stub that covers nothing.
    hidden: (carrier?.style.opacity ?? "") === "0",
    count: document.querySelectorAll("iframe.tine-outline-frame").length,
  };
})()
`);
}

async function openInTab(filePath, { newLeaf = false } = {}) {
  return host.evaluate(`
(async () => {
  window.__reads = { count: 0, chars: 0 };
  let leaf = null;
  if (${newLeaf ? "true" : "false"}) {
    try { leaf = app.workspace.getLeaf("tab"); } catch { leaf = app.workspace.getLeaf(false); }
  } else {
    leaf = app.workspace.getLeavesOfType("tine-outline-editor-view")[0] ?? null;
  }
  if (!leaf) {
    try { leaf = app.workspace.getLeaf("tab"); } catch { leaf = app.workspace.getLeaf(false); }
  }
  await leaf.setViewState({ type: "tine-outline-editor-view", state: { file: ${JSON.stringify(filePath)} }, active: true });
  return true;
})()
`);
}

// --------------------------------- 2. first open takes the preloaded frame
let started = Date.now();
await openInTab(NOTE("a"));
const firstMs = await waitTitle(TITLES.a);
const firstReads = await host.evaluate(`({ ...window.__reads })`);
const firstFrame = await frameId();
console.log("first open:", JSON.stringify({ readyMs: firstMs, wallMs: Date.now() - started, reads: firstReads, frame: firstFrame }));
check("first open shows the page", firstMs !== null, String(firstMs));
check("first open adopts the preloaded frame", firstFrame?.id === parked?.id, JSON.stringify({ first: firstFrame, parked }));
check("first open covers the tab", firstFrame?.hidden === false, JSON.stringify(firstFrame));
check("first open is quick", firstMs !== null && firstMs < 15_000, String(firstMs));

// ----------------------------------------- 3. same tab, another page
started = Date.now();
await openInTab(NOTE("b"));
const switchMs = await waitTitle(TITLES.b);
const switchReads = await host.evaluate(`({ ...window.__reads })`);
const switchFrame = await frameId();
console.log("switch:", JSON.stringify({ readyMs: switchMs, wallMs: Date.now() - started, reads: switchReads, frame: switchFrame }));
check("switch shows the other page", switchMs !== null, String(switchMs));
check("switch keeps the same frame", switchFrame?.id === parked?.id, JSON.stringify(switchFrame));
check("switch never re-reads the vault", switchReads.chars < 4000, JSON.stringify(switchReads));
check("switch is instant, not tens of seconds", switchMs !== null && switchMs < 1500, String(switchMs));

// ------------------------- 4. a note written after the graph was built
await host.evaluate(`
(async () => {
  const filePath = ${JSON.stringify(NOTE("c"))};
  if (!app.vault.getAbstractFileByPath(filePath)) await app.vault.create(filePath, ${JSON.stringify(BODY(TITLES.c))});
  return true;
})()
`);
started = Date.now();
await openInTab(NOTE("c"));
const newMs = await waitTitle(TITLES.c);
const newReads = await host.evaluate(`({ ...window.__reads })`);
const newFrame = await frameId();
console.log("new note:", JSON.stringify({ readyMs: newMs, wallMs: Date.now() - started, reads: newReads, frame: newFrame }));
check("a note missing from the graph opens without a rebuild", newMs !== null && newMs < 1500, String(newMs));
check("it lands in the same frame", newFrame?.id === parked?.id, JSON.stringify(newFrame));
check("it never re-reads the vault", newReads.chars < 8000, JSON.stringify(newReads));

// --------------------------------------- 5. close, reopen: frame survives
await host.evaluate(`
(async () => {
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  await new Promise((r) => setTimeout(r, 800));
  return true;
})()
`);
const afterClose = await frameId();
check(
  "closing the tab parks the frame",
  afterClose?.hidden === true && afterClose?.id === parked?.id,
  JSON.stringify(afterClose)
);

started = Date.now();
await openInTab(NOTE("b"));
const reopenMs = await waitTitle(TITLES.b);
const reopenReads = await host.evaluate(`({ ...window.__reads })`);
const reopenFrame = await frameId();
console.log("reopen:", JSON.stringify({ readyMs: reopenMs, wallMs: Date.now() - started, reads: reopenReads, frame: reopenFrame }));
check("reopening reuses the parked frame", reopenFrame?.id === parked?.id, JSON.stringify(reopenFrame));
check("reopening shows the page", reopenMs !== null, String(reopenMs));
check("reopening never re-reads the vault", reopenReads.chars < 8000, JSON.stringify(reopenReads));
check("reopening is instant, not tens of seconds", reopenMs !== null && reopenMs < 1500, String(reopenMs));

// ----------------------------------------- 6. two tabs, still one editor
await openInTab(NOTE("a"), { newLeaf: true });
await sleep(1500);
const both = await host.evaluate(`
(() => {
  const frames = document.querySelectorAll("iframe.tine-outline-frame").length;
  const views = app.workspace.getLeavesOfType("tine-outline-editor-view").length;
  const cards = document.querySelectorAll(".tine-outline-message").length;
  return { frames, views, cards };
})()
`);
console.log("two tabs:", JSON.stringify(both));
check("two tabs share one frame", both?.frames === 1, JSON.stringify(both));
check("the tab that lost the editor shows the takeover card", both?.cards === 1, JSON.stringify(both));
check("the shared editor moved to the active tab", (await waitTitle(TITLES.a)) !== null, "");

if (process.argv.includes("--screenshot")) {
  const shotPath = process.argv[process.argv.indexOf("--screenshot") + 1] || "tine-load.png";
  const shot = await host.send("Page.captureScreenshot", { format: "png" });
  fs.mkdirSync(path.dirname(path.resolve(shotPath)), { recursive: true });
  fs.writeFileSync(shotPath, Buffer.from(shot.result.data, "base64"));
  console.log("screenshot:", shotPath);
}

// ---------------------------------------------------------------- clean up
await host.evaluate(`
(async () => {
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  const dir = app.vault.getAbstractFileByPath(${JSON.stringify(DIR)});
  if (dir) await app.vault.delete(dir, true);
  return true;
})()
`);

if (failures.length) {
  console.error("\nload probe failed: " + failures.join(", "));
  process.exit(1);
}
console.log("\nload probe passed");
