import { addIcon, Notice, Plugin } from "obsidian";
import { CssSnippetFuzzySuggestModal } from "src/modals/CssSnippetFuzzySuggestModal";
import { ignoreObsidianHotkey } from "src/utils/ignore-obsidian-hotkey";
import {
	createSnippetFile,
	toggleSnippetFileState,
} from "./utils/file-system-helpers";
import {
	getActiveSnippetFile,
	openSnippetInCodeEditor,
} from "./utils/workspace-helpers";
import { CssSnippetCreateModal } from "./modals/CssSnippetCreateModal";
import { CSSEditorSettingTab } from "./settings/CssEditorSettingTab";
import { DEFAULT_SETTINGS } from "./settings/settings";
import { installSnippetSettingsContextMenu } from "./utils/settings-context-menu";
import { handleError } from "./utils/handle-error";
import { tryDeleteSnippet } from "./utils/delete-snippet";
import icon from "./icons/css-icon.svg";

/**
 * 上游 Css Editor 1.15.0 的片段管理壳。
 *
 * 编辑视图已改为宿主 md-editor 的 ExternalCodeView（Monaco 代码编辑器），
 * 因此不再 registerView，也不再带 CodeMirror 视图/扩展；创建、快速切换、
 * 删除、启停这些片段管理命令保持原样。
 */
export default class CssEditorPlugin extends Plugin {
	settings = DEFAULT_SETTINGS;

	async onload() {
		await this.loadSettings();

		addIcon("css-editor-logo", icon);

		this.addCommand({
			id: "create-css-snippet",
			name: "Create CSS snippet",
			icon: "file-plus",
			callback: () => {
				new CssSnippetCreateModal(this.app, this).open();
			},
		});
		this.addCommand({
			id: "open-quick-switcher",
			name: "Open quick switcher",
			icon: "file-search",
			callback: () => {
				new CssSnippetFuzzySuggestModal(this.app, this).open();
			},
		});
		this.addCommand({
			id: "delete-css-snippet",
			name: "Delete CSS snippet",
			icon: "trash-2",
			checkCallback: (checking) => {
				const cssFile = getActiveSnippetFile(this.app);
				if (!cssFile) return false;
				if (checking) return true;
				tryDeleteSnippet(this, cssFile)
					.then((deleted) => {
						if (deleted) {
							new Notice(`"${cssFile.name}" was deleted.`);
						}
					})
					.catch((err) => {
						handleError(err, "Failed to delete CSS file.");
					});
				return true;
			},
		});
		this.addCommand({
			id: "toggle-css-snippet-enabled-status",
			name: "Toggle the enabled/disabled state of CSS snippet",
			checkCallback: (checking) => {
				const cssFile = getActiveSnippetFile(this.app);
				if (!cssFile) return false;
				if (checking) return true;
				const isEnabled = toggleSnippetFileState(this.app, cssFile);
				new Notice(
					`"${cssFile.name}" is now ${
						isEnabled ? "enabled" : "disabled"
					}.`,
				);
				return true;
			},
		});

		this.addRibbonIcon(
			"css-editor-logo",
			"Open CSS editor quick switcher",
			() => {
				new CssSnippetFuzzySuggestModal(this.app, this).open();
			},
		);

		// 与上游一致：CSS 片段获得焦点时吞掉 Obsidian 的 Meta+/（插入链接），
		// 交给 Monaco 自己处理（Monaco 的搜索是 Ctrl/Cmd+F，不受影响）。
		this.register(
			ignoreObsidianHotkey(
				this.app.scope,
				{ key: "/", modifiers: "Meta" },
				() => !!getActiveSnippetFile(this.app),
			),
		);

		this.addSettingTab(new CSSEditorSettingTab(this.app, this));

		// 核心「设置 → 外观 → CSS 样式代码片段」列表的右键「编辑」入口。
		// 设置 1.15 是独立窗口，监听器由 util 绑定到 app.setting.win.document。
		installSnippetSettingsContextMenu(this);
	}

	onunload() {}

	async loadSettings() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Record<string, unknown>,
		);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	async createAndOpenSnippet(filename: string, openInNewTab: boolean) {
		const file = await createSnippetFile(this.app, filename, "");
		this.app.customCss?.setCssEnabledStatus?.(file.basename, true);
		new Notice(`"${file.name}" was created.`);
		await openSnippetInCodeEditor(this.app, file, openInNewTab);
	}
}
