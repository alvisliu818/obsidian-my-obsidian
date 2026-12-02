/**
 * 把 modules/spaced-repetition/styles.css 并入根 styles.css
 * （2026-12-02 修复：SR 自定义样式未合并，设置页 sr-is-hidden 失效，
 * 内部子页全部堆叠，视觉上像点不开）。
 *
 * 用法（模块样式变更后）：
 *   node scripts/merge-spaced-repetition-styles.mjs
 *
 * 幂等：按 MARKER 切掉旧段落再追加。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MODULE_STYLES = path.join(ROOT, "modules/spaced-repetition/styles.css");
const MARKER =
	"/* ==================== Spaced Repetition (modules/spaced-repetition) ==================== */";

const moduleCss = fs.readFileSync(MODULE_STYLES, "utf8");
let host = fs.readFileSync(HOST_STYLES, "utf8");

const at = host.indexOf(MARKER);
if (at !== -1) {
	host = host.slice(0, at).replace(/\s*$/, "\n");
	console.log(`[styles] 移除旧 Spaced Repetition 段落（原起点 ${at}）`);
}

const block = [
	MARKER,
	"/* 上游 Stephen Mwangi / st3v3nmw（MIT）整仓嵌套在 modules/spaced-repetition，",
	"   本段是它的 styles.css 原文。不要手改这里：改上游样式后重新 build，",
	"   再跑 node scripts/merge-spaced-repetition-styles.mjs 重新合并。 */",
	moduleCss.trim(),
	"",
].join("\n");

fs.writeFileSync(HOST_STYLES, `${host.trimEnd()}\n\n${block}`, "utf8");
console.log(
	`[styles] 已并入 Spaced Repetition：${moduleCss.length} 字节 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
