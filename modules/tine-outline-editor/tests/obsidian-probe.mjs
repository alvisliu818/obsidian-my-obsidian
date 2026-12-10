/**
 * CDP probe for the Tine outline view inside the Obsidian test vault.
 * Requires `pwsh -File tests/obsidian-test-desktop.ps1 -Open` first.
 *
 * Usage: node tests/obsidian-probe.mjs [--screenshot <path>]
 */
import fs from "node:fs";
import path from "node:path";

const CDP = process.env.TINE_PROBE_CDP || "http://127.0.0.1:9261";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
const events = [];
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  } else if (message.method) {
    events.push(message);
  }
};
function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression, contextId) {
  const response = await send("Runtime.evaluate", {
    expression,
    contextId,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (response.result?.exceptionDetails) {
    throw new Error(
      response.result.exceptionDetails.exception?.description ||
        response.result.exceptionDetails.text
    );
  }
  return response.result?.result?.value;
}

await send("Runtime.enable");
await send("Page.enable");
await send("Log.enable");

console.log("plugin loaded:", await evaluate(`!!app.plugins.plugins["obsidian-my-obsidian"]`));
for (let i = 0; i < 120; i++) {
  const ready = await evaluate(`
    !!app.vault.getAbstractFileByPath("_tine-outline-probe.md") &&
    Object.keys(app.commands.commands).some((id) => id.includes("tine-outline"))
  `);
  if (ready) break;
  await sleep(500);
}

if (process.argv.includes("--inspect")) {
  await sleep(1500);
  console.log(
    "restored views:",
    await evaluate(`
(async () => {
  const leaves = app.workspace.getLeavesOfType("tine-outline-editor-view");
  for (const leaf of leaves) await app.workspace.revealLeaf(leaf);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  return leaves.map((leaf) => {
    const frame = leaf.containerEl.querySelector("iframe");
    return {
      state: leaf.view.getState?.(),
      shown: leaf.containerEl.isShown?.(),
      width: frame?.clientWidth,
      height: frame?.clientHeight,
      src: frame?.src.slice(0, 120),
    };
  });
})()
`)
  );
  process.exit(0);
}
if (process.argv.includes("--reload")) {
  console.log("reloading host plugin…");
  await evaluate(`app.plugins.disablePlugin("obsidian-my-obsidian")`);
  await sleep(1000);
  await evaluate(`app.plugins.enablePlugin("obsidian-my-obsidian")`);
  await sleep(3000);
}
const commands = await evaluate(
  `Object.keys(app.commands.commands).filter((id) => id.includes("tine") || id.includes("outline"))`
);
console.log("tine commands:", commands);

const useCommand = process.argv.includes("--command");
await evaluate(`
(() => {
  window.__tineProbeErrors = [];
  window.addEventListener("unhandledrejection", (event) => {
    window.__tineProbeErrors.push(String(event.reason?.stack || event.reason));
  });
})()
`);
await evaluate(`
(async () => {
  const file = app.vault.getAbstractFileByPath("_tine-outline-probe.md");
  if (!file) throw new Error("probe file missing");
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  let markdownLeaf = null;
  try {
    markdownLeaf = app.workspace.getLeaf(true);
  } catch {
    // Empty workspace (no tab group yet): let Obsidian build one first.
    await app.workspace.openLinkText(file.path, "", false);
    await new Promise((resolve) => setTimeout(resolve, 600));
    markdownLeaf = app.workspace.getLeaf(true);
  }
  await markdownLeaf.openFile(file, { active: true });
  app.workspace.setActiveLeaf(markdownLeaf, { focus: true });
  await new Promise((resolve) => setTimeout(resolve, 400));
  ${
    useCommand
      ? `try { await app.commands.executeCommandById("obsidian-my-obsidian:open-current-in-tine-outline"); }
  catch (error) { return { commandError: String(error?.stack || error) }; }
  await new Promise((resolve) => setTimeout(resolve, 1500));`
      : `const leaf = app.workspace.getLeaf(false);
  await leaf.setViewState({ type: "tine-outline-editor-view", state: { file: file.path }, active: true });`
  }
  const openedLeaf = app.workspace.getLeavesOfType("tine-outline-editor-view")[0];
  return {
    type: openedLeaf?.view.getViewType(),
    state: openedLeaf?.view.getState?.(),
    errors: window.__tineProbeErrors,
    notices: Array.from(document.querySelectorAll(".notice")).map((node) => node.textContent),
    activeType: app.workspace.activeLeaf?.view?.getViewType?.(),
  };
})()
`).then((value) => console.log("view after open:", value));

let sessionParam = "";
for (let i = 0; i < 60; i++) {
  const state = await evaluate(`
    (() => {
      const leaf = app.workspace.getLeavesOfType("tine-outline-editor-view")[0];
      const el = leaf?.containerEl.querySelector("iframe");
      return el
        ? { src: el.src, width: el.clientWidth, height: el.clientHeight, shown: leaf.containerEl.isShown?.() }
        : null;
    })()
  `);
  if (state) {
    if (i === 0 || state.width > 0) console.log("iframe:", state);
    if (state.src) {
      sessionParam = new URL(state.src).searchParams.get("session") || "";
      if (state.width > 100 && state.height > 100) break;
    }
  }
  await sleep(500);
}

await sleep(2000);
const targets = await (await fetch(`${CDP}/json/list`)).json();
const frameTarget = targets.find(
  (target) =>
    target.type === "iframe" &&
    (target.url || "").startsWith("http://127.0.0.1") &&
    (!sessionParam || (target.url || "").includes(`session=${sessionParam}`))
);
if (!frameTarget) {
  const viewText = await evaluate(
    `document.querySelector('.workspace-leaf-content[data-type="tine-outline-editor-view"]')?.innerText ?? "no view"`
  );
  console.log("view text:", viewText.slice(0, 500));
  const logs = events.filter((event) => event.method === "Runtime.exceptionThrown" || event.method === "Log.entryAdded");
  console.log("logs:", logs.slice(0, 10).map((event) => JSON.stringify(event.params).slice(0, 500)));
  throw new Error("Tine iframe target not found");
}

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
    throw new Error(response.result.exceptionDetails.exception?.description || response.result.exceptionDetails.text);
  }
  return response.result?.result?.value;
}
await frameSend("Runtime.enable");

