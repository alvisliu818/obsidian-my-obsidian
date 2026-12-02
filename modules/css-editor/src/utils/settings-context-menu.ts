import type { App } from "obsidian";
import { CssFile } from "src/CssFile";
import type CssEditorPlugin from "src/main";
import { handleError } from "src/utils/handle-error";
import { openSnippetInCodeEditor } from "src/utils/workspace-helpers";

/**
 * 给「设置 → 外观 → CSS 样式代码片段」的原生列表补一个右键「编辑」入口。
 *
 * 这段 UI 属于 Obsidian 核心设置页，且 1.15 起设置会开在独立的弹出窗口里；
 * 插件的 `document` 是主窗口，直接在 document 上挂 contextmenu 收不到设置
 * 窗口的事件。这里轮询 `app.setting.win`，在设置窗口的 document 上绑定一次
 * 捕获阶段监听，再按当前页面标题/行结构限定只处理 CSS 片段行。
 *
 * 不使用 Obsidian `Menu`：它的 presenter 固定挂在主窗口，菜单会出现在主窗口
 * 而不是设置窗口。这里在设置窗口内自绘一个 `.menu` 兼容样式的轻量菜单。
 */
type SettingHost = {
	win?: Window;
	isOpen?: boolean;
	close?: () => void;
};

type PluginLifecycle = Pick<CssEditorPlugin, "app" | "register" | "registerInterval">;

const MENU_CLASS = "css-editor-settings-menu";

function settingHost(app: App): SettingHost | undefined {
	return (app as unknown as { setting?: SettingHost }).setting;
}

function isCssSnippetPage(row: HTMLElement): boolean {
	const page = row.closest(".setting-page");
	const title = page?.querySelector(".setting-page-title")?.textContent?.trim() ?? "";
	return /css/i.test(title) && /(片段|snippet)/i.test(title);
}

function snippetFromRow(app: App, row: HTMLElement): CssFile | null {
	if (!isCssSnippetPage(row)) return null;
	const name = row.querySelector(".setting-item-name")?.textContent?.trim();
	if (!name) return null;
	const file = new CssFile(name);
	// `app.customCss.snippets` 在核心设置里是**不带扩展名**的 basename
	// （如「【背景】默认笔记背景」），而 CssFile.name 一定带 `.css`；
	// 两边都归一成 CssFile.name 再比较，兼容不同版本给不给扩展名。
	const known = app.customCss?.snippets?.some(
		(snippet) => new CssFile(snippet).name.toLowerCase() === file.name.toLowerCase(),
	);
	return known ? file : null;
}

function addPencilIcon(doc: Document): SVGSVGElement {
	const ns = "http://www.w3.org/2000/svg";
	const svg = doc.createElementNS(ns, "svg");
	for (const [name, value] of Object.entries({
		width: "16",
		height: "16",
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		"stroke-width": "2",
		"stroke-linecap": "round",
		"stroke-linejoin": "round",
	})) {
		svg.setAttribute(name, value);
	}
	for (const d of ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"]) {
		const path = doc.createElementNS(ns, "path");
		path.setAttribute("d", d);
		svg.appendChild(path);
	}
	return svg;
}

function showEditMenu(app: App, file: CssFile, evt: MouseEvent): void {
	const target = evt.target as HTMLElement | null;
	const doc = target?.ownerDocument ?? document;
	const win = doc.defaultView;
	if (!win) return;

	doc.querySelector(`.${MENU_CLASS}`)?.remove();

	const menu = doc.createElement("div");
	menu.className = `menu ${MENU_CLASS}`;
	menu.setAttribute("role", "menu");
	Object.assign(menu.style, {
		position: "fixed",
		zIndex: "10000",
		minWidth: "150px",
		padding: "4px",
		background: "var(--background-primary)",
		border: "1px solid var(--background-modifier-border)",
		borderRadius: "var(--radius-m, 8px)",
		boxShadow: "var(--shadow-s, 0 4px 16px rgba(0, 0, 0, 0.2))",
	});

	const item = doc.createElement("div");
	item.className = "menu-item";
	item.setAttribute("role", "menuitem");
	item.tabIndex = 0;
	Object.assign(item.style, {
		display: "flex",
		alignItems: "center",
		gap: "8px",
		padding: "7px 10px",
		borderRadius: "var(--radius-s, 6px)",
		cursor: "pointer",
		color: "var(--text-normal)",
		fontFamily: "var(--font-interface)",
		fontSize: "var(--font-ui-medium, 14px)",
	});
	item.append(addPencilIcon(doc));
	const title = doc.createElement("span");
	title.className = "menu-item-title";
	title.textContent = "编辑";
	item.append(title);
	menu.append(item);
	doc.body.append(menu);

	const rect = menu.getBoundingClientRect();
	const pad = 8;
	menu.style.left = `${Math.max(pad, Math.min(evt.clientX, win.innerWidth - rect.width - pad))}px`;
	menu.style.top = `${Math.max(pad, Math.min(evt.clientY, win.innerHeight - rect.height - pad))}px`;

	let closed = false;
	const cleanup = (): void => {
		if (closed) return;
		closed = true;
		menu.remove();
		doc.removeEventListener("pointerdown", onPointerDown, true);
		doc.removeEventListener("keydown", onKeyDown, true);
		win.removeEventListener("blur", cleanup);
	};
	const onPointerDown = (event: Event): void => {
		if (!menu.contains(event.target as Node)) cleanup();
	};
	const onKeyDown = (event: KeyboardEvent): void => {
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			cleanup();
		}
	};
	doc.addEventListener("pointerdown", onPointerDown, true);
	doc.addEventListener("keydown", onKeyDown, true);
	win.addEventListener("blur", cleanup);

	const run = (): void => {
		cleanup();
		try {
			const setting = settingHost(app);
			if (setting?.isOpen) setting.close?.();
		} catch {
			/* 设置窗口可能已关闭 */
		}
		openSnippetInCodeEditor(app, file, true).catch((err) => {
			handleError(err, "Failed to open CSS file.");
		});
	};
	item.addEventListener("click", (event) => {
		event.preventDefault();
		event.stopPropagation();
		run();
	});
	item.addEventListener("keydown", (event) => {
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			event.stopPropagation();
			run();
		}
	});
	item.focus();
}

function onSettingsContextMenu(app: App, evt: MouseEvent): void {
	const target = evt.target as HTMLElement | null;
	const row = target?.closest<HTMLElement>(".setting-item.mod-toggle");
	if (!row) return;
	const file = snippetFromRow(app, row);
	if (!file) return;
	evt.preventDefault();
	evt.stopPropagation();
	showEditMenu(app, file, evt);
}

export function installSnippetSettingsContextMenu(plugin: PluginLifecycle): void {
	const app = plugin.app;
	const seen = new WeakSet<Document>();

	const bind = (): void => {
		const doc = settingHost(app)?.win?.document;
		if (!doc || seen.has(doc)) return;
		seen.add(doc);
		const handler = (evt: MouseEvent): void => onSettingsContextMenu(app, evt);
		doc.addEventListener("contextmenu", handler, true);
		plugin.register(() => {
			doc.removeEventListener("contextmenu", handler, true);
			doc.querySelector(`.${MENU_CLASS}`)?.remove();
		});
	};

	// 设置窗口是按需打开的；轮询比 monkey-patch app.setting.open 更稳，
	// 也不会影响 Obsidian 自己的设置窗口生命周期。
	plugin.registerInterval(window.setInterval(bind, 500));
	bind();
}
