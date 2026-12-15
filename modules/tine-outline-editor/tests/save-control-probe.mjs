/**
 * CDP probe: Tine manual-save integration with Obsidian save-control.
 *
 * Requires the hidden test instance (launch-vdesk.ps1 -Mode Hidden -Port 9260).
 * Usage: TINE_PROBE_CDP=http://127.0.0.1:9260 node tests/save-control-probe.mjs
 *
 * Asserts:
 *   - editing does not write disk while the manual hold is on (dirty state shows)
 *   - save-control recognizes the Tine view (handle, target=vault, isDirty)
 *   - Ctrl+S inside the iframe saves to disk and clears dirty state
 *   - the view's save() also saves (save-control / header button path)
 */
const CDP = process.env.TINE_PROBE_CDP || "http://127.0.0.1:9260";
const FIXTURE = `Tine/_tine-save-probe-${Date.now()}.md`;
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
  if (!response.result) console.error("CDP evaluate no result:", JSON.stringify(response).slice(0, 500));
  return response.result?.result?.value;
}
await send("Runtime.enable");
if (process.argv.includes("--reload")) {
  await evaluate(`
    (async () => {
      await app.plugins.disablePlugin("obsidian-my-obsidian");
      await new Promise((r) => setTimeout(r, 900));
      await app.plugins.enablePlugin("obsidian-my-obsidian");
      await new Promise((r) => setTimeout(r, 4000));
      return true;
    })()
  `);
}
const checks = [];
const expect = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

for (let i = 0; i < 120; i++) {
  const ready = await evaluate(`!!app.plugins.plugins["obsidian-my-obsidian"]`);
  if (ready) break;
  await sleep(500);
}

// Fixture + open in Tine.
const initial = "- save probe first block\n- save probe second\n";
await evaluate(`
(async () => {
  const path = ${JSON.stringify(FIXTURE)};
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing) await app.vault.delete(existing, true);
  if (!app.vault.getAbstractFileByPath("Tine")) await app.vault.createFolder("Tine").catch(() => undefined);
  await app.vault.create(path, ${JSON.stringify(initial)});
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  await new Promise((r) => setTimeout(r, 300));
  const leaf = app.workspace.getLeaf(true);
  await leaf.setViewState({ type: "tine-outline-editor-view", state: { file: path }, active: true });
  app.workspace.setActiveLeaf(leaf, { focus: true });
})()
`);

let sessionParam = "";
let leafOk = false;
for (let i = 0; i < 80; i++) {
  const state = await evaluate(`
    (() => {
      const leaf = [...app.workspace.getLeavesOfType("tine-outline-editor-view")].find((l) => l.view.filePath === ${JSON.stringify(FIXTURE)});
      const el = document.querySelector("iframe.tine-outline-frame");
      return el && leaf ? { src: el.src, width: el.clientWidth, height: el.clientHeight } : null;
    })()
  `);
  if (state?.src && state.width > 100) {
    sessionParam = new URL(state.src).searchParams.get("session") || "";
    leafOk = true;
    break;
  }
  await sleep(500);
}
if (!leafOk) throw new Error("Tine view/iframe did not appear");
await sleep(2000);
const targets = await (await fetch(`${CDP}/json/list`)).json();
const frameTarget = targets.find(
  (t) =>
    t.type === "iframe" &&
    (t.url || "").startsWith("http://127.0.0.1") &&
    (!sessionParam || (t.url || "").includes(`session=${sessionParam}`))
);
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
      response.result.exceptionDetails.exception?.description ||
        response.result.exceptionDetails.text
    );
  }
  return response.result?.result?.value;
}
await frameSend("Runtime.enable");

let blocks = 0;
for (let i = 0; i < 80; i++) {
  blocks = await frameEval(`document.querySelectorAll(".ls-block").length`);
  if (blocks > 0) break;
  await sleep(500);
}
expect("editor rendered blocks", blocks > 0, `blocks=${blocks}`);

const state = () =>
  evaluate(`
    (async () => {
      const leaf = [...app.workspace.getLeavesOfType("tine-outline-editor-view")].find((l) => l.view.filePath === ${JSON.stringify(FIXTURE)});
      const view = leaf?.view;
      const host = app.plugins.plugins["obsidian-my-obsidian"];
      const sc = host?.moduleInstance?.("save-control");
      const handle = sc?.externalHandleOf?.(view) ?? null;
      const disk = await app.vault.adapter.read(${JSON.stringify(FIXTURE)});
      const dot = !!leaf?.tabHeaderEl?.querySelector(".sc-unsaved-dot");
      const saveBtn = leaf?.containerEl?.querySelector(".view-action.tine-outline-save-dirty");
      return {
        dirty: view?.isDirty?.() === true,
        abs: view?.abs ?? "",
        handle: !!handle,
        handleDirty: handle?.isDirty?.() === true,
        target: (() => {
          const t = handle?.target?.();
          return t ? { kind: t.kind, key: t.key, name: t.name } : null;
        })(),
        disk,
        dot,
        saveBtnDirty: !!saveBtn,
        hold: {"enabled": true},
      };
    })()
  `);

