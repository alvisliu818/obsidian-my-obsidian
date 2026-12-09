/**
 * Turn the real plugin bundle into a deferred payload.
 *
 * Obsidian's "plugin took too long" watchdog is per plugin:
 *   setTimeout(showWarning, 3000); await enablePlugin(id); clearTimeout()
 * `enablePlugin` includes reading main.js, evaluating it, onload and loadCSS.
 * A 65MB main.js plus a 3.3MB styles.css exceed those 3s on the main vault.
 *
 * So main.js becomes a tiny bootstrap (scripts/plugin-bootstrap.cjs) and the
 * real bundle moves to bundle.cjs; styles.css is loaded by the bootstrap after
 * the watchdog has been cleared. This script does that split after each build.
 *
 * Usage: node scripts/wrap-main.mjs [--check]
 */
import { copyFileSync, existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const MAIN = path.join(ROOT, "main.js");
const BUNDLE = path.join(ROOT, "bundle.cjs");
const BOOTSTRAP = path.join(ROOT, "scripts", "plugin-bootstrap.cjs");
const MARKER = "class BootstrapPlugin extends Plugin";

if (!existsSync(MAIN)) {
	console.error("缺少 main.js —— 先运行 esbuild 构建");
	process.exit(1);
}
if (!existsSync(BOOTSTRAP)) {
	console.error("缺少 scripts/plugin-bootstrap.cjs");
	process.exit(1);
}

const size = statSync(MAIN).size;
const text = readFileSync(MAIN, "utf8");
if (size < 1024 * 1024 && text.includes(MARKER)) {
	if (!existsSync(BUNDLE)) {
		console.error("main.js 已是 bootstrap，但 bundle.cjs 不存在");
		process.exit(1);
	}
	console.log(`main.js 已是 bootstrap，bundle.cjs ${(statSync(BUNDLE).size / 1048576).toFixed(1)}MB`);
	process.exit(0);
}

if (process.argv.includes("--check")) {
	console.error("main.js 仍是完整 bundle —— 启动会被 Obsidian 判定加载过慢");
	process.exit(1);
}

copyFileSync(MAIN, BUNDLE);
copyFileSync(BOOTSTRAP, MAIN);
console.log(
	`main.js -> bootstrap (${(statSync(MAIN).size / 1024).toFixed(0)}KB), ` +
		`bundle.cjs ${(statSync(BUNDLE).size / 1048576).toFixed(1)}MB`,
);
