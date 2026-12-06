/**
 * 把 modules/editing-toolbar/styles.css 并入根 styles.css（2026-12-06 Editing Toolbar 并入）。
 *
 * Editing Toolbar 上游把样式放在独立 styles.css，作为独立插件时 Obsidian 会自动
 * 加载；嵌入聚合插件后只剩根 styles.css 一个入口，所以必须在这里合并。
 * 上游改样式或重新 build 后跑一次：
 *   node scripts/merge-editing-toolbar-styles.mjs
 *
 * 幂等：按 MARKER 切掉旧段落再追加，重复跑不会叠加。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MODULE_STYLES = path.join(ROOT, "modules/editing-toolbar/styles.css");
const MARKER =
	"/* ==================== Editing Toolbar (modules/editing-toolbar) ==================== */";

const moduleCss = fs.readFileSync(MODULE_STYLES, "utf8");
let host = fs.readFileSync(HOST_STYLES, "utf8");

const at = host.indexOf(MARKER);
if (at !== -1) {
	host = host.slice(0, at).replace(/\s*$/, "\n");
	console.log(`[styles] 移除旧 Editing Toolbar 段落（原起点 ${at}）`);
}

const block = [
	MARKER,
	"/* 上游 Cuman（MPL-2.0）整仓嵌套在 modules/editing-toolbar，本段是它的",
	"   styles.css 原文。不要手改这里：改上游样式后",
	"   跑 node scripts/merge-editing-toolbar-styles.mjs 重新合并。 */",
	moduleCss.trim(),
	"",
].join("\n");

fs.writeFileSync(HOST_STYLES, `${host.trimEnd()}\n\n${block}`, "utf8");
console.log(
	`[styles] 已并入 Editing Toolbar：${moduleCss.length} 字节 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
