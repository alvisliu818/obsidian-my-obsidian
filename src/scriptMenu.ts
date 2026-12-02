/**
 * 「脚本命令」右键子菜单（用户 2026-12-02）。
 *
 * 需求：右键菜单项展开可选命令，读取 `scripts/obsidian` 下的所有文件作为
 * 命令。目录相对库根，默认 `scripts/obsidian`，可在宿主设置里改。
 *
 * 条目是动态的：每次右键都从 `vault.getFiles()` 过滤，新增/改名/删除后下
 * 一次右键即生效。`.js/.mjs/.cjs` 在 Obsidian 渲染进程内按 QuickAdd 脚本
 * 的约定执行（`module.exports` 函数收到 `{app, quickAddApi, obsidian, ...}`，
 * 这样脚本能直接使用 `app` / `Notice`）；`.py/.ps1/.sh/.bat/.cmd` 走现有
 * code-editor 子进程执行器；其余文件作为普通命令打开。
 */
import * as obsidianApi from "obsidian";
import {
	Notice,
	Platform,
	type App,
	type Menu,
	type MenuItem,
	type TFile,
} from "obsidian";
import { langFromExt, runCode, runFile } from "../modules/code-editor/src/exec/runner";
import { DEFAULT_SCRIPT_MENU_FOLDER } from "./settings";
import type MyObsidianPlugin from "./main";

const MENU_TITLE = "脚本命令";

type SubmenuMenuItem = MenuItem & { setSubmenu(): Menu };

interface ScriptParams {
	app: App;
	quickAddApi: Record<string, unknown>;
	quickadd: Record<string, unknown>;
	obsidian: typeof obsidianApi;
	variables: Map<string, unknown>;
	abort: (reason?: unknown) => never;
}

type ScriptFunction = (params: ScriptParams) => unknown;

function normalizeFolder(raw: string | undefined): string {
	return (raw?.trim() || DEFAULT_SCRIPT_MENU_FOLDER)
		.replace(/\\/g, "/")
		.replace(/^\/+|\/+$/g, "");
}

function extensionOf(path: string): string {
	const dot = path.lastIndexOf(".");
	return dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
}

function listScriptFiles(app: App, folder: string): TFile[] {
	const root = folder.toLowerCase();
	const prefix = `${root}/`;
	return app.vault
		.getFiles()
		.filter((file) => file.path.toLowerCase().startsWith(prefix))
		.sort((a, b) => a.path.localeCompare(b.path, "zh-CN", { numeric: true }));
}

function relativeLabel(folder: string, file: TFile): string {
	return file.path.slice(folder.length + 1);
}

function iconFor(path: string): string {
	const ext = extensionOf(path);
	if (["js", "mjs", "cjs", "jsx", "ts", "tsx"].includes(ext)) return "file-code";
	if (["py", "ps1", "sh", "bash", "zsh", "bat", "cmd"].includes(ext)) return "terminal";
	if (["md", "markdown", "txt"].includes(ext)) return "file-text";
	return "file";
}

function createQuickAddApi(app: App): Record<string, unknown> {
	const plugins = (
		app as unknown as {
			plugins?: { plugins?: Record<string, unknown> };
		}
	).plugins?.plugins;
	const quickAdd = plugins?.quickadd as { api?: unknown } | undefined;
	const base =
		quickAdd?.api && typeof quickAdd.api === "object"
			? (quickAdd.api as Record<string, unknown>)
			: {};
	const api: Record<string, unknown> = { ...base };
	if (typeof api.newNotice !== "function") {
		api.newNotice = (message: string, timeout?: number): void => {
			new Notice(message, timeout);
		};
	}
	return api;
}

function callableExport(value: unknown): ScriptFunction | null {
	if (typeof value === "function") return value as ScriptFunction;
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		if (typeof record.default === "function") return record.default as ScriptFunction;
		if (typeof record.run === "function") return record.run as ScriptFunction;
	}
	return null;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function runInAppJavaScript(app: App, file: TFile): Promise<void> {
	const code = await app.vault.read(file);
	const moduleObject: { exports: unknown } = { exports: {} };
	const exportsObject = moduleObject.exports;
	const quickAddApi = createQuickAddApi(app);
	const nodeRequire = (id: string): unknown => {
		const runtimeRequire = (globalThis as { require?: (moduleId: string) => unknown }).require;
		if (!runtimeRequire) throw new Error("当前环境没有 require()");
		return runtimeRequire(id);
	};

	try {
		const runner = new Function(
			"module",
			"exports",
			"require",
			"app",
			"quickAddApi",
			"obsidian",
			"quickadd",
			`${code}\n//# sourceURL=${file.path.replace(/\s+/g, "%20")}`,
		) as unknown as (...args: unknown[]) => unknown;
		runner(
			moduleObject,
			exportsObject,
			nodeRequire,
			app,
			quickAddApi,
			obsidianApi,
			quickAddApi,
		);

		const exported = callableExport(moduleObject.exports);
		if (!exported) {
			new Notice(`脚本「${file.name}」已执行（没有可调用的导出函数）`, 4000);
			return;
		}

		await exported({
			app,
			quickAddApi,
			quickadd: quickAddApi,
			obsidian: obsidianApi,
			variables: new Map<string, unknown>(),
			abort: (reason?: unknown): never => {
				throw reason instanceof Error ? reason : new Error(String(reason ?? "脚本已中止"));
			},
		});
	} catch (error) {
		console.error(`[my-obsidian] 脚本执行失败：${file.path}`, error);
		new Notice(`脚本「${file.name}」执行失败：${errorMessage(error)}`, 10000);
	}
}

