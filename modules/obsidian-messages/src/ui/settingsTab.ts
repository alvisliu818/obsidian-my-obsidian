import { App, PluginSettingTab, Setting } from "obsidian";
import type ObsidianMessagesPlugin from "../main";
import { MAX_ENTRIES_CAP } from "../model";

export class ObsidianMessagesSettingTab extends PluginSettingTab {
	plugin: ObsidianMessagesPlugin;

	constructor(app: App, plugin: ObsidianMessagesPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const s = this.plugin.messageSettings;

		containerEl.createEl("h3", { text: "记录" });
		new Setting(containerEl)
			.setName("记录 Obsidian 消息")
			.setDesc("自动记录所有插件通过 Notice 弹出的消息（含错误、同步提示与任务提醒）。关闭后不再新增记录。")
			.addToggle((t) =>
				t.setValue(s.record).onChange((v) => {
					s.record = v;
					this.plugin.scheduleSave();
				}),
			);
		new Setting(containerEl)
			.setName("最多保留")
			.setDesc(`超过上限时自动删除最旧的消息（上限 ${MAX_ENTRIES_CAP} 条）。`)
			.addDropdown((d) =>
				d
					.addOptions({
						"200": "200 条",
						"500": "500 条",
						"1000": "1000 条",
						"2000": "2000 条",
					})
					.setValue(String(s.maxEntries))
					.onChange((v) => {
						s.maxEntries = Number(v);
						this.plugin.trimToLimit();
						this.plugin.scheduleSave();
					}),
			);
		new Setting(containerEl)
			.setName("清空消息记录")
			.setDesc("删除当前保存的全部消息，不影响 Obsidian 的 Notice 本身。")
			.addButton((b) =>
				b.setButtonText("清空").setWarning().onClick(() => {
					if (!this.plugin.entries.length) return;
					if (!window.confirm(`清空 ${this.plugin.entries.length} 条消息记录？`)) return;
					this.plugin.clearMessages();
				}),
			);

		containerEl.createEl("p", {
			cls: "setting-item-description",
			text: "消息只在本地保存；不记录系统通知栏里的外部应用通知。",
		});
	}
}