let s0 = await state();
expect("save-control sees Tine handle", s0.handle, `abs=${s0.abs.slice(0, 80)}`);
expect("target is vault file", s0.target?.kind === "vault" && s0.target?.key === FIXTURE, JSON.stringify(s0.target));
expect("initially clean", s0.dirty === false && s0.disk === initial, `dirty=${s0.dirty}`);

// Click block and type without saving.
const point = await frameEval(`
(() => {
  const block = [...document.querySelectorAll(".ls-block")].find((el) => el.innerText.includes("save probe first block"));
  if (!block) return null;
  block.scrollIntoView({ block: "center" });
  const r = block.getBoundingClientRect();
  return { x: r.left + Math.min(120, r.width / 2), y: r.top + 12 };
})()
`);
if (!point) {
  console.log("debug frame:", await frameEval(`({ url: location.href, blocks: [...document.querySelectorAll(".ls-block")].map((b) => b.innerText.slice(0, 100)), text: document.body.innerText.slice(0, 400) })`));
  throw new Error("first block point not found");
}
await frameSend("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
await frameSend("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
await sleep(400);
await frameSend("Input.insertText", { text: " EDITED-UNSAVED" });
await sleep(1200);

let s1 = await state();
expect("edit marks dirty (view + save-control)", s1.dirty && s1.handleDirty, `view=${s1.dirty} handle=${s1.handleDirty}`);
expect("dirty header save button highlighted", s1.saveBtnDirty);
expect("held: disk not written before save", s1.disk === initial, `diskHasEdit=${s1.disk.includes("EDITED-UNSAVED")}`);
await sleep(700);
let s1b = await state();
expect("save-control tab dot shows unsaved", s1b.dot);

// Ctrl+S inside iframe -> save reaches disk, dirty clears.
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
let s2 = null;
for (let i = 0; i < 40; i++) {
  await sleep(250);
  s2 = await state();
  if (s2.disk.includes("EDITED-UNSAVED") && !s2.dirty) break;
}
expect("Ctrl+S saves to disk", s2.disk.includes("EDITED-UNSAVED"), `len=${s2.disk.length}`);
expect("dirty clears after save", s2.dirty === false && s2.handleDirty === false, `view=${s2.dirty} handle=${s2.handleDirty}`);
await sleep(900);
const s2b = await state();
expect("header save button + tab dot clear after save", !s2b.saveBtnDirty && !s2b.dot);

// Save-control handle.save() path (equivalent to wrapped editor:save-file / close prompt).
await frameSend("Input.insertText", { text: " SECOND-EDIT" });
await sleep(900);
const s3 = await state();
expect("second edit dirty again", s3.dirty && s3.handleDirty && !s3.disk.includes("SECOND-EDIT"));
await evaluate(`
(async () => {
  const leaf = [...app.workspace.getLeavesOfType("tine-outline-editor-view")].find((l) => l.view.filePath === ${JSON.stringify(FIXTURE)});
  const view = leaf.view;
  await view.save();
})()
`);
let s4 = null;
for (let i = 0; i < 40; i++) {
  await sleep(250);
  s4 = await state();
  if (s4.disk.includes("SECOND-EDIT") && !s4.dirty) break;
}
expect("view.save() (save-control path) saves", s4.disk.includes("SECOND-EDIT") && !s4.dirty);

// discardPendingChanges: edit then discard must not write.
await frameSend("Input.insertText", { text: " DISCARD-ME" });
await sleep(700);
const beforeDiscard = await state();
expect("third edit dirty before discard", beforeDiscard.dirty);
await evaluate(`
(() => {
  const leaf = [...app.workspace.getLeavesOfType("tine-outline-editor-view")].find((l) => l.view.filePath === ${JSON.stringify(FIXTURE)});
  leaf.view.discardPendingChanges();
})()
`);
await sleep(600);
const s5 = await state();
expect("discard drops buffer without writing", !s5.disk.includes("DISCARD-ME") && !s5.dirty, `dirty=${s5.dirty}`);

// Cleanup fixture/leaf so repeated runs stay clean.
await evaluate(`
(async () => {
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  const f = app.vault.getAbstractFileByPath(${JSON.stringify(FIXTURE)});
  if (f) await app.vault.delete(f, true);
})()
`);
frameWs.close();
ws.close();
const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);
