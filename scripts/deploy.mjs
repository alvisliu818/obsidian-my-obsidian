/**
 * Deploy the merged plugin into a vault.
 *
 * What has to travel, and why:
 *
 *  - main.js / manifest.json / styles.css — the plugin itself.
 *  - pty-helper/ — the logseq module's terminal needs a real OS pty, which
 *    means a native module (node-pty). That cannot be bundled into main.js,
 *    so it lives in its own folder that a system node.exe spawns. It is NOT
 *    in git (platform binaries); this script takes it from wherever it
 *    already lives — the old logseq plugin folder, or the obsidian-myterminal
 *    repo next to this one (same helper, .pdb stripped) — and copies it next
 *    to the merged plugin.
 *
 * Without that second step the terminal comes up as an empty box with
 * "PTY helper 启动失败" in it, which is exactly how the bug looked before the
 * view started reporting its real shell instead of a hard-coded "PowerShell".
 *
 * Usage:
 *   node scripts/deploy.mjs --vault "<库路径>" [--from "<旧 logseq 插件目录>"]
 */
import { existsSync, mkdirSync, cpSync, copyFileSync, rmSync, readdirSync, readFileSync, openSync, writeSync, closeSync, fsyncSync, renameSync, unlinkSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const vaultFlag = args.indexOf("--vault");
const fromFlag = args.indexOf("--from");
const VAULT = (vaultFlag >= 0 ? args[vaultFlag + 1] : process.env.OBSIDIAN_VAULT) ?? "";

if (!VAULT) {
	console.error(
		'需要指定库路径：\n  node scripts/deploy.mjs --vault "E:\\\\你的库"\n或设置环境变量 OBSIDIAN_VAULT。',
	);
	process.exit(1);
}

// --only main.js,styles.css —— 增量部署:只替换列出的单文件,跳过所有
// 目录段(basedpyright/pty-helper/monaco-workers/better-sqlite3)。主库日常
// 更新用:那些大目录早就在位且不随功能改动,网盘上重写它们只有风险没收益。
const onlyFlag = args.indexOf("--only");
const only = onlyFlag >= 0
	? (args[onlyFlag + 1] || "").split(",").map((s) => s.trim()).filter(Boolean)
	: null;
const wanted = (f) => !only || only.includes(f);

const failures = [];

/**
 * 原子写单文件:tmp 落盘 + fsync + rename 替换 + sha256 回读校验。
 *
 * 为什么不用 cpSync:主库在百度网盘同步目录里,minifilter 对**原地直写**
 * 会把 main.js 写成全零块(实测损坏过)。tmp+rename 让同步器只看到一次
 * 原子替换;回读校验兜底,不一致立刻报错,不把哑弹留在库里。
 */
function atomicWriteFile(src, dst) {
	const label = path.basename(dst);
	const data = readFileSync(src);
	const want = createHash("sha256").update(data).digest("hex");
	const tmp = `${dst}.deploy-tmp-${process.pid}`;
	const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
	for (let attempt = 1; attempt <= 2; attempt++) {
		let fd = -1;
		try {
			fd = openSync(tmp, "w");
			writeSync(fd, data);
			fsyncSync(fd);
		} finally {
			if (fd >= 0) closeSync(fd);
		}
		try {
			renameSync(tmp, dst);
		} catch (e) {
			try { unlinkSync(tmp); } catch { /* 下次覆盖 */ }
			// 运行中的 Obsidian 可能短暂锁目标文件:退避后重试一次
			if (attempt === 1 && /EBUSY|EPERM|EACCES/i.test(String(e?.code || "") + String(e?.message || ""))) {
				wait(1500);
				continue;
			}
			failures.push(`${label}: ${e?.message || e}`);
			console.error(`  ! ${label} 写入失败: ${e?.message || e}`);
			return false;
		}
		const got = createHash("sha256").update(readFileSync(dst)).digest("hex");
		if (got !== want) {
			failures.push(`${label}: sha256 回读不一致 (want ${want.slice(0, 8)}, got ${got.slice(0, 8)})`);
			console.error(`  ! ${label} sha256 回读不一致 —— 网盘写入不可信,请重试`);
			return false;
		}
		console.log(`  ${label}  (sha256 ${want.slice(0, 8)} ✓)`);
		return true;
	}
	return false;
}

const ROOT = path.resolve(import.meta.dirname, "..");
const TARGET = path.join(VAULT, ".obsidian", "plugins", "obsidian-my-obsidian");

if (!existsSync(TARGET)) mkdirSync(TARGET, { recursive: true });

for (const f of ["main.js", "manifest.json", "styles.css"]) {
	if (!wanted(f)) continue;
	const src = path.join(ROOT, f);
	if (!existsSync(src)) {
		console.error(`缺少 ${f} —— 先 pnpm run build`);
		process.exit(1);
	}
	atomicWriteFile(src, path.join(TARGET, f));
}

// Tine 常驻内核二进制：模块自己 cargo build 的产物，没编内核的机器可以没有。
// 内容相同就跳过（运行中的内核会锁住 exe），复制失败只警告不中断部署。
if (wanted("tine-kernel.exe")) {
	const kernelSrc = path.join(ROOT, "modules", "tine-kernel", "target", "release", "tine-kernel.exe");
	const kernelDst = path.join(TARGET, "tine-kernel.exe");
	if (existsSync(kernelSrc)) {
		try {
			const bytes = readFileSync(kernelSrc);
			const same = existsSync(kernelDst) && readFileSync(kernelDst).equals(bytes);
			if (same) {
				console.log("  tine-kernel.exe  (unchanged)");
			} else {
				copyFileSync(kernelSrc, kernelDst);
				console.log(`  tine-kernel.exe  (sha256 ${createHash("sha256").update(bytes).digest("hex").slice(0, 8)})`);
			}
		} catch (error) {
			console.warn(`  tine-kernel.exe skipped: ${error.message}`);
		}
	}
}

// ---- Blue Topaz 主题资源 ----
// 主题不是插件，theme.css 不打进 main.js：模块设置页按需读取
// <插件目录>/blue-topaz/theme.css，再写入 .obsidian/themes/Blue Topaz/。
// 漏部署 = 设置页点「安装」报缺少资源；日常 --only main.js,styles.css 不会
// 重写这 1.6MB，首次安装或主题升级时用全量部署或 --only blue-topaz/theme.css。
if (wanted("blue-topaz/theme.css")) {
	const btDir = path.join(ROOT, "modules", "blue-topaz");
	for (const f of ["theme.css", "manifest.json"]) {
		const src = path.join(btDir, f);
		if (!existsSync(src)) {
			console.error(`缺少 modules/blue-topaz/${f} —— Blue Topaz 主题无法安装`);
			process.exit(1);
		}
		mkdirSync(path.join(TARGET, "blue-topaz"), { recursive: true });
		atomicWriteFile(src, path.join(TARGET, "blue-topaz", f));
	}
}

// ---- Blue Topaz Snippets ----
// 可选片段单独部署到 <插件目录>/blue-topaz/Snippets/；模块「安装 / 更新
// Snippets」再复制到 .obsidian/snippets/。不随 --only main.js,styles.css 走，
// 因为其中字体片段就 1.5MB。
if (!only || wanted("blue-topaz/Snippets")) {
	const snippetsSrc = path.join(ROOT, "modules", "blue-topaz", "Snippets");
	if (!existsSync(snippetsSrc)) {
		console.warn("  ! 缺少 modules/blue-topaz/Snippets/ —— 设置页将没有可选片段");
	} else {
		const files = readdirSync(snippetsSrc).filter((f) => f.toLowerCase().endsWith(".css"));
		mkdirSync(path.join(TARGET, "blue-topaz", "Snippets"), { recursive: true });
		for (const f of files) {
			atomicWriteFile(path.join(snippetsSrc, f), path.join(TARGET, "blue-topaz", "Snippets", f));
		}
		console.log(`  blue-topaz/Snippets (${files.length} 个片段)`);
	}
}

// ---- OnlyOffice runtime attachments ----
// 模块的本地 HTML 服务从 manifest.dir 读 embedded-editor.html；新建文档时
// 从 <插件目录>/assets/Start.{docx,xlsx,pptx} 取模板。它们不进 main.js，
// 漏部署 = 编辑器空白 / 新建文档提示找不到模板（2026-12-02 收编时核对）。
if (!only) {
	const ooDir = path.join(ROOT, "modules", "onlyoffice");
	const html = path.join(ooDir, "embedded-editor.html");
	if (existsSync(html)) {
		atomicWriteFile(html, path.join(TARGET, "embedded-editor.html"));
	} else {
		console.warn("  ! 缺少 modules/onlyoffice/embedded-editor.html —— OnlyOffice 视图会空白");
	}
	const ooAssets = path.join(ooDir, "assets");
	if (existsSync(ooAssets)) {
		mkdirSync(path.join(TARGET, "assets"), { recursive: true });
		for (const f of readdirSync(ooAssets)) {
			if (!/^Start\.(docx|xlsx|pptx)$/i.test(f)) continue;
			atomicWriteFile(path.join(ooAssets, f), path.join(TARGET, "assets", f));
		}
	} else {
		console.warn("  ! 缺少 modules/onlyoffice/assets/ —— 新建 OnlyOffice 文档将没有模板");
	}
}

// ---- Tine 前端资源 ----
// 视图是独立 iframe，前端由模块自己的 Vite 构建到 web-dist，再从
// <manifest.dir>/tine-outline-editor/web-dist 由本地回环 HTTP 服务读取。
// 这几个文件不进 main.js，漏部署 = 视图提示「前端尚未构建或部署」。
if (!only || only.includes("tine-web")) {
	const tineDist = path.join(ROOT, "modules", "tine-outline-editor", "web-dist");
	const tineTarget = path.join(TARGET, "tine-outline-editor", "web-dist");
	if (existsSync(path.join(tineDist, "index.html"))) {
		rmSync(tineTarget, { recursive: true, force: true });
		cpSync(tineDist, tineTarget, { recursive: true });
		console.log("  tine-outline-editor/web-dist/");
	} else {
		console.warn(
			"  ! 缺少 modules/tine-outline-editor/web-dist/ —— Tine 大纲编辑器会提示前端未构建"
		);
	}
}

// ---- Monaco 运行时资源 ----
// logseq 模块现在用 Monaco(开源 VS Code 内核)做代码编辑器。Monaco 的 worker
// 与 CSS 不能打进 main.js:worker 要经 `new Worker(app:// URL)` 起(且 app://
// 跨源,得用 blob 包 importScripts),CSS 则因为 Obsidian 的 CSP 不含 app:// 的
// style-src,`<link rel=stylesheet>` 会被拦(控制台 security error),只能读内容
// 注入内联 <style>。两者都在插件目录里按 manifest.dir 相对路径取。
// 漏了它们 = Monaco 布局 CSS 全不生效、worker 起不来,表现为编辑器堆叠/无高亮。
if (!only) {
	for (const f of ["monaco.css"]) {
		const src = path.join(ROOT, "modules", "md-editor", f);
		if (!existsSync(src)) {
			console.error(`缺少 modules/md-editor/${f} —— Monaco 样式不会生效`);
			process.exit(1);
		}
		atomicWriteFile(src, path.join(TARGET, f));
	}
	{
		const src = path.join(ROOT, "modules", "md-editor", "monaco-workers");
		if (!existsSync(src)) {
			console.error("缺少 modules/md-editor/monaco-workers/ —— Monaco worker 起不来");
			process.exit(1);
		}
		cpSync(src, path.join(TARGET, "monaco-workers"), { recursive: true });
		console.log(`  monaco-workers/`);
	}
}

// ---- basedpyright(语言服务；宿主 = modules/code-editor 的 lsp/，2026-10-27 拆分)----
// 块内代码块的语言服务走这个:随插件部署,启动时不依赖 PATH / 网络 / uv。
// 整个 basedpyright 目录都要带 —— dist/pyright-langserver.js 运行时读
// 同目录的 typeshed-fallback(lspHost 的 resolvePyrightLaunch 优先用它)。
// 36MB,和 pty-helper 一样不进 git。
if (!only) {
	// pnpm（2026-11-23 迁移）：basedpyright 是直连依赖，node_modules 常规解析
	// 即可（require.resolve 返回 .pnpm 真实目录，整目录复制照旧）。
	let basedpyrightDir;
	try {
		basedpyrightDir = path.dirname(
			createRequire(path.join(ROOT, "package.json")).resolve("basedpyright/package.json"),
		);
	} catch {
		basedpyrightDir = path.join(ROOT, "node_modules", "basedpyright");
	}
	if (!existsSync(basedpyrightDir)) {
		console.error(`缺少 basedpyright 依赖目录(${basedpyrightDir})—— 先 yarn install`);
		process.exit(1);
	}
	cpSync(basedpyrightDir, path.join(TARGET, "basedpyright"), { recursive: true, verbatimSymlinks: true });
	console.log(`  basedpyright/`);
}

// ---- syfe-kernel.py(持久 Python 内核本体)----
// notebook 的「运行」完全依赖它:运行时以子进程拉起这个脚本。它既不是源码
// ( esbuild 只在**独立**构建 jupyter 时才复制到模块根目录)、也必须跟插件同
// 目录,所以这里从源 tools/ 取。漏了它 = 点运行弹「内核不可用」,工具栏
// 内核状态 hover 显示「找不到内核脚本」。
if (wanted("syfe-kernel.py")) {
	const src = path.join(ROOT, "modules", "jupyter", "tools", "syfe-kernel.py");
	if (!existsSync(src)) {
		console.error("缺少 modules/jupyter/tools/syfe-kernel.py —— notebook 无法运行单元格");
		process.exit(1);
	}
	atomicWriteFile(src, path.join(TARGET, "syfe-kernel.py"));
}

// ---- pty-helper (the terminal's native helper) ----
// Where to look for it, in order: an explicit --from, then any old logseq
// plugin folder in the same vault (the merge was installed alongside them),
// then the obsidian-myterminal repo sitting next to this one — it carries the
// same helper with the .pdb debug symbols already stripped (3.8M instead of
// 31M; the symbols are build artifacts, never loaded at runtime).
if (!only) {
	const candidates = [];
	if (fromFlag >= 0 && args[fromFlag + 1]) candidates.push(args[fromFlag + 1]);
	for (const dir of ["obsidian-logseq", "obsidian-logseq-public"]) {
		candidates.push(path.join(VAULT, ".obsidian", "plugins", dir));
	}
	candidates.push(path.resolve(ROOT, "..", "obsidian-myterminal"));

	let helper = null;
	for (const c of candidates) {
		if (existsSync(path.join(c, "pty-helper", "pty-helper.js"))) {
			helper = path.join(c, "pty-helper");
			break;
		}
	}

	if (helper) {
		// 找到源就整体替换：cpSync 不删源里没有的文件，不清掉目标里的旧 .pdb
		// 副本会永远比源胖 24MB。
		rmSync(path.join(TARGET, "pty-helper"), { recursive: true, force: true });
		cpSync(helper, path.join(TARGET, "pty-helper"), { recursive: true });
		console.log(`  pty-helper/  ← ${helper}`);
	} else if (existsSync(path.join(TARGET, "pty-helper", "pty-helper.js"))) {
		// 目标已有一份（上次部署带过来的）——够了，别再喊。
		console.log("  pty-helper/ 已在目标目录（未找到源，跳过）");
	} else {
		console.warn(
			"  ! 没找到 pty-helper（终端会打不开）。用 --from 指定旧 logseq 插件目录，\n" +
				"    或手动把 pty-helper/ 拷到插件目录下。",
		);
	}
}

// ---- MyKernel(内核) + better-sqlite3 边车 ----
// 守护进程是独立 node 进程,无 PnP——better-sqlite3(原生模块,FTS5 预编译)
// 以传统 node_modules 布局放插件目录,从 unplugged 取(构建产物不进 git)。

/**
 * 内核换血（R2b,kernel-separation-design.md §6.6）:常驻内核持有的是**已加载
 * 进内存的旧代码**——部署新 index-daemon.cjs 后主动停掉它,下次 Obsidian
 * 启动（或运行中的客户端退避重启）自动 spawn 新版。发现文件在
 * <dbDir>/kernel-*.json（dbDir 取 data.json 的 sqliteDbDir,缺省 =
 * unified-index 默认目录）;vault 不匹配的内核不动（别库的）。运行中的
 * Obsidian 侧:SSE 断 → onExit → 退避重启 → 探活失败 → spawn 新内核,
 * 秒级热换血,用户无感。
 */
async function shutdownDeployedKernels() {
	const dirs = new Set();
	try {
		const data = JSON.parse(readFileSync(path.join(TARGET, "data.json"), "utf8"));
		const d = String(data?.sqliteDbDir || "").trim().replace(/[\\/]+$/, "");
		if (d) dirs.add(d);
	} catch { /* 无 data.json（新库）——只用默认目录 */ }
	dirs.add("E:/HOME/Runtime/unified-index");
	const norm = (p) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, "");
	const wantVault = norm(VAULT);
	let stopped = 0;
	for (const dir of dirs) {
		let files = [];
		try {
			files = readdirSync(dir).filter((f) => /^kernel-.*\.json$/.test(f));
		} catch { continue; }
		for (const f of files) {
			let disc;
			try {
				disc = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
			} catch { continue; }
			if (disc?.proto !== 2 || typeof disc?.port !== "number" || typeof disc?.token !== "string") continue;
			if (disc.vault && norm(disc.vault) !== wantVault) continue;
			try {
				const ctl = new AbortController();
				const t = setTimeout(() => ctl.abort(), 1500);
				const pong = await fetch(`http://127.0.0.1:${disc.port}/ping`, {
					headers: { "x-kernel-token": disc.token },
					signal: ctl.signal,
				});
				clearTimeout(t);
				if (!pong.ok) continue;
				const ctl2 = new AbortController();
				const t2 = setTimeout(() => ctl2.abort(), 3000);
				await fetch(`http://127.0.0.1:${disc.port}/shutdown`, {
					method: "POST",
					headers: { "x-kernel-token": disc.token },
					signal: ctl2.signal,
				});
				clearTimeout(t2);
				stopped++;
				console.log(`  内核已停旧版 (pid ${disc.pid}) —— 新版于下次启动/退避重启生效`);
			} catch { /* 已死/不可达,跳过 */ }
		}
	}
	return stopped;
}

