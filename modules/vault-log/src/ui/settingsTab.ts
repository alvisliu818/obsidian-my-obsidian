/**
 * 库记录模块设置页（宿主把模块 addSettingTab 截获进 capturedTabs，在设置页
 * 里以「Vault Log」齿轮渲染）。原来这段挂在 Life 的设置页里，拆分后随模块走。
 */
import { App, PluginSettingTab } from 'obsidian';
import type VaultLogPlugin from '../main';
import { renderVaultLogSettingsInto } from '../views/vaultLogRender';

export class VaultLogSettingTab extends PluginSettingTab {
	plugin: VaultLogPlugin;

	constructor(app: App, plugin: VaultLogPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl('p', {
			cls: 'setting-item-description',
			text: '记录库内文件的变化，并提供修改对比/撤回。记录与设置存在本模块自己的数据片里。',
		});
		renderVaultLogSettingsInto(containerEl, this.plugin.data.settings, () => {
			this.plugin.scheduleSave();
			void this.plugin.refreshEditorDiffs();
		});
	}
}
