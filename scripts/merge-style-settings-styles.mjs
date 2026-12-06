/**
 * 把 modules/style-settings/main.css 并入根 styles.css（2026-12-06 Style Settings 并入）。
 *
 * Style Settings 与 css-editor 同款：整仓嵌套 + 预构建 main.js。上游 esbuild 把
 * `src/css/*.css` 与 pickr 主题编译成 main.css，插件自身不另外注入样式；宿主一个
 * 插件只加载根 styles.css，所以必须在这里合并。
 *
 * 用法（上游改过样式/重新 build 之后跑一次）：
 *   node scripts/merge-style-settings-styles.mjs
 *
 * 幂等：按 MARKER 切掉旧段落再追加，重复跑不会叠加。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MODULE_STYLES = path.join(ROOT, "modules/style-settings/main.css");
const MARKER =
	"/* ==================== Style Settings (modules/style-settings) ==================== */";

const moduleCss = fs.readFileSync(MODULE_STYLES, "utf8");
let host = fs.readFileSync(HOST_STYLES, "utf8");

const at = host.indexOf(MARKER);
if (at !== -1) {
	host = host.slice(0, at).replace(/\s*$/, "\n");
	console.log(`[styles] 移除旧 Style Settings 段落（原起点 ${at}）`);
}

const block = [
	MARKER,
	"/* 上游 mgmeyers（GPL-3.0）整仓嵌套在 modules/style-settings，本段是它的",
	"   main.css 原文（含 Pickr 主题）。不要手改这里：改上游样式后",
	"   跑 node scripts/merge-style-settings-styles.mjs 重新合并。 */",
	moduleCss.trim(),
	"",
].join("\n");

fs.writeFileSync(HOST_STYLES, `${host.trimEnd()}\n\n${block}`, "utf8");
console.log(
	`[styles] 已并入 Style Settings：${moduleCss.length} 字节 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
