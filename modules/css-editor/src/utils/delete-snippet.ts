import { App } from "obsidian";
import { CssFile } from "src/CssFile";
import CssEditorPlugin from "src/main";
import { CssSnippetDeleteConfirmModal } from "src/modals/CssSnippetDeleteConfirmModal";
import { deleteSnippetFile } from "src/utils/file-system-helpers";
import { detachCssFileLeaves } from "src/utils/workspace-helpers";

export async function tryDeleteSnippet(
	plugin: CssEditorPlugin,
	file: CssFile,
): Promise<boolean> {
	if (plugin.settings.promptDelete) {
		return new Promise<boolean>((resolve) => {
			const modal = new CssSnippetDeleteConfirmModal(
				plugin.app,
				plugin,
				file,
				resolve,
			);
			modal.open();
		});
	} else {
		await deleteSnippet(plugin.app, file);
		return true;
	}
}

/** Prefer to call `tryDeleteSnippet` */
export async function deleteSnippet(app: App, file: CssFile): Promise<void> {
	// 先关掉宿主代码编辑器里对应的叶子：Monaco 可能有防抖保存，
	// 先 detach 让最后一次落盘发生，再删文件，避免删完又被保存回来。
	await detachCssFileLeaves(app, file);
	await deleteSnippetFile(app, file);
}
