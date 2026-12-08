// Feasibility gate: can the vendored Tine WASM graph run under plain Node?
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ROOT = "E:/HOME/Code/obsidian/obsidian-my-obsidian/modules/tine-outline-editor/vendor/tine/src/render/wasm-core";
const glue = await import(pathToFileURL(`${ROOT}/lsdoc_wasm.js`).href);

const bytesTs = readFileSync(`${ROOT}/lsdoc_wasm_bytes.ts`, "utf8");
const b64 = bytesTs.match(/WASM_B64 = "([^"]+)"/)[1];
const wasmBytes = Buffer.from(b64, "base64");
console.log("wasm bytes:", wasmBytes.length);

const t0 = Date.now();
const module = await WebAssembly.compile(wasmBytes);
await glue.default({ module_or_path: module });
console.log("instantiated in", Date.now() - t0, "ms");

const files = [
  new Uint8Array(Buffer.from("title:: A\n\n- alpha block\n- second\n")),
  new Uint8Array(Buffer.from("title:: B\n\n- refers to [[A]]\n")),
  new Uint8Array(Buffer.from("{:journal/page-title-format \"yyyy-MM-dd\"}")),
];
const paths = ["pages/A.md", "pages/B.md", "logseq/config.edn"];

const t1 = Date.now();
const graph = new glue.BrowserGraph(paths, files, null);
console.log("graph built in", Date.now() - t1, "ms");

const inv = JSON.parse(graph.page_inventory_json());
console.log("pages:", Array.isArray(inv) ? inv.length : Object.keys(inv));
const page = JSON.parse(graph.get_page_by_path_json("pages/A.md"));
console.log("A title:", page?.page?.title ?? page?.title ?? JSON.stringify(page).slice(0, 120));
console.log("backlinks of A:", graph.get_backlinks_json("A").slice(0, 120));
graph.free?.();
console.log("OK");
process.exit(0);
