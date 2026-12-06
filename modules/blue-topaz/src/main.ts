/**
 * Blue Topaz 主题模块（2026-12-06 并入 obsidian-my-obsidian）。
 *
 * 上游是纯 Obsidian 主题（theme.css + manifest.json），不是插件。这里把它做成
 * 一个**可选安装**的宿主模块：
 *  - 默认不安装、不切换主题，避免用户升级聚合插件时桌面突然换肤；
 *  - 设置页和命令提供「安装 / 更新」「应用」「恢复原主题」；
 *  - theme.css 以独立资源随插件部署（modules/blue-topaz/theme.css →
 *    <插件目录>/blue-topaz/theme.css），不打进 main.js，避免每次启动解析
 *    1.6MB 的主题字符串。
 *
 * 许可证与资源说明见 modules/blue-topaz/NOTICE.md。
 */
import { App, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";

const THEME_NAME = "Blue Topaz";
const THEME_DIR = `.obsidian/themes/${THEME_NAME}`;
const ASSET_DIR = "blue-topaz";

interface BlueTopazSettings {
	/** 应用 Blue Topaz 前的主题名；空字符串表示 Obsidian 默认主题。 */
	previousTheme?: string;
	/** 已安装的上游版本（仅展示用）。 */
	installedVersion?: string;
}

interface ThemeManifest {
	name?: string;
	version?: string;
	minAppVersion?: string;
	author?: string;
}

interface CustomCssThemeApi {
	theme: string;
	themes?: Record<string, { name?: string; version?: string }>;
	setTheme: (theme: string) => void;
	requestReadThemes?: () => void;
}

export default class BlueTopazPlugin extends Plugin {
	settings: BlueTopazSettings = {};

	async onload(): Promise<void> {
		await this.loadSettings();
		this.addSettingTab(new BlueTopazSettingTab(this.app, this));

		this.addCommand({
			id: "install-blue-topaz",
			name: "安装 / 更新 Blue Topaz 主题",
			callback: () => void this.installTheme(false),
		});
		this.addCommand({
			id: "apply-blue-topaz",
			name: "应用 Blue Topaz 主题",
			callback: () => void this.applyTheme(),
		});
		this.addCommand({
			id: "restore-blue-topaz-theme",
			name: "恢复应用 Blue Topaz 前的主题",
			callback: () => void this.restoreTheme(),
		});
	}

	async loadSettings(): Promise<void> {
		const data = (await this.loadData()) as Partial<BlueTopazSettings> | null;
		this.settings = { ...(data ?? {}) };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	private themeApi(): CustomCssThemeApi {
		return this.app.customCss as unknown as CustomCssThemeApi;
	}

	/** 主题资源在插件目录里的位置；manifest.dir 由宿主注入。 */
	private assetPath(file: string): string {
		const dir = (this.manifest as { dir?: string }).dir ?? ".obsidian/plugins/obsidian-my-obsidian";
		return `${dir.replace(/\\/g, "/").replace(/\/+$/, "")}/${ASSET_DIR}/${file}`;
	}

	private async readAsset(file: string): Promise<string> {
		const path = this.assetPath(file);
		if (!(await this.app.vault.adapter.exists(path))) {
			throw new Error(`缺少主题资源 ${path}；请重新部署 obsidian-my-obsidian（blue-topaz/ 目录）`);
		}
		return this.app.vault.adapter.read(path);
	}

	/** 安装或更新 .obsidian/themes/Blue Topaz/，不主动切换主题。 */
	async installTheme(apply: boolean): Promise<void> {
		try {
			const [css, manifestRaw] = await Promise.all([
				this.readAsset("theme.css"),
				this.readAsset("manifest.json"),
			]);
			const manifest = JSON.parse(manifestRaw) as ThemeManifest;
			if (!(await this.app.vault.adapter.exists(THEME_DIR))) {
				await this.app.vault.adapter.mkdir(THEME_DIR);
			}
			await this.app.vault.adapter.write(`${THEME_DIR}/theme.css`, css);
			await this.app.vault.adapter.write(`${THEME_DIR}/manifest.json`, manifestRaw);

			this.themeApi().requestReadThemes?.();
			await new Promise((resolve) => window.setTimeout(resolve, 300));

			this.settings.installedVersion = manifest.version;
			await this.saveSettings();
			new Notice(`Blue Topaz 主题已安装${manifest.version ? `（${manifest.version}）` : ""}`);
			if (apply) await this.applyTheme();
		} catch (e) {
			console.error("[my-obsidian] blue-topaz: 安装失败", e);
			new Notice(`Blue Topaz 安装失败：${e instanceof Error ? e.message : String(e)}`);
		}
	}

	/** 应用主题；第一次应用时记住原主题，供「恢复」使用。 */
	async applyTheme(): Promise<void> {
		const api = this.themeApi();
		if (!api.themes?.[THEME_NAME]) {
			new Notice("Blue Topaz 尚未安装，请先执行「安装 / 更新 Blue Topaz 主题」");
			return;
		}
		if (api.theme !== THEME_NAME) {
			this.settings.previousTheme = api.theme ?? "";
			await this.saveSettings();
		}
		api.setTheme(THEME_NAME);
		new Notice("已切换到 Blue Topaz 主题");
	}

	/** 恢复到应用 Blue Topaz 之前的主题；空字符串 = Obsidian 默认主题。 */
	async restoreTheme(): Promise<void> {
		if (this.settings.previousTheme === undefined) {
			new Notice("没有记录到应用前的主题，无法恢复");
			return;
		}
		const previous = this.settings.previousTheme;
		this.themeApi().setTheme(previous);
		new Notice(previous ? `已恢复主题：${previous}` : "已恢复 Obsidian 默认主题");
	}

	async installedVersion(): Promise<string | null> {
		const path = `${THEME_DIR}/manifest.json`;
		if (!(await this.app.vault.adapter.exists(path))) return null;
		try {
			const manifest = JSON.parse(await this.app.vault.adapter.read(path)) as ThemeManifest;
			return manifest.version ?? null;
		} catch {
			return null;
		}
	}
}

class BlueTopazSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly module: BlueTopazPlugin) {
		super(app, module);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl("h2", { text: "Blue Topaz 主题" });
		containerEl.createEl("p", {
			text: "上游是纯 Obsidian 主题（WhyI & Pkmer，MIT）。模块默认不安装、不切换主题；下面三个按钮按需使用。主题文件从插件目录本地读取，不联网。",
			cls: "setting-item-description",
		});

		const status = containerEl.createDiv({ cls: "setting-item-description" });
		const renderStatus = async (): Promise<void> => {
			const installed = await this.module.installedVersion();
			const current = (this.app.customCss as unknown as CustomCssThemeApi).theme;
			status.setText(
				`当前主题：${current || "Obsidian 默认"}　·　已安装 Blue Topaz：${installed ?? "否"}`,
			);
		};
		void renderStatus();

		new Setting(containerEl)
			.setName("安装 / 更新主题")
			.setDesc("把 theme.css 与 manifest.json 写入 .obsidian/themes/Blue Topaz/；不会自动切换。")
			.addButton((button) =>
				button.setButtonText("安装 / 更新").onClick(async () => {
					await this.module.installTheme(false);
					await renderStatus();
				}),
			);

		new Setting(containerEl)
			.setName("应用主题")
			.setDesc("切换到 Blue Topaz；第一次应用会记住当前主题，方便恢复。")
			.addButton((button) =>
				button.setButtonText("应用").setCta().onClick(async () => {
					await this.module.applyTheme();
					await renderStatus();
				}),
			);

		new Setting(containerEl)
			.setName("恢复原主题")
			.setDesc("恢复到应用 Blue Topaz 之前的主题；没有记录时不会改动。")
			.addButton((button) =>
				button.setButtonText("恢复").onClick(async () => {
					await this.module.restoreTheme();
					await renderStatus();
				}),
			);
	}
}
