/**
 * Routing probe: verifies the page-property / folder rules decide which view
 * a Markdown open lands in. Requires the Obsidian test vault running with CDP
 * (`pwsh -File tests/obsidian-test-desktop.ps1 -Open`).
 *
 * Usage: node tests/routing-probe.mjs
 */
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
      response.result.exceptionDetails.exception?.description ||
        response.result.exceptionDetails.text
    );
  }
  return response.result?.result?.value;
}

await send("Runtime.enable");

if (process.argv.includes("--reload")) {
  console.log("reloading host plugin…");
  await evaluate(`app.plugins.disablePlugin("obsidian-my-obsidian")`);
  await sleep(1000);
  await evaluate(`app.plugins.enablePlugin("obsidian-my-obsidian")`);
  await sleep(3000);
}

for (let i = 0; i < 60; i++) {
  const ready = await evaluate(`!!app.workspace && !!app.plugins.plugins["obsidian-my-obsidian"]`);
  if (ready) break;
  await sleep(500);
}

// Module boot is asynchronous and the host defers most modules; Tine sits at
// the end of the list, so this can take a couple of minutes on a cold start.
for (let i = 0; i < 360; i++) {
  const live = await evaluate(
    `!!app.plugins.plugins["obsidian-my-obsidian"]?.live?.get("tine-outline-editor")`
  );
  if (live) break;
  await sleep(500);
}

const commands = await evaluate(
  `Object.keys(app.commands.commands).filter((id) => id.includes("tine") || id.includes("outline") || id.includes("as-markdown"))`
);
console.log("tine commands:", commands);

const result = await evaluate(`
(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const host = app.plugins.plugins["obsidian-my-obsidian"];
  const inst = host.live.get("tine-outline-editor");
  if (!inst) throw new Error("tine module instance is not live");
  inst.settings.folders = ["_tine-routing/folder-rule"];

  const fixtures = {
    "_tine-routing/folder-rule/plain.md": "# Folder rule\\n\\n- one\\n- two\\n",
    "_tine-routing/outside/plain.md": "# Outside\\n\\n- one\\n- two\\n",
    "_tine-routing/outside/prop-tine.md": "---\\neditor: tine\\n---\\n\\n# Property\\n\\n- one\\n",
    "_tine-routing/folder-rule/prop-native.md": "---\\neditor: native\\n---\\n\\n# Native\\n\\n- one\\n",
    "_tine-routing/outside/block-tine.md": "editor:: tine\\ntitle:: Block property\\n\\n# Block\\n\\n- one\\n- two\\n",
  };
  for (const [path, content] of Object.entries(fixtures)) {
    const folder = path.slice(0, path.lastIndexOf("/"));
    if (!(await app.vault.adapter.exists(folder))) await app.vault.adapter.mkdir(folder);
    if (!(await app.vault.adapter.exists(path))) await app.vault.adapter.write(path, content);
  }
  await sleep(1200);

  // The frontmatter rule reads the metadata cache; make sure it caught up.
  for (let i = 0; i < 20 && !app.metadataCache.getCache("_tine-routing/outside/prop-tine.md")?.frontmatter; i++) {
    await sleep(300);
  }

  // Start from a quiet workspace: hundreds of leftover probe tabs make
  // Obsidian hand out leaves that are not attached yet.
  for (const type of ["markdown", "tine-outline-editor-view"]) {
    for (const leaf of app.workspace.getLeavesOfType(type)) leaf.detach();
  }
  await sleep(800);

  const settle = async (leaf) => {
    for (let i = 0; i < 30; i++) {
      const type = leaf.view?.getViewType?.();
      if (type && type !== "empty" && type !== "deferred") return type;
      await sleep(200);
    }
    return leaf.view?.getViewType?.();
  };

  const openInFreshTab = async (path) => {
    const file = app.vault.getAbstractFileByPath(path);
    if (!file) throw new Error("missing fixture: " + path);
    const leaf = app.workspace.getLeaf("tab");
    await leaf.openFile(file, { active: true });
    const type = await settle(leaf);
    const snapshot = {
      type,
      state: leaf.view.getState?.(),
      activeFile: app.workspace.getActiveFile()?.path ?? null,
    };
    return { leaf, snapshot };
  };

  const cases = [];
  const record = async (name, path) => {
    const { leaf, snapshot } = await openInFreshTab(path);
    cases.push({ name, path, ...snapshot });
    leaf.detach();
    await sleep(500);
  };

  await record("folder rule", "_tine-routing/folder-rule/plain.md");
  await record("outside folder", "_tine-routing/outside/plain.md");
  await record("frontmatter tine", "_tine-routing/outside/prop-tine.md");
  await record("frontmatter native beats folder", "_tine-routing/folder-rule/prop-native.md");
  await record("block property tine", "_tine-routing/outside/block-tine.md");

  // Open a routed note again, then leave Tine through the escape command.
  const { leaf } = await openInFreshTab("_tine-routing/folder-rule/plain.md");
  app.workspace.setActiveLeaf(leaf, { focus: true });
  await sleep(300);
  let commandError = null;
  try {
    await app.commands.executeCommandById("obsidian-my-obsidian:open-current-as-markdown");
  } catch (error) {
    commandError = String(error?.stack || error);
  }
  await sleep(1200);
  cases.push({
    name: "escape to markdown",
    path: "_tine-routing/folder-rule/plain.md",
    type: leaf.view?.getViewType?.(),
    state: leaf.view?.getState?.(),
    activeFile: app.workspace.getActiveFile()?.path ?? null,
    commandError,
  });
  leaf.detach();
  await sleep(400);

  // Leave the workspace as it was: no probe tabs.
  for (const type of ["markdown", "tine-outline-editor-view"]) {
    for (const l of app.workspace.getLeavesOfType(type)) {
      if ((l.view?.getState?.()?.file || "").startsWith("_tine-routing/")) l.detach();
    }
  }

  return { folders: inst.settings.folders, cases };
})()
`);

console.log(JSON.stringify(result, null, 2));

const byName = Object.fromEntries(result.cases.map((entry) => [entry.name, entry]));
const expected = {
  "folder rule": "tine-outline-editor-view",
  "outside folder": "markdown",
  "frontmatter tine": "tine-outline-editor-view",
  "block property tine": "tine-outline-editor-view",
};
let failed = false;
for (const [name, type] of Object.entries(expected)) {
  const actual = byName[name]?.type;
  if (actual !== type) {
    failed = true;
    console.error(`FAIL ${name}: expected ${type}, got ${actual}`);
  } else {
    console.log(`ok   ${name}: ${actual}`);
  }
}
// `native` may be the markdown view or the block editor's own view; only Tine is wrong.
const nativeType = byName["frontmatter native beats folder"]?.type;
if (nativeType === "tine-outline-editor-view" || !nativeType) {
  failed = true;
  console.error(`FAIL frontmatter native beats folder: got ${nativeType}`);
} else {
  console.log(`ok   frontmatter native beats folder: ${nativeType}`);
}
const escape = byName["escape to markdown"];
if (escape?.type !== "markdown" || escape?.commandError) {
  failed = true;
  console.error(`FAIL escape to markdown: type=${escape?.type} error=${escape?.commandError}`);
} else {
  console.log(`ok   escape to markdown: ${escape.type}`);
}
for (const entry of result.cases) {
  if (entry.type === "tine-outline-editor-view" && entry.activeFile !== entry.path) {
    failed = true;
    console.error(`FAIL activeFile: expected ${entry.path}, got ${entry.activeFile}`);
  }
}
if (!failed) console.log("routing probe passed");
ws.close();
if (failed) process.exitCode = 1;
