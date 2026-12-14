/**
 * `.tinelink` 块链接文件的视图：打开即跳到目标页。
 *
 * 文件本身只是一张「名片」，留在标签页里没意义；所以加载完就把这枚叶子换成
 * 目标页的 Tine 标签页（见 `TineOutlinePlugin.openBlockLinkFile`）。目标页
 * 找不到时留在原地，把文件内容显示出来，方便手工改。
 */
import { FileView, type TFile, type WorkspaceLeaf } from "obsidian";
import type TineOutlinePlugin from "./main";

export const VIEW_TYPE_TINE_BLOCK_LINK = "tine-block-link";

export class TineBlockLinkView extends FileView {
	private readonly plugin: TineOutlinePlugin;

	constructor(leaf: WorkspaceLeaf, plugin: TineOutlinePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_TINE_BLOCK_LINK;
	}

	getDisplayText(): string {
		return this.file?.basename ?? "块链接文件";
	}

	getIcon(): string {
		return "link";
	}

	canAcceptExtension(extension: string): boolean {
		return extension.toLowerCase() === "tinelink";
	}

	async onLoadFile(file: TFile): Promise<void> {
		this.contentEl.empty();
		this.contentEl.addClass("tine-blocklink-view");
		this.contentEl.createDiv({
			cls: "tine-blocklink-view-hint",
			text: `正在打开块链接：${file.name}`,
		});
		// 先让 Obsidian 把这枚叶子挂完，再换成 Tine 页；在 onLoadFile 里直接
		// setViewState 容易被这次加载反向回滚成空标签。
		window.setTimeout(() => {
			void this.plugin.openBlockLinkFile(file, this.leaf);
		}, 30);
	}

	async onUnloadFile(): Promise<void> {
		this.contentEl.empty();
	}
}