let blocks = 0;
for (let i = 0; i < 60; i++) {
  blocks = await frameEval(`document.querySelectorAll(".ls-block").length`);
  if (blocks > 0) break;
  await sleep(500);
}
const text = await frameEval(`document.querySelector(".main-content")?.innerText ?? ""`);
console.log("blocks:", blocks);
console.log("text:\n", text.slice(0, 500));

// Real edit + Ctrl+S through the iframe target, then check the vault file.
const point = await frameEval(`
(() => {
  const block = [...document.querySelectorAll(".ls-block")].find((el) => el.innerText.includes("first block"));
  if (!block) return null;
  block.scrollIntoView({ block: "center" });
  const r = block.getBoundingClientRect();
  return { x: r.left + Math.min(120, r.width / 2), y: r.top + 12 };
})()
`);
if (point) {
  await frameSend("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: point.x,
    y: point.y,
    button: "left",
    clickCount: 1,
  });
  await frameSend("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: point.x,
    y: point.y,
    button: "left",
    clickCount: 1,
  });
  await sleep(400);
  await frameSend("Input.insertText", { text: " OBS-EDIT" });
  await sleep(300);
  for (const type of ["keyDown", "keyUp"]) {
    await frameSend("Input.dispatchKeyEvent", {
      type,
      key: "s",
      code: "KeyS",
      modifiers: 2,
      windowsVirtualKeyCode: 83,
      nativeVirtualKeyCode: 83,
    });
  }
  await sleep(1500);
  const disk = await evaluate(`app.vault.adapter.read("_tine-outline-probe.md")`);
  console.log("disk after save:\n", String(disk).slice(0, 400));
  if (!String(disk).includes("OBS-EDIT")) throw new Error("Obsidian save did not reach the file");
  if (!String(disk).startsWith("---\ntitle: Tine Outline Probe")) throw new Error("frontmatter lost in Obsidian");
}

const shotIndex = process.argv.indexOf("--screenshot");
if (shotIndex >= 0) {
  const target = process.argv[shotIndex + 1] || "tine-obsidian.png";
  const shot = await send("Page.captureScreenshot", { format: "png" });
  fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  fs.writeFileSync(target, Buffer.from(shot.result.data, "base64"));
  console.log("screenshot:", target);
}

const serious = events
  .filter((event) => event.method === "Runtime.exceptionThrown" || event.method === "Log.entryAdded")
  .slice(0, 20);
console.log("events:", serious.map((event) => event.method + " " + JSON.stringify(event.params).slice(0, 300)));
frameWs.close();
ws.close();
if (!blocks) process.exit(2);
