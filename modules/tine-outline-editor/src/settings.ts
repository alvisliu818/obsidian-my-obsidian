import { App, PluginSettingTab, Setting } from "obsidian";
import type TineOutlinePlugin from "./main";
import { normalizeFolders } from "./routing";

/**
 * Module settings page (rendered inside the host plugin's settings, via the
 * host's captured-tab mechanism). Only one knob matters: which folders open
 * their Markdown in Tine by default. The per-note override is the page
 * `editor` property, so it needs no UI here.
 */
export class TineOutlineSettingTab extends PluginSettingTab {
	private saveTimer: number | null = null;

	constructor(app: App, plugin: TineOutlinePlugin) {
		super(app, plugin);
	}

	/** Base class types `plugin` as the generic plugin; this module knows better. */
	private get tine(): TineOutlinePlugin {
		return this.plugin as TineOutlinePlugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"Tine 视图默认只从命令、功能区图标和文件右键打开。下面的规则让普通打开（双击、链接、快捷键）也直接进 Tine。",
		});

		new Setting(containerEl)
			.setName("这些文件夹里的 Markdown 用 Tine 打开")
			.setDesc(
				"每行一个文件夹（也接受逗号分隔），例如 20-Diary 或 60-Canvas/笔记。" +
					"单个笔记可以用页面属性覆盖：editor: tine 强制进 Tine，editor: logseq 或 editor: native 强制走原来的编辑器。" +
					"属性写在 YAML frontmatter（属性面板）或文件顶部的 key:: value 属性块都有效。",
			)
			.addTextArea((area) => {
				area.inputEl.rows = 5;
				area
					.setPlaceholder("20-Diary\n40-Booknote")
					.setValue(this.tine.foldersText())
					.onChange((value) => this.queueSave(value));
			});

		new Setting(containerEl)
			.setName("切换当前笔记")
			.setDesc("已经打开的标签页不会被强制转换；用下面的按钮或命令手动切换。")
			.addButton((button) =>
				button
					.setButtonText("用 Tine 打开当前文件")
					.onClick(() => void this.tine.openActive()),
			);
	}

	private queueSave(value: string): void {
		this.tine.settings.folders = normalizeFolders(value);
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.tine.saveSettings();
		}, 500);
	}
}
