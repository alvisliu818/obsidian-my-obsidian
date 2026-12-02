/**
 * 把 modules/onlyoffice/styles.css 并入根 styles.css（2026-12-02 onlyoffice 并入时新增）。
 *
 * Obsidian 一个插件只加载插件目录根的同名 styles.css，模块自带的 styles.css
 * 不会单独生效；OnlyOffice 的视图/新建文档弹窗样式必须并进根文件。
 *
 * 用法（上游改过样式之后跑一次）：
 *   node scripts/merge-onlyoffice-styles.mjs
 *
 * 幂等：按 MARKER 切掉旧段落再追加，重复跑不会叠加。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MODULE_STYLES = path.join(ROOT, "modules/onlyoffice/styles.css");
const MARKER = "/* ==================== OnlyOffice (modules/onlyoffice) ==================== */";

const moduleCss = fs.readFileSync(MODULE_STYLES, "utf8");
let host = fs.readFileSync(HOST_STYLES, "utf8");

const at = host.indexOf(MARKER);
if (at !== -1) {
	host = host.slice(0, at).replace(/\s*$/, "\n");
	console.log(`[styles] 移除旧 OnlyOffice 段落（原起点 ${at}）`);
}

const block = [
	MARKER,
	"/* 上游 PixeroJan（Unlicense）的 styles.css 原样并入；模块内 styles.css 为参考副本。",
	"   不要手改这里：改 modules/onlyoffice 上游样式后，再跑",
	"   node scripts/merge-onlyoffice-styles.mjs 重新合并。 */",
	moduleCss.trim(),
	"",
].join("\n");

fs.writeFileSync(HOST_STYLES, `${host.trimEnd()}\n\n${block}`, "utf8");
console.log(
	`[styles] 已并入 OnlyOffice：${moduleCss.length} 字节 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