if (wanted("MyKernel.cjs")) {
	const kernelJs = path.join(ROOT, "MyKernel.cjs");
	if (existsSync(kernelJs)) {
		const ok = atomicWriteFile(kernelJs, path.join(TARGET, "MyKernel.cjs"));
		if (ok) await shutdownDeployedKernels();
	} else {
		console.warn("  ! 缺少 MyKernel.cjs(先 yarn node esbuild.mjs production)");
	}
}

// ---- 托盘 helper（R2c）:systray2 JS 已打进 index-daemon.cjs,这里只补平台
// 二进制。helper 经 __dirname/traybin 解析=bundle 所在插件目录。
if (!only) {
	const binName =
		process.platform === "win32"
			? "tray_windows_release.exe"
			: process.platform === "darwin"
				? "tray_darwin_release"
				: "tray_linux_release";
	let trayBinSrc = null;
	try {
		// pnpm（2026-11-23 迁移）：直连依赖 node_modules/systray2 常规解析。
		trayBinSrc = path.join(
			path.dirname(createRequire(path.join(ROOT, "package.json")).resolve("systray2/package.json")),
			"traybin",
			binName,
		);
	} catch { /* 解析不到就报缺 */ }
	// 复制守则（2026-11-05 实测）：换血钩子停旧内核后,运行中 Obsidian 的客户端
	// 会在 ~1s 内 respawn 新内核+helper 并**重新锁住 exe**——直接 copyFileSync
	// 会 EBUSY 且炸掉整个部署。守则：内容相同即跳过（二进制基本不变）+ EBUSY
	// 退避重试 + 失败只警告不中断（图标等后续步骤必须继续跑）。
	const copyExeSafe = (src, dst, label) => {
		try {
			if (
				existsSync(dst) &&
				createHash("sha256").update(readFileSync(dst)).digest("hex") ===
					createHash("sha256").update(readFileSync(src)).digest("hex")
			) {
				console.log(`  ${label}  (unchanged, skip)`);
				return true;
			}
		} catch { /* 读不了就强制试复制 */ }
		const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
		for (let attempt = 1; attempt <= 3; attempt++) {
			try {
				copyFileSync(src, dst);
				console.log(`  ${label}`);
				return true;
			} catch (e) {
				if (attempt < 3) wait(1200);
				else {
					console.warn(`  ! ${label} 复制失败(被运行中的 helper/内核锁定,本次跳过): ${e?.message || e}`);
					return false;
				}
			}
		}
		return false;
	};
	if (trayBinSrc && existsSync(trayBinSrc)) {
		mkdirSync(path.join(TARGET, "traybin"), { recursive: true });
		copyExeSafe(trayBinSrc, path.join(TARGET, "traybin", binName), `traybin/${binName}`);
	} else {
		console.warn("  ! systray2 托盘二进制未找到（托盘不可用,内核无头继续）——先 pnpm add systray2");
	}
	// 托盘图标（R2c）:kernelTray.ts 从 <bundle 目录>/assets/kernel.ico 读——
	// 漏了它托盘静默禁用（icon missing → null,2026-11-05 实测教训）。
	const iconSrc = path.join(ROOT, "assets", "kernel.ico");
	if (existsSync(iconSrc)) {
		mkdirSync(path.join(TARGET, "assets"), { recursive: true });
		copyFileSync(iconSrc, path.join(TARGET, "assets", "kernel.ico"));
		console.log("  assets/kernel.ico");
	} else {
		console.warn("  ! 缺少 assets/kernel.ico（托盘将禁用）");
	}
}

