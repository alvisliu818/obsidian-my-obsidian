/**
 * 把 modules/office-suite/styles.css 并入根 styles.css（2026-12-02 office-suite 并入时新增）。
 *
 * 放在 OnlyOffice 段落之前：OnlyOffice 的合并脚本按自己的 marker 截到文件尾，
 * 本段在其前面，所以之后重跑 onlyoffice 合并不会误删 Office Suite 样式。
 * 本脚本自己按 END marker 删除旧段，可重复运行。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MODULE_STYLES = path.join(ROOT, "modules/office-suite/styles.css");
const START = "/* ==================== Office Suite (modules/office-suite) ==================== */";
const END = "/* ==================== END Office Suite ==================== */";
const ONLYOFFICE = "/* ==================== OnlyOffice (modules/onlyoffice) ==================== */";

const moduleCss = fs.readFileSync(MODULE_STYLES, "utf8");
let host = fs.readFileSync(HOST_STYLES, "utf8");

const start = host.indexOf(START);
if (start !== -1) {
	const end = host.indexOf(END, start);
	if (end !== -1) {
		host = host.slice(0, start) + host.slice(end + END.length);
	} else {
		// 兼容没有 END 的历史段：截到下一个模块 marker 或文件尾。
		const next = host.indexOf(ONLYOFFICE, start);
		host = host.slice(0, start) + host.slice(next === -1 ? host.length : next);
	}
	console.log(`[styles] 移除旧 Office Suite 段落（原起点 ${start}）`);
}

const block = [
	START,
	"/* 上游 VishalRashmika（GPL-3.0-or-later）的 styles.css 原样并入；模块内 styles.css 为参考副本。",
	"   不要手改这里：改 modules/office-suite 上游样式后，再跑",
	"   node scripts/merge-office-suite-styles.mjs 重新合并。 */",
	moduleCss.trim(),
	END,
	"",
].join("\n");

const onlyAt = host.indexOf(ONLYOFFICE);
if (onlyAt !== -1) {
	host = `${host.slice(0, onlyAt).trimEnd()}\n\n${block}\n${host.slice(onlyAt)}`;
} else {
	host = `${host.trimEnd()}\n\n${block}`;
}

fs.writeFileSync(HOST_STYLES, host.trimEnd() + "\n", "utf8");
console.log(
	`[styles] 已并入 Office Suite：${moduleCss.length} 字节 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
