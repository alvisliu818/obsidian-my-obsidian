/**
 * 把 modules/commander/styles.css 并入根 styles.css（2026-12-02 Commander 并入时新增）。
 *
 * 放在 Office Suite 段落之前：OnlyOffice 的合并脚本按自己的 marker 截到文件尾，
 * 本段在其前面；本脚本自己按 END marker 删除旧段，可重复运行。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOST_STYLES = path.join(ROOT, "styles.css");
const MODULE_STYLES = path.join(ROOT, "modules/commander/styles.css");
const START = "/* ==================== Commander (modules/commander) ==================== */";
const END = "/* ==================== END Commander ==================== */";
const OFFICE = "/* ==================== Office Suite (modules/office-suite) ==================== */";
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
		const next = host.indexOf(OFFICE, start);
		host = host.slice(0, start) + host.slice(next === -1 ? host.length : next);
	}
	console.log(`[styles] 移除旧 Commander 段落（原起点 ${start}）`);
}

const block = [
	START,
	"/* 上游 jsmorabito & phibr0（MIT）的 styles.css 由 tailwind 压缩后原样并入；",
	"   模块内 styles.css 为参考副本。不要手改这里：改 modules/commander 上游样式后，",
	"   再跑 node scripts/merge-commander-styles.mjs 重新合并。 */",
	moduleCss.trim(),
	END,
	"",
].join("\n");

const officeAt = host.indexOf(OFFICE);
const onlyAt = host.indexOf(ONLYOFFICE);
let insertAt = officeAt !== -1 ? officeAt : onlyAt;
if (insertAt !== -1) {
	host = `${host.slice(0, insertAt).trimEnd()}\n\n${block}\n${host.slice(insertAt)}`;
} else {
	host = `${host.trimEnd()}\n\n${block}`;
}

fs.writeFileSync(HOST_STYLES, host.trimEnd() + "\n", "utf8");
console.log(
	`[styles] 已并入 Commander：${moduleCss.length} 字节 → styles.css ${fs.statSync(HOST_STYLES).size} 字节`,
);