// ---- Sync Engine 运行时模块（s3/encryption/webdav/...）----
// Sync Engine 的后端不是宿主 bundle 的一部分：它按 magic bytes 扫描
// `<插件目录>/modules/*.js` 发现并加载。dist/modules 里是上游发布的、带
// integrity 的官方模块；漏部署 = 设置页只有“模块管理”，没有任何可用后端。
// 只覆盖比目标旧的模块，用户自行升级过的更高版本保持不动。
if (wanted("sync-engine-modules")) {
	const modSrc = path.join(ROOT, "modules", "sync-engine", "dist", "modules");
	const modDst = path.join(TARGET, "modules");
	if (existsSync(modSrc)) {
		mkdirSync(modDst, { recursive: true });
		const versionOf = (file) => {
			try {
				const magic = /^\s*\/\*!([\s\S]*?)\*\//.exec(readFileSync(file, "utf8"))?.[1] ?? "";
				return /^version:\s*(.+)$/m.exec(magic)?.[1]?.trim() ?? "";
			} catch {
				return "";
			}
		};
		const cmp = (a, b) => {
			const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
			const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
			for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
				if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
			}
			return 0;
		};
		for (const f of readdirSync(modSrc).filter((name) => name.endsWith(".js"))) {
			const src = path.join(modSrc, f);
			const dst = path.join(modDst, f);
			const srcVersion = versionOf(src);
			const dstVersion = existsSync(dst) ? versionOf(dst) : "";
			if (dstVersion && srcVersion && cmp(dstVersion, srcVersion) > 0) {
				console.log(`  modules/${f}  (目标版本 ${dstVersion} > 随包 ${srcVersion}，保留)`);
				continue;
			}
			if (dstVersion && srcVersion && cmp(dstVersion, srcVersion) === 0) {
				console.log(`  modules/${f}  (unchanged, skip)`);
				continue;
			}
			atomicWriteFile(src, dst);
		}
	} else {
		console.warn("  ! 缺少 modules/sync-engine/dist/modules —— 同步后端不可用");
	}
}

