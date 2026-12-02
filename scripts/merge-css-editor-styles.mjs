/**
 * 把 modules/css-editor/styles.css 并入根 styles.css（2026-12-02 CSS Editor 并入）。
 *
 * CSS Editor 与 templater/lmath 同款：整仓嵌套 + 预构建 main.js。Obsidian 一个
 * 插件只加载插件根的同名 styles.css，所以模块自己的样式必须并进根文件；
 * 漏掉则片段快速切换器的启用状态/描述、创建/重命名弹窗与编辑器容器全是裸样式。
 *
 * 用法（上游改过样式/重新 build 之后跑一次）：
 *   node scripts/merge-css-editor-styles.mjs
 *
 * 幂等：按 MARKER 切掉旧段落再追加，重复跑不会叠加。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MODULE_STYLES = path.join(ROOT, "modules/css-editor/styles.css");
const MARKER =
	"/* ==================== CSS Editor (modules/css-editor) ==================== */";

const moduleCss = fs.readFileSync(MODULE_STYLES, "utf8");
let host = fs.readFileSync(HOST_STYLES, "utf8");

const at = host.indexOf(MARKER);
if (at !== -1) {
	host = host.slice(0, at).replace(/\s*$/, "\n");
	console.log(`[styles] 移除旧 CSS Editor 段落（原起点 ${at}）`);
}

const block = [
	MARKER,
	"/* 上游 Zachatoo（MIT）整仓嵌套在 modules/css-editor，本段是它的",
	"   styles.css 原文。不要手改这里：改 modules/css-editor 上游样式后",
	"   跑 node scripts/merge-css-editor-styles.mjs 重新合并。 */",
	moduleCss.trim(),
	"",
].join("\n");

fs.writeFileSync(HOST_STYLES, `${host.trimEnd()}\n\n${block}`, "utf8");
console.log(
	`[styles] 已并入 CSS Editor：${moduleCss.length} 字节 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
