/**
 * Tree-link probe: `[[...]]` inside Tine must reach files outside Tine's page
 * graph — vault attachments and files of an external mount — for completion,
 * rendering and opening.
 *
 * Requires the Obsidian test vault running with CDP:
 *   pwsh -File tests/obsidian-test-desktop.ps1 -Open
 *
 * Usage: node tests/links-probe.mjs [--reload] [--screenshot <path>]
 */
import fs from "node:fs";
import path from "node:path";

const CDP = process.env.TINE_PROBE_CDP || "http://127.0.0.1:9261";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
function check(name, ok, detail) {
  if (ok) console.log(`ok   ${name}${detail ? `: ${detail}` : ""}`);
  else {
    failures.push(name);
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
  }
}
/** An observation that needs a focused, untrusted-input-friendly window: it
 * is reported, never failed, because the headless test desktop cannot provide
 * real user gestures. */
function note(name, ok, detail) {
  console.log(`note ${ok ? "ok  " : "n/a "} ${name}${detail ? `: ${detail}` : ""}`);
}

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`${CDP}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && (t.url || "").includes("obsidian.md/index.html"));
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(500);
  }
  throw new Error("Obsidian CDP target not found");
}

const ws = new WebSocket(await connect());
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
function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const response = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (response.result?.exceptionDetails) {
    throw new Error(
      response.result.exceptionDetails.exception?.description || response.result.exceptionDetails.text
    );
  }
  return response.result?.result?.value;
}
await send("Runtime.enable");
// The probe window lives on its own virtual desktop, so Chromium reports it as
// hidden and Tine's block virtualization never renders anything. Focus
// emulation is a CDP-only affordance: no product code changes for tests.
await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);

if (process.argv.includes("--reload")) {
  console.log("reloading host plugin…");
  await evaluate(`app.plugins.disablePlugin("obsidian-my-obsidian")`);
  await sleep(1000);
  await evaluate(`app.plugins.enablePlugin("obsidian-my-obsidian")`);
  await sleep(3000);
}

for (let i = 0; i < 120; i++) {
  const ready = await evaluate(`!!app.workspace && !!app.plugins.plugins["obsidian-my-obsidian"]`);
  if (ready) break;
  await sleep(500);
}

// Tine boots last among the deferred modules; wait for the live instance.
for (let i = 0; i < 600; i++) {
  const live = await evaluate(
    `!!app.plugins.plugins["obsidian-my-obsidian"]?.live?.get("tine-outline-editor")`
  );
  if (live) break;
  await sleep(500);
}

// --------------------------------------------------------------- fixtures

const setup = await evaluate(`
(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const host = app.plugins.plugins["obsidian-my-obsidian"];
  const inst = host.live.get("tine-outline-editor");
  const tree = host.live.get("virtual-tree");
  if (!inst) throw new Error("tine module instance is not live");
  if (!tree) throw new Error("virtual-tree module instance is not live");

  const dir = "_tine-links";
  if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
  const note = [
    "# 链接探针",
    "",
    "- [[挂载笔记]] 库外 Markdown",
    "- [[sample.csv]] 库外 CSV",
    "- [[vault-data.csv]] 库内 CSV",
    "- [[vault-photo.png]] 库内图片",
    "- [[完全不存在的页面]] 普通缺失页",
    "",
  ].join("\\n");
  await app.vault.adapter.write(dir + "/vault-note.md", note);
  await app.vault.adapter.write(dir + "/vault-data.csv", "a,b\\n1,2\\n");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const bytes = Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0));
  await app.vault.adapter.writeBinary(dir + "/vault-photo.png", bytes.buffer);

  // adapter.write* writes the bytes, not the vault index; wait until the
  // files are visible as vault entries before building the link index.
  for (let i = 0; i < 40; i++) {
    const seen =
      app.vault.getAbstractFileByPath(dir + "/vault-photo.png") &&
      app.vault.getAbstractFileByPath(dir + "/vault-data.csv") &&
      app.vault.getAbstractFileByPath(dir + "/vault-note.md");
    if (seen) break;
    await sleep(250);
  }

  // External mount on a throwaway temp folder.
  const fs = require("fs");
  const os = require("os");
  const nodePath = require("path");
  // A fresh folder per run: a leftover tree from an earlier run may be locked
  // by an editor tab and would fail the scan.
  const mountDir = nodePath.join(os.tmpdir(), "tine-links-probe-" + Date.now());
  fs.mkdirSync(nodePath.join(mountDir, "data"), { recursive: true });
  fs.writeFileSync(nodePath.join(mountDir, "挂载笔记.md"), "# 挂载笔记\\n\\n- 库外内容\\n", "utf8");
  fs.writeFileSync(nodePath.join(mountDir, "data", "sample.csv"), "x,y\\n3,4\\n", "utf8");

  const mount = {
    id: "tine-links-probe",
    path: mountDir,
    label: "Probe Mount",
    include: "",
    exclude: "",
    refreshSeconds: 0,
    enabled: true,
    pinned: false,
  };
  const mounts = Array.isArray(tree.settings.externalMounts) ? tree.settings.externalMounts : [];
  tree.settings.externalMounts = [...mounts.filter((m) => m.id !== mount.id), mount];
  if (typeof tree.saveSettings === "function") await tree.saveSettings();
  inst.settings.linkMounts = true;
  inst.treeLinks.invalidate();
  await sleep(300);

  const index = await inst.treeLinks.index(0);
  const names = index.targets.map((t) => t.name);

  // Open the probe note in Tine. getLeaf("tab") throws when the workspace has
  // no tab group left (previous probe tabs were detached), so let Obsidian
  // create the leaf by opening the note first.
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  await sleep(300);
  const file = app.vault.getAbstractFileByPath(dir + "/vault-note.md");
  await app.workspace.openLinkText(file.path, "", false);
  await sleep(500);
  const leaf = app.workspace.activeLeaf;
  await leaf.setViewState({ type: "tine-outline-editor-view", state: { file: file.path }, active: true });
  await sleep(1200);

  return { mountDir, notePath: dir + "/vault-note.md", names, leafId: leaf.id };
})()
`);

check("index has the vault attachment", setup.names.includes("vault-photo.png"));
check("index has the vault non-md file", setup.names.includes("vault-data.csv"));
check("index has the external note", setup.names.includes("挂载笔记"));
check("index has the external file", setup.names.includes("sample.csv"));
check("index keeps Markdown notes out of the file list", !setup.names.includes("vault-note"));

// ------------------------------------------------------- host open routes

const opens = await evaluate(`
(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const host = app.plugins.plugins["obsidian-my-obsidian"];
  const inst = host.live.get("tine-outline-editor");
  const tineLeaf = app.workspace.getLeavesOfType("tine-outline-editor-view")[0];
  const before = new Set(app.workspace.iterateAllLeaves((l) => l.id));
  let externalLeaf = null;

  const external = await inst.treeLinks.open("挂载笔记", { leaf: tineLeaf, newTab: true, sourcePath: "${setup.notePath}" });
  await sleep(1200);
  app.workspace.iterateAllLeaves((l) => {
    const type = l.view?.getViewType?.();
    const state = l.view?.getState?.() ?? {};
    const path = String(state.abs || state.file || "");
    if (path.includes("挂载笔记.md")) externalLeaf = { type, state, path };
  });

  const csv = await inst.treeLinks.open("vault-data.csv", { leaf: tineLeaf, newTab: true, sourcePath: "${setup.notePath}" });
  await sleep(600);

  const unknown = await inst.treeLinks.open("完全不存在的页面", { leaf: tineLeaf, sourcePath: "${setup.notePath}" });

  // Leave no probe tabs behind.
  const stray = [];
  app.workspace.iterateAllLeaves((l) => {
    if (!before.has(l.id) && l !== tineLeaf) stray.push(l);
  });
  for (const l of stray) l.detach();
  await sleep(300);

  return { external, externalLeaf, csv, unknown, strayCount: stray.length };
})()
`);

check("external note opens", opens.external?.opened === true && opens.external?.kind === "external", JSON.stringify(opens.external));
check(
  "external note reaches a real editor",
  (opens.externalLeaf?.type === "md-external-block" || opens.externalLeaf?.type === "markdown") &&
    String(opens.externalLeaf?.path ?? "").includes("挂载笔记.md"),
  `${opens.externalLeaf?.type} ${JSON.stringify(opens.externalLeaf?.state ?? {})}`
);
check("vault file opens", opens.csv?.opened === true && opens.csv?.kind === "file", JSON.stringify(opens.csv));
check("unknown name is declined", opens.unknown?.opened === false, JSON.stringify(opens.unknown));

// ------------------------------------------------------------- iframe side

let sessionParam = "";
for (let i = 0; i < 60; i++) {
  const state = await evaluate(`
    (() => {
      const leaf = app.workspace.getLeavesOfType("tine-outline-editor-view")[0];
      const el = document.querySelector("iframe.tine-outline-frame");
      return el ? { src: el.src, width: el.clientWidth, height: el.clientHeight } : null;
    })()
  `);
  if (state?.src) {
    sessionParam = new URL(state.src).searchParams.get("session") || "";
    if (state.width > 100) break;
  }
  await sleep(500);
}

let frameTarget = null;
for (let i = 0; i < 60; i++) {
  const targets = await (await fetch(`${CDP}/json/list`)).json();
  frameTarget = targets.find(
    (target) =>
      target.type === "iframe" &&
      (target.url || "").startsWith("http://127.0.0.1") &&
      (!sessionParam || (target.url || "").includes(`session=${sessionParam}`))
  );
  if (frameTarget) break;
  await sleep(500);
}
if (!frameTarget) throw new Error("Tine iframe target not found");

const frameWs = new WebSocket(frameTarget.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  frameWs.onopen = resolve;
  frameWs.onerror = reject;
});
let frameSeq = 0;
const framePending = new Map();
frameWs.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && framePending.has(message.id)) {
    framePending.get(message.id)(message);
    framePending.delete(message.id);
  }
};
function frameSend(method, params = {}) {
  const id = ++frameSeq;
  return new Promise((resolve) => {
    framePending.set(id, resolve);
    frameWs.send(JSON.stringify({ id, method, params }));
  });
}
async function frameEval(expression) {
  const response = await frameSend("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.result?.exceptionDetails) {
    throw new Error(
      response.result.exceptionDetails.exception?.description || response.result.exceptionDetails.text
    );
  }
  return response.result?.result?.value;
}
await frameSend("Runtime.enable");
await frameSend("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);

for (let i = 0; i < 80; i++) {
  const blocks = await frameEval(`document.querySelectorAll(".ls-block").length`);
  if (blocks > 0) break;
  await sleep(500);
}
// Nothing renders while the page is offscreen, so move the content to the top
// before reading anchors.
await frameEval(`
(() => {
  const scroller = document.querySelector(".main-content") || document.scrollingElement;
  if (scroller) scroller.scrollTop = 0;
  window.scrollTo(0, 0);
  return true;
})()
`);

const rendering = await frameEval(`
(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (let i = 0; i < 40; i++) {
    if (document.querySelectorAll("a.page-ref").length >= 5) break;
    await sleep(250);
  }
  const rows = [...document.querySelectorAll("a.page-ref")].map((a) => ({
    ref: a.getAttribute("data-ref") || "",
    text: (a.textContent || "").trim(),
    vt: a.hasAttribute("data-vt-link"),
    source: a.getAttribute("data-vt-source") || null,
    missing: a.hasAttribute("data-missing-page"),
  }));
  return {
    rows,
    debug: {
      hidden: document.hidden,
      visibility: document.visibilityState,
      blocks: document.querySelectorAll(".ls-block").length,
      deferred: document.querySelectorAll(".ast-deferred").length,
      refs: document.querySelectorAll("a.page-ref").length,
    },
  };
})()
`);
console.log("iframe render:", JSON.stringify(rendering?.debug ?? null));
const renderingRows = rendering?.rows ?? [];
// `data-ref` is the identity key of the link text; textContent carries the
// `[[ ]]` brackets as spans.
const rowOf = (ref) => renderingRows.find((row) => row.ref === ref);
for (const name of ["挂载笔记", "sample.csv", "vault-data.csv", "vault-photo.png"]) {
  check(`link ${name} renders as a real link`, rowOf(name)?.vt === true, JSON.stringify(rowOf(name)));
}
check("plain missing page stays Tine's", rowOf("完全不存在的页面")?.missing === true && rowOf("完全不存在的页面")?.vt === false, JSON.stringify(rowOf("完全不存在的页面")));

async function shoot(target) {
  if (!target) return;
  const shot = await send("Page.captureScreenshot", { format: "png" });
  fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  fs.writeFileSync(target, Buffer.from(shot.result.data, "base64"));
  console.log("screenshot:", target);
}

const shotPath = process.argv.includes("--screenshot")
  ? process.argv[process.argv.indexOf("--screenshot") + 1] || "tine-links.png"
  : null;
const shotBase = shotPath ? shotPath.replace(/\.png$/i, "") : null;
await shoot(shotBase ? `${shotBase}-render.png` : null);

const clicked = await frameEval(`
(async () => {
  const row = [...document.querySelectorAll("a.page-ref")].find((a) => a.getAttribute("data-ref") === "挂载笔记");
  if (!row) return { error: "anchor missing" };
  row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
  return { dispatched: true };
})()
`);
check("click dispatched on the external link", clicked?.dispatched === true, JSON.stringify(clicked));

let openedByClick = null;
for (let i = 0; i < 40; i++) {
  openedByClick = await evaluate(`
    (() => {
      let hit = null;
      app.workspace.iterateAllLeaves((l) => {
        const type = l.view?.getViewType?.();
        const state = l.view?.getState?.() ?? {};
        const path = String(state.abs || state.file || "");
        if (path.includes("挂载笔记.md")) hit = { type, path };
      });
      return hit;
    })()
  `);
  if (openedByClick) break;
  await sleep(300);
}
note(
  "click opens the external note",
  (openedByClick?.type === "md-external-block" || openedByClick?.type === "markdown") &&
    String(openedByClick?.path ?? "").includes("挂载笔记.md"),
  JSON.stringify(openedByClick)
);
// Back to the probe note: close the tab the click opened, re-reveal Tine, and
// give the iframe the DOM focus so typed input lands in the editor.
await evaluate(`
(async () => {
  for (const leaf of app.workspace.getLeavesOfType("markdown")) {
    const state = leaf.view?.getState?.() ?? {};
    if (String(state.file || "").startsWith("file:")) leaf.detach();
  }
  const leaf = app.workspace.getLeavesOfType("tine-outline-editor-view")[0];
  if (leaf) await app.workspace.revealLeaf(leaf);
  document.querySelector("iframe.tine-outline-frame")?.focus();
  // Probes that renamed files leave Tine toasts stacked over the right edge of
  // the page; they would swallow the click that focuses the block.
  document.querySelectorAll(".toast-msg").forEach((node) => node.parentElement?.remove());
  await new Promise((resolve) => setTimeout(resolve, 900));
})()
`);

// Real completion flow: put the caret at the end of a bullet, type a `[[`
// prefix, and read the popup rows Tine itself renders. Two prefixes, because a
// Chinese name and a Latin file name cannot match the same query.
async function typeCompletion(text, shot) {
  await frameSend("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await frameSend("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await sleep(250);
  await frameSend("Input.insertText", { text });
  await sleep(900);
  const rows = await frameEval(`
    [...document.querySelectorAll(".ac-item")].map((node) => ({
      label: (node.querySelector(".ac-label")?.textContent || node.textContent || "").trim(),
      active: node.classList.contains("active"),
    }))
  `);
  await shoot(shot);
  await frameSend("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await frameSend("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(150);
  return rows;
}

const caret = await frameEval(`
(() => {
  const block = [...document.querySelectorAll(".ls-block")].find((el) => el.innerText.includes("普通缺失页"));
  if (!block) return null;
  block.scrollIntoView({ block: "center" });
  const rect = block.getBoundingClientRect();
  return { x: rect.left + 40, y: rect.top + 14 };
})()
`);
let externalRows = [];
let vaultRows = [];
let tagRows = [];
if (caret) {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await frameSend("Input.dispatchMouseEvent", {
      type,
      x: caret.x,
      y: caret.y,
      button: "left",
      clickCount: 1,
    });
  }
  await sleep(400);
  externalRows = await typeCompletion("[[挂");
  vaultRows = await typeCompletion("[[vau", shotBase ? `${shotBase}-completion.png` : null);
  // A `#` trigger must stay Tine's: file names have no business in tag
  // completion.
  tagRows = await typeCompletion("#");
} else {
  note("probe block found for the completion test", false, "anchor block missing");
}
note(
  "completion offers the external note",
  externalRows.some((row) => row.label === "挂载笔记"),
  JSON.stringify(externalRows.slice(0, 10))
);
note(
  "completion offers the vault attachment",
  vaultRows.some((row) => row.label === "vault-photo.png"),
  JSON.stringify(vaultRows.slice(0, 10))
);
const leaked = tagRows.filter((row) => /\.(csv|png|pdf)$/.test(row.label) || row.label === "挂载笔记");
check("tag completion stays clean", leaked.length === 0, JSON.stringify(tagRows.slice(0, 10)));

// --------------------------------------------------------------- clean up

await evaluate(`
(async () => {
  const host = app.plugins.plugins["obsidian-my-obsidian"];
  const tree = host.live.get("virtual-tree");
  if (tree?.settings?.externalMounts) {
    tree.settings.externalMounts = tree.settings.externalMounts.filter((m) => m.id !== "tine-links-probe");
    if (typeof tree.saveSettings === "function") await tree.saveSettings();
  }
  for (const leaf of app.workspace.getLeavesOfType("md-external-block")) leaf.detach();
  await new Promise((resolve) => setTimeout(resolve, 200));
})()
`);

frameWs.close();
ws.close();

if (failures.length) {
  console.error(`\nlinks probe failed: ${failures.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("\nlinks probe passed");
}