// ---- 懒加载分包（lazy/*.js：重依赖模块首次触碰才 require 的次级 bundle）----
if (wanted("lazy")) {
	const lazyDir = path.join(ROOT, "lazy");
	if (existsSync(lazyDir)) {
		cpSync(lazyDir, path.join(TARGET, "lazy"), { recursive: true });
		console.log("  lazy/");
	}
}

if (!only) {
	// pnpm（2026-11-23 迁移）：better-sqlite3 直连依赖，node_modules 常规解析
	//（require.resolve 返回 .pnpm 真实目录），旧 unplugged 目录猜测整段删除。
	let bs3Dir = null;
	try {
		bs3Dir = path.dirname(
			createRequire(path.join(ROOT, "package.json")).resolve("better-sqlite3/package.json"),
		);
	} catch { /* 依赖缺失,走目录猜测 */ }
	if (bs3Dir && existsSync(bs3Dir)) {
	const src = bs3Dir;
	const dst = path.join(TARGET, "node_modules", "better-sqlite3");
	// 换血竞态守则（copyExeSafe 同款,2026-11-05 第二次踩实）：部署钩子停旧内核
	// 后,运行中 Obsidian 的旧客户端 ~1s 内 respawn 新内核,**重新锁住
	// better_sqlite3.node** → rmSync EPERM 直接炸掉整个 deploy。而边车内容几乎
	// 从不变——.node 哈希一致就整段跳过;真要升级且被锁:警告不中断（本次沿用
	// 旧边车跑,下轮部署内核自然解锁后补齐;rm 可能已删部分 JS 文件,cpSync 会
	// 尽力补回,极端情况下新旧混杂——重跑一次部署即收敛）。
	const bs3Node = path.join("build", "Release", "better_sqlite3.node");
	const shaOf = (p) => {
		try {
			return createHash("sha256").update(readFileSync(p)).digest("hex");
		} catch {
			return null;
		}
	};
	const srcNode = shaOf(path.join(src, bs3Node));
	// 完整性哨兵（2026-11-07）：.node 哈希一致但 bindings/file-uri-to-path 缺
	// 入口文件 = 历史某次部署中途残缺——skip 会把残缺状态永久固化（内核每次
	// spawn 都静默降级 node:sqlite 无 FTS5）。有缺件就不 skip,走重装补齐。
	const sidecarComplete = (relDir) => {
		for (const f of ["index.js", "package.json"]) {
			if (!existsSync(path.join(dst, relDir, f))) return false;
		}
		return true;
	};
	const complete =
		srcNode !== null &&
		srcNode === shaOf(path.join(dst, bs3Node)) &&
		sidecarComplete(path.join("bindings")) &&
		sidecarComplete(path.join("file-uri-to-path"));
	if (complete) {
		console.log("  node_modules/better-sqlite3  (unchanged, skip)");
	} else {
		try {
			rmSync(dst, { recursive: true, force: true });
		} catch (e) {
			console.warn(`  ! better-sqlite3 边车被运行中内核锁定,rm 不完整(继续尽力覆盖): ${e?.message || e}`);
		}
		try {
			cpSync(src, dst, {
				recursive: true,
				// 只带运行时需要的:lib/index/package.json + 编译产物。prebuild-install
				// 是装包期工具,deps/** 是 sqlite 源码(几 MB),都不要。
				filter: (f) => {
					const rel = path.relative(src, f).split(path.sep).join("/");
					return (
						rel === "" ||
						rel === "package.json" ||
						rel === "index.js" ||
						rel === "LICENSE" ||
						rel === "lib" ||
						rel === "build" ||
						rel.startsWith("lib/") ||
						rel.startsWith("build/") ||
						rel.startsWith("deps/license")
					);
				},
			});
			console.log("  node_modules/better-sqlite3");
		} catch (e) {
			console.warn(`  ! better-sqlite3 边车复制失败(内核锁着旧 .node,本次沿用旧边车,稍后重跑部署收敛): ${e?.message || e}`);
		}
	}
	// better-sqlite3 的运行时依赖 bindings(定位 .node)与 file-uri-to-path——
	// pnpm（2026-11-23 迁移）：从 better-sqlite3 自己的 package.json 解析
	//（.pnpm 虚拟 store 内互查），不再读 yarn cache zip。
	let bindingsDir = null;
	try {
		bindingsDir = path.dirname(
			createRequire(path.join(src, "package.json")).resolve("bindings/package.json"),
		);
	} catch { /* 解析不到=未安装 */ }
	if (bindingsDir && existsSync(bindingsDir)) {
		const bDst = path.join(TARGET, "node_modules", "bindings");
		rmSync(bDst, { recursive: true, force: true });
		cpSync(bindingsDir, bDst, { recursive: true });
		// bindings 的运行时依赖 file-uri-to-path(纯 JS)——从 bindings 自己的
		// package.json 解析（.pnpm 内互查）。
		let f2pDir = null;
		try {
			f2pDir = path.dirname(
				createRequire(path.join(bindingsDir, "package.json")).resolve("file-uri-to-path/package.json"),
			);
		} catch { /* 找不到就报缺 */ }
		if (f2pDir && existsSync(f2pDir)) {
			const fDst = path.join(TARGET, "node_modules", "file-uri-to-path");
			rmSync(fDst, { recursive: true, force: true });
			cpSync(f2pDir, fDst, { recursive: true });
		}
		console.log("  node_modules/better-sqlite3 + bindings  (FTS5)");
	} else {
		console.warn("  ! bindings 未找到(better-sqlite3 运行时定位 .node 需要)");
	}
	} else {
		console.warn("  ! better-sqlite3 未安装(守护进程将回落 node:sqlite,无 FTS5)");
	}
}

console.log(`\n已部署到 ${TARGET}`);
if (failures.length > 0) {
	console.error(`\n${failures.length} 个文件写入失败:`);
	for (const f of failures) console.error(`  - ${f}`);
	process.exit(1);
}
console.log("如果改动了注册的视图/扩展名，重启 Obsidian 生效。");