function absolutePath(app: App, file: TFile): string | null {
	const adapter = app.vault.adapter as unknown as {
		getFullPath?: (path: string) => string;
		getBasePath?: () => string;
	};
	if (typeof adapter.getFullPath === "function") return adapter.getFullPath(file.path);
	const base = adapter.getBasePath?.();
	return base ? `${base.replace(/[\\/]+$/, "")}/${file.path}` : null;
}

function dirname(path: string): string {
	const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	return slash > 0 ? path.slice(0, slash) : path;
}

function psQuote(path: string): string {
	return path.replace(/'/g, "''");
}

function finishNotice(file: TFile, exitCode: number, chunks: string[]): void {
	const output = chunks.join("").trim();
	const tail = output.length > 800 ? `…\n${output.slice(-800)}` : output;
	new Notice(
		`脚本「${file.name}」${exitCode === 0 ? "完成" : `退出码 ${exitCode}`}${
			tail ? `\n${tail}` : ""
		}`,
		exitCode === 0 ? 5000 : 10000,
	);
}

function runExternalScript(app: App, file: TFile): void {
	const absPath = absolutePath(app, file);
	if (!absPath) {
		new Notice(`无法定位脚本文件：${file.path}`, 6000);
		return;
	}

	const cwd = dirname(absPath);
	const ext = extensionOf(file.path);
	const chunks: string[] = [];
	const onOutput = (chunk: string): void => {
		chunks.push(chunk);
		if (chunks.length > 200) chunks.shift();
	};
	const onExit = (exitCode: number): void => finishNotice(file, exitCode, chunks);

	// PowerShell 的 -File 只接受 .ps1；.bat/.cmd 直接交给 runFile 会被
	// PowerShell 拒绝（“file does not have a '.ps1' extension”）。用临时
	// .ps1 包一层 `& 'path'`，这样路径里的空格/中文都由 PowerShell 处理；
	// .sh/.bash 同理显式交给 bash，而不是被当成 PowerShell 语法解析。
	if (ext === "bat" || ext === "cmd") {
		runCode({
			code: `& '${psQuote(absPath)}'\nexit $LASTEXITCODE`,
			lang: "shell",
			cwd,
			onOutput,
			onExit,
		});
		return;
	}
	if (ext === "sh" || ext === "bash" || ext === "zsh") {
		runCode({
			code: `bash '${psQuote(absPath)}'\nexit $LASTEXITCODE`,
			lang: "shell",
			cwd,
			onOutput,
			onExit,
		});
		return;
	}

	const lang = langFromExt(file.path);
	if (!lang) {
		new Notice(`「${file.name}」没有可用的执行器，已作为普通文件打开。`, 5000);
		void app.workspace.getLeaf("tab").openFile(file);
		return;
	}
	runFile(absPath, lang, cwd, onOutput, onExit);
}

async function executeScript(app: App, file: TFile): Promise<void> {
	const ext = extensionOf(file.path);
	if (ext === "js" || ext === "mjs" || ext === "cjs") {
		await runInAppJavaScript(app, file);
		return;
	}

	const runnable =
		Platform.isDesktopApp &&
		(["py", "ps1", "sh", "bash", "zsh", "bat", "cmd"].includes(ext) ||
			langFromExt(file.path) !== null);
	if (runnable) {
		runExternalScript(app, file);
		return;
	}

	const leaf = app.workspace.getLeaf("tab");
	await leaf.openFile(file);
	new Notice(
		Platform.isDesktopApp
			? `「${file.name}」没有可用的执行器，已作为普通文件打开。`
			: "移动端不支持外部脚本执行，已作为普通文件打开。",
		5000,
	);
}

/**
 * 把「脚本命令」父项 + 文件子菜单追加到给定 Menu。
 * @param showEmpty 无文件时是否仍显示父项（文件树右键显示提示，编辑器右键不占位）。
 */
export function addScriptCommandMenu(
	app: App,
	folder: string,
	menu: Menu,
	showEmpty = true,
): void {
	const root = normalizeFolder(folder);
	const files = listScriptFiles(app, root);
	if (files.length === 0 && !showEmpty) return;

	const folderExists = app.vault.getAbstractFileByPath(root) !== null;
	const title = files.length > 0 ? `${MENU_TITLE} (${files.length})` : MENU_TITLE;

	menu.addItem((item: MenuItem) => {
		item.setTitle(title).setIcon("terminal").setSection("action");
		const submenu = (item as unknown as SubmenuMenuItem).setSubmenu();

		if (files.length === 0) {
			submenu.addItem((child: MenuItem) => {
				child
					.setTitle(
						folderExists ? `目录为空：${root}` : `未找到目录：${root}`,
					)
					.setIcon("folder")
					.setDisabled(true);
			});
			return;
		}

		for (const file of files) {
			submenu.addItem((child: MenuItem) => {
				child
					.setTitle(relativeLabel(root, file))
					.setIcon(iconFor(file.path) as never)
					.onClick(() => {
						void executeScript(app, file);
					});
			});
		}
	});
}

export function registerScriptMenu(host: MyObsidianPlugin): void {
	const folder = (): string => host.settings.scriptMenuFolder ?? DEFAULT_SCRIPT_MENU_FOLDER;
	host.registerEvent(
		host.app.workspace.on("file-menu", (menu: Menu) => {
			addScriptCommandMenu(host.app, folder(), menu, true);
		}),
	);
	host.registerEvent(
		host.app.workspace.on("editor-menu", (menu: Menu) => {
			addScriptCommandMenu(host.app, folder(), menu, false);
		}),
	);
}
