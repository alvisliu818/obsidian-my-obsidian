/**
 * 把 modules/lmath/styles.css 并入根 styles.css（2026-11-29 lmath 并入时新增）。
 *
 * lmath 与 llm-hub 同款：整仓嵌套 + 取上游已构建产物 main.js。它的样式只在
 * 上游仓的 styles.css 里，Obsidian 一个插件只加载插件目录根的同名 styles.css，
 * 所以必须并进根文件；漏掉则绘图面板、Lora 字体、窄块双态全是裸 HTML。
 *
 * 用法（上游改过样式/重新 build 之后跑一次）：
 *   node scripts/merge-lmath-styles.mjs
 *
 * 幂等：按 MARKER 切掉旧段落再追加，重复跑不会叠加。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MODULE_STYLES = path.join(ROOT, "modules/lmath/styles.css");
const MARKER = "/* ==================== LMath (modules/lmath) ==================== */";

const moduleCss = fs.readFileSync(MODULE_STYLES, "utf8");
let host = fs.readFileSync(HOST_STYLES, "utf8");

const at = host.indexOf(MARKER);
if (at !== -1) {
	host = host.slice(0, at).replace(/\s*$/, "\n");
	console.log(`[styles] 移除旧 LMath 段落（原起点 ${at}）`);
}

const block = [
	MARKER,
	"/* 上游 Lenin（MIT）整仓嵌套在 modules/lmath，本段是它的 styles.css 原文。",
	"   不要手改这里：改 modules/lmath 上游样式后在其仓内 npm run build，",
	"   再跑 node scripts/merge-lmath-styles.mjs 重新合并。 */",
	moduleCss.trim(),
	"",
].join("\n");

fs.writeFileSync(HOST_STYLES, `${host.trimEnd()}\n\n${block}`, "utf8");
console.log(
	`[styles] 已并入 LMath：${moduleCss.length} 字节 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
