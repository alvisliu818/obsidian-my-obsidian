/**
 * 把 10 个社区插件的上游 styles.css 并入根 styles.css（2026-12-12 收编）。
 *
 * 这些插件作为独立版时由 Obsidian 自动加载各自的 styles.css；合并进聚合
 * 插件后只剩根 styles.css 一个入口，所以必须在这里拼接。上游换版本或改
 * 样式后跑一次：
 *   node scripts/merge-community-prebuilt-styles.mjs
 *
 * 幂等：整个「Community Prebuilt Plugins」段落在文件末尾，按顶层 MARKER
 * 切掉旧段落再整体重建，重复跑不会叠加。不要手改根 styles.css 里这些段，
 * 改上游 styles.css 后重新跑本脚本。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MARKER =
	"/* ==================== Community Prebuilt Plugins (modules/*) ==================== */";

const plugins = [
	["quickadd", "QuickAdd", "MIT"],
	["meta-bind", "Meta Bind", "GPL-3.0"],
	["pdf-plus", "PDF++", "MIT"],
	["tasks", "Tasks", "MIT"],
	["linter", "Linter", "MIT"],
	["smart-connections", "Smart Connections", "GPL-3.0"],
	["advanced-tables", "Advanced Tables", "GPL-3.0"],
	["hover-editor", "Hover Editor", "MIT"],
	["kanban", "Kanban", "GPL-3.0"],
	["advanced-canvas", "Advanced Canvas", "GPL-3.0"],
];

let host = fs.readFileSync(HOST_STYLES, "utf8");
const at = host.indexOf(MARKER);
if (at !== -1) {
	host = host.slice(0, at).replace(/\s*$/, "\n");
	console.log(`[styles] 移除旧 Community Prebuilt 段落（原起点 ${at}）`);
}

const parts = [
	MARKER,
	"/* 以下是各上游 GitHub Release 的 styles.css 原文。不要手改这里：",
	"   换版本后跑 node scripts/merge-community-prebuilt-styles.mjs 重建。 */",
];

for (const [id, name, license] of plugins) {
	const file = path.join(ROOT, "modules", id, "styles.css");
	const css = fs
		.readFileSync(file, "utf8")
		.replace(/[ \t]+$/gm, "")
		.trim();
	parts.push(
		"",
		`/* ---- ${name} (modules/${id}, ${license}) ---- */`,
		css,
	);
	console.log(`[styles] ${name}: ${css.length} 字节`);
}

const block = parts.join("\n");
fs.writeFileSync(HOST_STYLES, `${host.trimEnd()}\n\n${block}\n`, "utf8");
console.log(
	`[styles] 已并入 ${plugins.length} 个社区插件 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
