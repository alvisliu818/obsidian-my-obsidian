import { App, PluginSettingTab, Setting } from "obsidian";
import CssEditorPlugin from "src/main";

/**
 * 上游的「折行 / 缩进 / 相对行号」是 CodeMirror 专用设置，宿主版改用
 * Code Editor（Monaco）打开 CSS 片段后不再生效，因此这里只保留删除确认。
 */
export class CSSEditorSettingTab extends PluginSettingTab {
	plugin: CssEditorPlugin;
	icon = "css-editor-logo";

	constructor(app: App, plugin: CssEditorPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("p", {
			text: "CSS 片段使用宿主内置的 Code Editor（Monaco）打开；折行、缩进、行号等由全局编辑器设置控制。",
		});

		new Setting(containerEl)
			.setName("Confirm before deleting files")
			.setDesc("Avoid accidentally deleting files.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.promptDelete)
					.onChange(async (value) => {
						this.plugin.settings.promptDelete = value;
						await this.plugin.saveSettings();
					}),
			);
	}
}
