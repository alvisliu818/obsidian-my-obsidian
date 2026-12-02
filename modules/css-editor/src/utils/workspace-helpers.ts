import { App, normalizePath } from "obsidian";
import { CssFile } from "src/CssFile";

/**
 * 宿主版 CSS Editor 不再自带 CodeMirror 视图，CSS 片段统一交给
 * md-editor 注册的 ExternalCodeView（Monaco / Code Editor）打开。
 * 这个文件只负责：算出片段的绝对路径、找到/复用已开的编辑器叶子、
 * 从当前活动编辑器反推片段、删除时关闭对应叶子。
 */
const CODE_EDITOR_VIEW_TYPE = "logseq-external-code";

type AdapterWithFullPath = {
	getFullPath?: (path: string) => string;
	basePath?: string;
};

type ExternalCodeViewLike = {
	getViewType?: () => string;
	abs?: string;
	readOnly?: boolean;
	toggleReadOnlyFromCommand?: () => void;
};

/**
 * 宿主 ExternalCodeView 默认跟随 md-editor 的「以只读模式打开」设置。
 * CSS 片段是来编辑的，不能继承这个默认；这里按视图自己的只读开关纠正，
 * 同时不写回宿主设置（每个标签独立）。
 */
function ensureEditable(leaf: { view: unknown }): void {
	const view = leaf.view as ExternalCodeViewLike | null;
	if (view?.readOnly === true) view.toggleReadOnlyFromCommand?.();
}

function slashPath(value: string): string {
	return value.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/+$/, "");
}

function sameAbs(a: string, b: string): boolean {
	return !!a && !!b && slashPath(a).toLowerCase() === slashPath(b).toLowerCase();
}

function vaultAbs(app: App, vaultPath: string): string {
	const adapter = app.vault.adapter as unknown as AdapterWithFullPath;
	const normalized = normalizePath(vaultPath);
	if (typeof adapter.getFullPath === "function") {
		try {
			return adapter.getFullPath(normalized);
		} catch {
			/* 非 FileSystemAdapter 时走 basePath 兜底 */
		}
	}
	const base = (adapter.basePath ?? "").replace(/[\\/]+$/, "");
	return base ? `${base}/${normalized}` : normalized;
}

export function snippetDirectory(app: App): string {
	return normalizePath(`${app.vault.configDir}/snippets`);
}

export function snippetAbs(app: App, file: CssFile): string {
	return vaultAbs(app, `${snippetDirectory(app)}/${file.name}`);
}

export function snippetFileFromAbs(
	app: App,
	abs: string,
): CssFile | null {
	// 这里对比的是编辑器视图给的**绝对路径**，所以片段目录也必须先转成
	// 绝对路径；拿 vault 相对的 `.obsidian/snippets` 直接比会永远不匹配，
	// 删除/启停命令就会一直判定「当前活动叶子不是 CSS 片段」。
	const dir = slashPath(vaultAbs(app, snippetDirectory(app)));
	const key = slashPath(abs);
	if (key.toLowerCase().indexOf(`${dir.toLowerCase()}/`) !== 0) return null;
	const name = key.slice(dir.length + 1);
	if (!name || name.includes("/") || !name.toLowerCase().endsWith(".css")) {
		return null;
	}
	try {
		return new CssFile(name);
	} catch {
		return null;
	}
}

export async function openSnippetInCodeEditor(
	app: App,
	file: CssFile,
	openInNewTab: boolean,
): Promise<void> {
	const workspace = app.workspace;
	const abs = snippetAbs(app, file);

	for (const leaf of workspace.getLeavesOfType(CODE_EDITOR_VIEW_TYPE)) {
		const state = leaf.getViewState().state as { abs?: string } | undefined;
		const viewAbs = (leaf.view as unknown as ExternalCodeViewLike | null)
			?.abs;
		if (sameAbs(state?.abs ?? viewAbs ?? "", abs)) {
			// 恢复的布局可能把该叶子挂成 deferred：此时 leaf.view 还是 empty，
			// readOnly 读不到。先加载再聚焦，确保后面的可编辑纠正作用到真正的
			// ExternalCodeView 上。
			await leaf.loadIfDeferred();
			workspace.setActiveLeaf(leaf, { focus: true });
			ensureEditable(leaf);
			return;
		}
	}

	const leaf = workspace.getLeaf(openInNewTab ? "tab" : false);
	await leaf.setViewState({
		type: CODE_EDITOR_VIEW_TYPE,
		active: true,
		state: { abs, name: file.name },
	});
	workspace.setActiveLeaf(leaf, { focus: true });
	ensureEditable(leaf);
}

/** 当前活动叶子若是某个 CSS 片段，返回对应 CssFile；否则 null。 */
export function getActiveSnippetFile(app: App): CssFile | null {
	const view = app.workspace.activeLeaf?.view as
		| ExternalCodeViewLike
		| null;
	if (!view || view.getViewType?.() !== CODE_EDITOR_VIEW_TYPE) {
		return null;
	}
	const abs = view.abs ?? "";
	return abs ? snippetFileFromAbs(app, abs) : null;
}

export async function detachCssFileLeaves(
	app: App,
	file: CssFile,
): Promise<void> {
	const workspace = app.workspace;
	const abs = snippetAbs(app, file);
	for (const leaf of workspace.getLeavesOfType(CODE_EDITOR_VIEW_TYPE)) {
		await leaf.loadIfDeferred();
		const state = leaf.getViewState().state as { abs?: string } | undefined;
		const viewAbs = (leaf.view as unknown as ExternalCodeViewLike | null)
			?.abs;
		if (sameAbs(state?.abs ?? viewAbs ?? "", abs)) {
			leaf.detach();
		}
	}
}
