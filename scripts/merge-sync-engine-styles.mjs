/**
 * 把 modules/sync-engine/dist/styles.css 并入根 styles.css
 * （2026-12-02 sync-engine 并入时新增）。
 *
 * Sync Engine 与 llm-hub/lmath 同款：整仓嵌套 + 取上游已构建产物 main.js。
 * Obsidian 一个插件只加载插件目录根的一份 styles.css，所以上游 UnoCSS
 * 生成的样式必须并进根文件；漏掉则同步面板、模块管理、冲突对话框全是裸 HTML。
 * 上游 3.4.3 已把内部 CSS 类名做了隔离，这里只负责搬运，不做类名改写。
 *
 * 用法（上游改过样式/重新 build 之后跑一次）：
 *   node scripts/merge-sync-engine-styles.mjs
 *
 * 幂等：按 MARKER 切掉旧段落再追加，重复跑不会叠加。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MODULE_STYLES = path.join(ROOT, "modules/sync-engine/dist/styles.css");
const MARKER = "/* ==================== Sync Engine (modules/sync-engine) ==================== */";

const moduleCss = fs.readFileSync(MODULE_STYLES, "utf8");
let host = fs.readFileSync(HOST_STYLES, "utf8");

const at = host.indexOf(MARKER);
if (at !== -1) {
	host = host.slice(0, at).replace(/\s*$/, "\n");
	console.log(`[styles] 移除旧 Sync Engine 段落（原起点 ${at}）`);
}

const block = [
	MARKER,
	"/* 上游 Hēsperus（MIT）整仓嵌套在 modules/sync-engine，本段是它的",
	"   dist/styles.css 原文（UnoCSS 生成，3.4.3 起内部类名已隔离）。",
	"   不要手改这里：改上游样式后在其仓内重新 build，",
	"   再跑 node scripts/merge-sync-engine-styles.mjs 重新合并。 */",
	moduleCss.trim(),
	"",
].join("\n");

fs.writeFileSync(HOST_STYLES, `${host.trimEnd()}\n\n${block}`, "utf8");
console.log(
	`[styles] 已并入 Sync Engine：${moduleCss.length} 字节 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
