/**
 * Page-properties probe: a note's YAML frontmatter must show up as Tine page
 * properties, and properties edited in Tine must land back in the YAML header
 * where Obsidian's metadata cache — and therefore plugins like Abstract Folder
 * — reads them (`frontmatter` and `frontmatterLinks`).
 *
 * Requires the Obsidian test vault running with CDP:
 *   pwsh -File tests/obsidian-test-desktop.ps1 -Open
 *
 * Usage: node tests/properties-probe.mjs [--screenshot <path>]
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
  return { send, evaluate };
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

// --------------------------------------------------------------- fixtures

// A fresh folder per run: a restored tab or a pending autosave from an earlier
// run would otherwise flush its own copy over this run's fixture.
const DIR = `_tine-props-${Date.now()}`;
console.log("fixture dir:", DIR);
const NOTE_PATH = `${DIR}/vault-props.md`;
const PARENT_PATH = `${DIR}/父页面.md`;
const NOTE = [
  "---",
  "title: 属性探针",
  "status: draft",
  "rating: 5",
  "tags: [alpha, beta]",
  "parent: \"[[父页面]]\"",
  "cover:",
  "  image: photo.png",
  "note: kept # 注释",
  "---",
  "",
  "- 第一块",
  "- 第二块",
  "",
].join("\n");

const fixture = await host.evaluate(`
(async () => {
  const dir = ${JSON.stringify(DIR)};
  if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
  // Restored tabs from an earlier run would keep their own (stale) model of
  // these files and flush it over ours.
  for (const leaf of app.workspace.getLeavesOfType("markdown")) leaf.detach();
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  app.workspace.iterateAllLeaves((leaf) => {
    if (leaf.view?.getViewType?.() === "tine-outline-editor-view") leaf.detach();
  });
  for (const name of ["vault-props.md", "父页面.md"]) {
    const old = app.vault.getAbstractFileByPath(dir + "/" + name);
    if (old) await app.vault.delete(old, true);
  }
  await app.vault.create(${JSON.stringify(PARENT_PATH)}, "# 父页面\\n\\n- 容器\\n");
  await app.vault.create(${JSON.stringify(NOTE_PATH)}, ${JSON.stringify(NOTE)});
  // The Tine kernel indexes through its own watcher; opening the view before
  // the page exists there falls back to the journal, so wait for the cache and
  // then give the kernel a moment to catch up.
  for (let i = 0; i < 40; i++) {
    const file = app.vault.getAbstractFileByPath(${JSON.stringify(NOTE_PATH)});
    if (file && app.metadataCache.getFileCache(file)?.frontmatter) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await new Promise((resolve) => setTimeout(resolve, 2500));
  return app.vault.getAbstractFileByPath(${JSON.stringify(NOTE_PATH)})?.path ?? null;
})()
`);
check("fixture note exists", !!fixture, String(fixture));

// Open Tine on a leaf directly: mounting the Markdown editor first would run
// another module's property model over the note.
const opened = await host.evaluate(`
(async () => {
  // A plugin reload during startup leaves orphaned ghost leaves behind; wait
  // until the view creator is registered before asking Obsidian to mount it.
  for (let i = 0; i < 120; i++) {
    const creator = app.viewRegistry?.getViewCreatorByType?.("tine-outline-editor-view");
    if (creator) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  app.workspace.iterateAllLeaves((leaf) => {
    if (leaf.view?.getViewType?.() === "tine-outline-editor-view") leaf.detach();
  });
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
await sleep(500);

// ------------------------------------------------- read: YAML as properties

const shown = await view.evaluate(`
(() => ({
  rows: [...document.querySelectorAll(".page-properties .prop-row")].map((row) => ({
    key: (row.querySelector(".prop-key")?.textContent || "").trim(),
    value: (row.querySelector(".prop-value")?.textContent || "").trim(),
    raw: Boolean(row.querySelector(".yaml-property-value")),
    code: row.querySelector(".yaml-property-value code")?.textContent ?? null,
  })),
  title: document.querySelector(".page-title")?.textContent?.trim() ?? null,
  blocks: document.querySelectorAll(".ls-block").length,
}))()
`);
console.log("page properties:", JSON.stringify(shown));
const rowOf = (key) => shown?.rows?.find((row) => row.key === key);
check("title becomes the page title", shown?.title === "属性探针", JSON.stringify(shown?.title));
check("status shows as a page property", rowOf("status")?.value === "draft", JSON.stringify(rowOf("status")));
check("number keeps its text", rowOf("rating")?.value === "5", JSON.stringify(rowOf("rating")));
check("list shows as one line", rowOf("tags")?.value?.includes("alpha") === true, JSON.stringify(rowOf("tags")));
check("link property shows as a link", rowOf("parent")?.value?.includes("父页面") === true, JSON.stringify(rowOf("parent")));
check(
  "nested map shows as a raw YAML fragment",
  rowOf("cover")?.raw === true &&
    rowOf("cover")?.code?.includes("cover:") === true &&
    rowOf("cover")?.code?.includes("image: photo.png") === true &&
    rowOf("cover")?.value?.includes('{"yaml"') !== true,
  JSON.stringify(rowOf("cover"))
);
check(
  "commented value shows as a raw YAML fragment",
  rowOf("note")?.raw === true &&
    rowOf("note")?.code === "note: kept # 注释" &&
    rowOf("note")?.value?.includes('{"yaml"') !== true,
  JSON.stringify(rowOf("note"))
);

const shotIndex = process.argv.indexOf("--screenshot");
const shotPath = shotIndex >= 0 ? process.argv[shotIndex + 1] || "tine-properties.png" : null;
if (shotPath) {
  // Other plugins open update modals on startup; they would cover the editor.
  await host.evaluate(`
(() => {
  document.querySelectorAll(".modal-close-button").forEach((el) => el.click());
  document.querySelectorAll(".modal-container, .notice-container, .notice").forEach((el) => el.remove());
  return true;
})()
`);
  await sleep(500);
  const shot = await host.send("Page.captureScreenshot", { format: "png" });
  fs.mkdirSync(path.dirname(path.resolve(shotPath)), { recursive: true });
  fs.writeFileSync(shotPath, Buffer.from(shot.result.data, "base64"));
  console.log("screenshot:", shotPath);
}

// --------------------------------------- edit: the header block is editable

const caret = await view.evaluate(`
(() => {
  const value = document.querySelector(".page-properties .prop-value");
  if (!value) return null;
  value.scrollIntoView({ block: "center" });
  const rect = value.getBoundingClientRect();
  return { x: rect.left + 4, y: rect.top + rect.height / 2 };
})()
`);
check("properties row is clickable", !!caret, JSON.stringify(caret));

if (caret) {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await view.send("Input.dispatchMouseEvent", {
      type,
      x: caret.x,
      y: caret.y,
      button: "left",
      clickCount: 1,
    });
  }
  await sleep(900);
  const editing = await view.evaluate(`
(() => {
  const block = [...document.querySelectorAll(".ls-block")].find((el) => el.innerText.includes("status::"));
  return block ? { found: true, text: block.innerText.slice(0, 120) } : { found: false };
})()
`);
  check("header opens as an editable block", editing?.found === true, JSON.stringify(editing));
  if (editing?.found) {
    // The materialized header is a CodeMirror document: one line per property,
    // so the value is edited inside its own line. The caret is placed at the
    // line start, walked to the end, and the last word is selected — checking
    // the selection first keeps the run honest about what was actually edited.
    const line = await view.evaluate(`
(() => {
  const block = [...document.querySelectorAll(".ls-block")].find((el) => el.innerText.includes("status::"));
  const target = [...(block?.querySelectorAll(".cm-line") ?? [])].find((el) => el.innerText.startsWith("status::"));
  if (!target) return null;
  const rect = target.getBoundingClientRect();
  return { x: rect.left + 2, y: rect.top + rect.height / 2 };
})()
`);
    check("property line is addressable", !!line, JSON.stringify(line));
    for (const type of ["mousePressed", "mouseReleased"]) {
      await view.send("Input.dispatchMouseEvent", {
        type,
        x: line.x,
        y: line.y,
        button: "left",
        clickCount: 1,
      });
    }
    await sleep(400);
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
    await press("End", "End", 35);
    await press("ArrowLeft", "ArrowLeft", 37, 8 | 2); // Shift+Ctrl: select the word before the caret
    await sleep(200);
    const selected = await view.evaluate(`window.getSelection()?.toString() ?? ""`);
    check("value word is selected", selected === "draft", JSON.stringify(selected));
    if (selected === "draft") {
      await view.send("Input.insertText", { text: "done" });
    } else {
      // Fall back to plain deletion when the selection missed.
      for (let i = 0; i < 5; i++) await press("Backspace", "Backspace", 8);
      await view.send("Input.insertText", { text: "done" });
    }
    await sleep(400);
    const afterEdit = await view.evaluate(`
(() => {
  const block = [...document.querySelectorAll(".ls-block")].find((el) => el.innerText.includes("status::"));
  return block ? block.innerText.slice(0, 120) : null;
})()
`);
    check("property edit lands in the header block", /status::\s*done/.test(afterEdit ?? ""), JSON.stringify(afterEdit));
    await press("Escape", "Escape", 27);
  }
}

// Editing the header alone does not schedule a save; a body edit does, and a
// real user makes one in the same session.
const flush = await view.evaluate(`
(() => {
  const block = [...document.querySelectorAll(".ls-block")].find((el) => el.innerText.includes("第二块"));
  if (!block) return null;
  block.scrollIntoView({ block: "center" });
  const rect = block.getBoundingClientRect();
  return { x: rect.right - 8, y: rect.top + 10 };
})()
`);
if (flush) {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await view.send("Input.dispatchMouseEvent", {
      type,
      x: flush.x,
      y: flush.y,
      button: "left",
      clickCount: 1,
    });
  }
  await sleep(300);
  await view.send("Input.insertText", { text: " EDIT" });
}

// ------------------------------------------------------- write: back to YAML

let saved = "";
for (let i = 0; i < 60; i++) {
  await sleep(500);
  saved = await host.evaluate(`(async () => await app.vault.adapter.read(${JSON.stringify(NOTE_PATH)}))()`);
  if (/^status: done$/m.test(saved)) break;
}
console.log("saved note:\n---\n" + saved + "---");

check("edited value lands in the header", /^status: done$/m.test(saved), saved.slice(0, 120));
check("untouched number keeps its type", /^rating: 5$/m.test(saved), saved.slice(0, 120));
check("untouched list keeps its shape", /^tags: \[alpha, beta\]$/m.test(saved), saved.slice(0, 160));
check("link property keeps its brackets", /^parent: "\[\[父页面\]\]"$/m.test(saved), saved.slice(0, 200));
check("nested map survives", /^cover:\n  image: photo\.png$/m.test(saved), saved.slice(0, 220));
check("commented value survives", /^note: kept # 注释$/m.test(saved), saved.slice(0, 240));
check("no property lines leak into the body", !/^status::/m.test(saved), saved.slice(0, 240));
check("the header keeps a single fence", saved.startsWith("---\ntitle: 属性探针\n"), saved.slice(0, 40));

// ------------------------------------------------- what other plugins read

// The page host writes the file itself; Obsidian's metadata cache catches up
// through the vault watcher a moment later, so poll it the same way the file
// bytes were polled above.
let cache = null;
for (let i = 0; i < 40; i++) {
  cache = await host.evaluate(`
(() => {
  const file = app.vault.getAbstractFileByPath(${JSON.stringify(NOTE_PATH)});
  const cached = app.metadataCache.getFileCache(file);
  const links = (cached?.frontmatterLinks ?? []).map((entry) => ({ key: entry.key, link: entry.link }));
  return {
    status: cached?.frontmatter?.status ?? null,
    rating: cached?.frontmatter?.rating ?? null,
    owner: cached?.frontmatter?.owner ?? null,
    tags: cached?.frontmatter?.tags ?? null,
    parent: cached?.frontmatter?.parent ?? null,
    links,
  };
})()
`);
  if (cache?.status === "done") break;
  await sleep(250);
}
console.log("metadata cache:", JSON.stringify(cache));
check("Obsidian reads the edited property", cache?.status === "done", JSON.stringify(cache));
check("Obsidian keeps the list a list", Array.isArray(cache?.tags) && cache.tags.includes("beta"), JSON.stringify(cache));
check(
  "Abstract Folder gets a parent link",
  Array.isArray(cache?.links) && cache.links.some((entry) => entry.key === "parent" && entry.link.includes("父页面")),
  JSON.stringify(cache?.links)
);

// The folder tree module must see the edge, not just the cache.
const tree = await host.evaluate(`
(async () => {
  const plugin = app.plugins.plugins["obsidian-my-obsidian"];
  const folder = plugin?.moduleInstance?.("abstract-folder") ?? null;
  const indexer = folder?.indexer ?? null;
  if (!indexer) return { available: false };
  const parentPath = ${JSON.stringify(DIR)} + "/父页面.md";
  let parents = null;
  for (let i = 0; i < 40; i++) {
    parents = indexer.getGraph()?.childToParents?.get?.(${JSON.stringify(NOTE_PATH)}) ?? null;
    if (parents?.size) break;
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  const byKey = indexer.getGraph()?.parentToChildren?.[parentPath] ?? null;
  return {
    available: true,
    parents: parents ? [...parents] : null,
    direct: byKey ? [...byKey] : null,
  };
})()
`);
console.log("abstract folder:", JSON.stringify(tree));
check(
  "Abstract Folder links the note under its parent",
  Array.isArray(tree?.parents) && tree.parents.some((entry) => entry.endsWith("父页面.md")),
  JSON.stringify(tree)
);

// ------------------------------------- edit: raw YAML fragment in place

const yamlButton = await view.evaluate(`
(() => {
  const row = [...document.querySelectorAll(".page-properties .prop-row")].find((el) =>
    (el.querySelector(".prop-key")?.textContent || "").trim() === "cover");
  const button = row?.querySelector(".yaml-property-edit");
  if (!button) return null;
  button.scrollIntoView({ block: "center" });
  button.click();
  return { clicked: true };
})()
`);
check("raw YAML row offers an edit button", !!yamlButton, JSON.stringify(yamlButton));
if (yamlButton) {
  await sleep(400);
  const editor = await view.evaluate(`
(() => {
  const textarea = document.querySelector(".page-properties .yaml-property-input");
  if (!textarea) return null;
  return { value: textarea.value };
})()
`);
  check("raw YAML editor opens with the entry", editor?.value?.includes("image: photo.png") === true, JSON.stringify(editor));
  const typeRaw = (text) => view.evaluate(`
(() => {
  const textarea = document.querySelector(".page-properties .yaml-property-input");
  if (!textarea) return null;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  setter.call(textarea, ${JSON.stringify(text)});
  textarea.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ${JSON.stringify(text)} }));
  return { value: textarea.value };
})()
`);
  await typeRaw("cover:\nimage: broken.png");
  await sleep(200);
  const saveInvalid = await view.evaluate(`
(() => {
  const button = document.querySelector(".page-properties .yaml-property-save");
  if (!button) return null;
  button.click();
  return true;
})()
`);
  await sleep(400);
  const invalidState = await view.evaluate(`
(() => ({
  error: document.querySelector(".page-properties .yaml-property-error")?.textContent ?? null,
  editor: Boolean(document.querySelector(".page-properties .yaml-property-input")),
}))()
`);
  console.log("invalid raw YAML save:", JSON.stringify(invalidState));
  check("invalid raw YAML is refused with a visible error", !!saveInvalid && invalidState?.editor === true && !!invalidState?.error, JSON.stringify(invalidState));

  await typeRaw("cover:\n  image: edited.png\n  alt: 新图");
  await sleep(300);
  const typed = await view.evaluate(`
(() => {
  const textarea = document.querySelector(".page-properties .yaml-property-input");
  return textarea ? { value: textarea.value, draft: textarea.dataset.draft ?? null, alive: true } : { alive: false };
})()
`);
  console.log("raw YAML after typing:", JSON.stringify(typed));
  check("raw YAML editor keeps the typed draft", typed?.draft?.includes("edited.png") === true, JSON.stringify(typed));
  const saveButton = await view.evaluate(`
(() => {
  const button = document.querySelector(".page-properties .yaml-property-save");
  if (!button) return null;
  button.click();
  return { clicked: true };
})()
`);
  check("raw YAML editor has a save button", !!saveButton, JSON.stringify(saveButton));
  await sleep(600);
  const afterSave = await view.evaluate(`
(() => {
  const row = [...document.querySelectorAll(".page-properties .prop-row")].find((el) =>
    (el.querySelector(".prop-key")?.textContent || "").trim() === "cover");
  return {
    code: row?.querySelector(".yaml-property-value code")?.textContent ?? null,
    editor: Boolean(document.querySelector(".page-properties .yaml-property-input")),
  };
})()
`);
  console.log("row after raw save:", JSON.stringify(afterSave));
  let yamlSaved = "";
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    yamlSaved = await host.evaluate(`(async () => await app.vault.adapter.read(${JSON.stringify(NOTE_PATH)}))()`);
    if (/^  image: edited\.png$/m.test(yamlSaved)) break;
  }
  check("edited raw YAML lands on disk", /^cover:\n  image: edited\.png\n  alt: 新图$/m.test(yamlSaved), yamlSaved.slice(0, 260));
  if (!/^  image: edited\.png$/m.test(yamlSaved)) console.log("saved after raw edit:\n" + yamlSaved);
}

// --------------------------------------------------------------- clean up

if (!failures.length) {
  await host.evaluate(`
(async () => {
  for (const leaf of app.workspace.getLeavesOfType("tine-outline-editor-view")) leaf.detach();
  for (const name of ["vault-props.md", "父页面.md"]) {
    const file = app.vault.getAbstractFileByPath(${JSON.stringify(DIR)} + "/" + name);
    if (file) await app.vault.delete(file, true);
  }
})()
`);
} else {
  console.log("kept failing fixture:", DIR);
}

if (failures.length) {
  console.error("\nproperties probe failed: " + failures.join(", "));
  process.exit(1);
}
console.log("\nproperties probe passed");
process.exit(0);
