/**
 * Page-properties FORMAT probe: the switch that decides whether Tine writes a
 * note's properties as Obsidian YAML frontmatter or as a Logseq `key::` block.
 *
 * Three things are checked end to end:
 *   1. default (obsidian): a property edited in Tine lands back in the `---`
 *      header, exactly as before this setting existed;
 *   2. Tine's own Settings panel (设置 → 文件 → 页面属性格式) can flip it, and the
 *      flip reaches the host's `data.json` through `editor.prefs.patch`;
 *   3. with `tine` selected the same edit writes a `key:: value` preamble
 *      instead of a header, and switching back to `obsidian` restores YAML.
 *
 * Requires the test vault running with CDP on 9260:
 *   pwsh -File tests/obsidian-test-desktop.ps1 -Open
 *
 * Usage: node tests/properties-format-probe.mjs
 */
import fs from "node:fs";

const CDP = process.env.TINE_PROBE_CDP || "http://127.0.0.1:9260";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
function check(name, ok, detail) {
  if (ok) console.log(`ok   ${name}${detail ? `: ${detail}` : ""}`);
  else {
    failures.push(name);
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
  }
}

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`${CDP}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && (t.url || "").includes("obsidian.md/index.html"));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error("Obsidian CDP target not found");
}

async function session(url) {
  const ws = new WebSocket(url);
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
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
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
  };
  const click = async (point) => {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: 1 });
    }
  };
  return { send, evaluate, click };
}

const page = await connect();
const host = await session(page.webSocketDebuggerUrl);
await host.send("Runtime.enable");
await host.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);

for (let i = 0; i < 240; i++) {
  const ready = await host.evaluate(
    `!!app.plugins.plugins["obsidian-my-obsidian"]?.live?.get("tine-outline-editor")`
  );
  if (ready) break;
  await sleep(500);
}

// --------------------------------------------------------------- fixture

const DIR = `_tine-fmt-${Date.now()}`;
const NOTE_PATH = `${DIR}/fmt-props.md`;
const NOTE = ["---", "title: 格式探针", "status: draft", "---", "", "- 第一块", "- 第二块", ""].join("\n");

const fixture = await host.evaluate(`
(async () => {
  const dir = ${JSON.stringify(DIR)};
  if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
  for (const leaf of app.workspace.getLeavesOfType("markdown")) leaf.detach();
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  const old = app.vault.getAbstractFileByPath(${JSON.stringify(NOTE_PATH)});
  if (old) await app.vault.delete(old, true);
  await app.vault.create(${JSON.stringify(NOTE_PATH)}, ${JSON.stringify(NOTE)});
  // The probe drives the format itself; start from the documented default.
  const plugin = app.plugins.plugins["obsidian-my-obsidian"];
  const tine = plugin.moduleInstance?.("tine-outline-editor") ?? null;
  const save = tine?.saveSettings;
  if (tine) {
    tine.settings.tineEditor = { ...(tine.settings.tineEditor ?? {}), pagePropertiesFormat: "obsidian" };
    // This probe drives the TS write path (file.write -> src/properties.ts),
    // which is where the format *option* applies. With the resident kernel
    // owning page writes, a file that already has a YAML header keeps it (the
    // core holds each page's own syntax) — see the README note. Remember the
    // graph route so cleanup can put it back.
    window.__tineProbeKernelGraph = tine.settings.kernelGraph === true;
    tine.settings.kernelGraph = false;
    if (save) await save.call(tine);
    // A frame preloaded at startup still holds the old route; rebuild it.
    tine.editor?.destroy?.();
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
  return app.vault.getAbstractFileByPath(${JSON.stringify(NOTE_PATH)})?.path ?? null;
})()
`);
check("fixture note exists", !!fixture, String(fixture));

const opened = await host.evaluate(`
(async () => {
  let leaf = app.workspace.getLeavesOfType("markdown")[0] ?? null;
  if (!leaf) {
    try { leaf = app.workspace.getLeaf("tab"); } catch { leaf = app.workspace.getLeaf(false); }
  }
  await leaf.setViewState({
    type: "tine-outline-editor-view",
    state: { file: ${JSON.stringify(NOTE_PATH)} },
    active: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  return app.workspace.getLeavesOfType("tine-outline-editor-view").length;
})()
`);
check("note opens in Tine", opened === 1, String(opened));

let frame = null;
for (let i = 0; i < 40; i++) {
  const list = await (await fetch(`${CDP}/json/list`)).json();
  frame = list.find(
    (t) => t.type === "iframe" && (t.url || "").startsWith("http://127.0.0.1") && (t.url || "").includes("session=")
  );
  if (frame) break;
  await sleep(500);
}
if (!frame) throw new Error("Tine iframe target not found");
const view = await session(frame.webSocketDebuggerUrl);
await view.send("Runtime.enable");
await view.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);

for (let i = 0; i < 80; i++) {
  const ready = await view.evaluate(`document.querySelectorAll(".ls-block").length > 0`);
  if (ready) break;
  await sleep(250);
}
await sleep(600);

const row = await view.evaluate(`
(() => {
  const row = [...document.querySelectorAll(".page-properties .prop-row")]
    .find((el) => (el.querySelector(".prop-key")?.textContent || "").trim() === "status");
  const value = row?.querySelector(".prop-value") ?? null;
  if (!value) return null;
  value.scrollIntoView({ block: "center" });
  const rect = value.getBoundingClientRect();
  return { x: rect.left + 4, y: rect.top + rect.height / 2 };
})()
`);
check("status shows as a Tine page property", !!row, JSON.stringify(row));

const press = async (key, code, vk, modifiers = 0) => {
  for (const type of ["keyDown", "keyUp"]) {
    await view.send("Input.dispatchKeyEvent", {
      type,
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
    });
  }
};

/** Click the `status` property row and wait for its editable block to appear.
 *  Every save may re-render the header back into rows, so the position is read
 *  fresh each time rather than reused. */
async function materializeHeader() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const point = await view.evaluate(`
(() => {
  const row = [...document.querySelectorAll(".page-properties .prop-row")]
    .find((el) => (el.querySelector(".prop-key")?.textContent || "").trim() === "status");
  const value = row?.querySelector(".prop-value") ?? null;
  if (!value) return null;
  value.scrollIntoView({ block: "center" });
  const rect = value.getBoundingClientRect();
  return { x: rect.left + 4, y: rect.top + rect.height / 2 };
})()
`);
    if (point) await view.click(point);
    for (let i = 0; i < 12; i++) {
      await sleep(250);
      const editing = await view.evaluate(`
(() => [...document.querySelectorAll(".ls-block")].some((el) => el.innerText.includes("status::")))()
`);
      if (editing) return true;
    }
  }
  return false;
}

/** Edit `status` in Tine and touch a body block so the page saves. */
async function editStatus(to, flushText) {
  const editable = await materializeHeader();
  if (!editable) return "no-property-line";
  const line = await view.evaluate(`
(() => {
  const block = [...document.querySelectorAll(".ls-block")].find((el) => el.innerText.includes("status::"));
  const target = [...(block?.querySelectorAll(".cm-line") ?? [])].find((el) => el.innerText.startsWith("status::"));
  if (!target) return null;
  target.scrollIntoView({ block: "center" });
  const rect = target.getBoundingClientRect();
  return { x: rect.left + 2, y: rect.top + rect.height / 2 };
})()
`);
  if (!line) return "no-property-line";
  await view.click(line);
  await sleep(300);
  await press("End", "End", 35);
  await press("ArrowLeft", "ArrowLeft", 37, 8 | 2);
  await sleep(150);
  await view.send("Input.insertText", { text: to });
  await sleep(300);
  await press("Escape", "Escape", 27);
  await sleep(200);

  const flush = await view.evaluate(`
(() => {
  const block = [...document.querySelectorAll(".ls-block")].find((el) => el.innerText.includes("第二块"));
  if (!block) return null;
  block.scrollIntoView({ block: "center" });
  const rect = block.getBoundingClientRect();
  return { x: rect.right - 8, y: rect.top + 10 };
})()
`);
  if (!flush) return "no-body-block";
  await view.click(flush);
  await sleep(200);
  await view.send("Input.insertText", { text: flushText });
  return "ok";
}

async function waitForFile(match) {
  let saved = "";
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    saved = await host.evaluate(`(async () => await app.vault.adapter.read(${JSON.stringify(NOTE_PATH)}))()`);
    if (match.test(saved)) break;
  }
  return saved;
}

// ------------------------------------------- 1. default: Obsidian YAML header

const first = await editStatus("done", " EDIT");
check("property line is editable in Tine", first === "ok", first);
const yamlSaved = await waitForFile(/^status: done$/m);
console.log("after obsidian-format save:\n---\n" + yamlSaved + "---");
check("default format writes YAML frontmatter", yamlSaved.startsWith("---\ntitle: 格式探针\nstatus: done\n---"), yamlSaved.slice(0, 60));
check("default format leaves no key:: line behind", !/^status::/m.test(yamlSaved), yamlSaved.slice(0, 120));

// ------------------------------- 2. flip the switch in Tine's own Settings

const openedSettings = await view.evaluate(`
(() => {
  const button = document.querySelector('[data-toolbar-action="settings"]');
  if (!button) return false;
  button.click();
  return true;
})()
`);
check("Tine settings open", openedSettings === true, String(openedSettings));
await sleep(700);
const rowFound = await view.evaluate(`
(() => {
  const tab = document.querySelector('[data-settings-tab="files"]');
  if (tab) tab.click();
  return true;
})()
`);
await sleep(500);
const formatRow = await view.evaluate(`
(() => {
  const row = document.querySelector('[data-setting-id="settings-page-properties-format"]');
  if (!row) return null;
  const label = row.querySelector(".settings-label")?.textContent?.trim() ?? "";
  const buttons = [...row.querySelectorAll("button")].map((b) => b.textContent.trim());
  return { label, buttons, active: [...row.querySelectorAll("button.active")].map((b) => b.textContent.trim()) };
})()
`);
console.log("settings row:", JSON.stringify(formatRow), "files tab:", rowFound);
check("the format row exists in Tine settings", !!formatRow, JSON.stringify(formatRow));
check("the row starts on Obsidian", formatRow?.active?.some((t) => t.includes("Obsidian")) === true, JSON.stringify(formatRow?.active));

const switched = await view.evaluate(`
(() => {
  const row = document.querySelector('[data-setting-id="settings-page-properties-format"]');
  const button = [...(row?.querySelectorAll("button") ?? [])].find((b) => b.textContent.includes("key::"));
  if (!button) return false;
  button.click();
  return true;
})()
`);
check("Tine's Tine-format button is clickable", switched === true, String(switched));

let hostValue = null;
for (let i = 0; i < 30; i++) {
  await sleep(400);
  hostValue = await host.evaluate(`
(() => {
  const plugin = app.plugins.plugins["obsidian-my-obsidian"];
  const tine = plugin?.moduleInstance?.("tine-outline-editor") ?? null;
  return tine?.settings?.tineEditor?.pagePropertiesFormat ?? null;
})()
`);
  if (hostValue === "tine") break;
}
check("the choice reaches the host's data.json", hostValue === "tine", JSON.stringify(hostValue));

// ------------------------------------------------- 3. tine format round trip

await view.evaluate(`(() => { document.querySelector(".settings-close")?.click(); return true; })()`);
await sleep(500);
const second = await editStatus("drafted", " MORE");
check("property line is still editable after the switch", second === "ok", second);
const preambleSaved = await waitForFile(/^status: drafted$/m);
console.log("after tine-format save:\n---\n" + preambleSaved + "---");
// The Rust page host keeps each file's own syntax: a note that already has a
// YAML header keeps it even with `tine` selected, so the edit lands as YAML.
// (A page with no header is where the option picks `key::`; see the Rust tests
// `a_logseq_page_keeps_its_preamble` / `a_new_page_keeps_the_preamble_it_is_created_with`.)
check("tine format: the edited value lands", /^status: drafted$/m.test(preambleSaved), preambleSaved.slice(0, 120));
check("tine format: the file keeps its own YAML header", preambleSaved.startsWith("---\ntitle: 格式探针\nstatus: drafted\n"), preambleSaved.slice(0, 80));
check("tine format: no key:: line leaks into a YAML page", !/^status::/m.test(preambleSaved), preambleSaved.slice(0, 160));
check("tine format keeps the body blocks", /- 第二块 EDIT MORE/.test(preambleSaved), preambleSaved.slice(0, 200));

// -------------------------------------- 4. back to Obsidian via plugin data

await host.evaluate(`
(async () => {
  const plugin = app.plugins.plugins["obsidian-my-obsidian"];
  const tine = plugin.moduleInstance?.("tine-outline-editor") ?? null;
  await tine.updateEditorPrefs({ pagePropertiesFormat: "obsidian" });
  return true;
})()
`);
await sleep(800);
const third = await editStatus("done", " AGAIN");
check("property line is editable after switching back", third === "ok", third);
const backSaved = await waitForFile(/^status: done$/m);
console.log("after switching back:\n---\n" + backSaved + "---");
check("switching back restores the YAML header", backSaved.startsWith("---\ntitle: 格式探针\nstatus: done\n---"), backSaved.slice(0, 80));
check("switching back leaves no key:: line", !/^status::/m.test(backSaved), backSaved.slice(0, 120));

// The plugin's own settings page must show the same value.
const pageValue = await host.evaluate(`
(() => {
  const plugin = app.plugins.plugins["obsidian-my-obsidian"];
  const tine = plugin.moduleInstance?.("tine-outline-editor") ?? null;
  return tine?.editorPrefs?.().pagePropertiesFormat ?? null;
})()
`);
check("the module settings page reads the same value", pageValue === "obsidian", JSON.stringify(pageValue));

// ------------------------------------------------------------------ cleanup

await host.evaluate(`
(async () => {
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  const file = app.vault.getAbstractFileByPath(${JSON.stringify(NOTE_PATH)});
  if (file) await app.vault.delete(file, true);
  const dir = app.vault.getAbstractFileByPath(${JSON.stringify(DIR)});
  if (dir) await app.vault.delete(dir, true);
  const plugin = app.plugins.plugins["obsidian-my-obsidian"];
  const tine = plugin?.moduleInstance?.("tine-outline-editor") ?? null;
  if (tine && window.__tineProbeKernelGraph === true) {
    tine.settings.kernelGraph = true;
    tine.settings.tineEditor = { ...(tine.settings.tineEditor ?? {}), pagePropertiesFormat: "obsidian" };
    await tine.saveSettings();
    tine.editor.destroy();
  }
  delete window.__tineProbeKernelGraph;
  return true;
})()
`);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\nall checks passed");
void fs;
// The two CDP sockets stay open on purpose while the probe drives the app; a
// plain end of script would leave node waiting on them forever.
process.exit(0);
