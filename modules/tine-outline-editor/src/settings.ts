import { App, PluginSettingTab, Setting } from "obsidian";
import type TineOutlinePlugin from "./main";
import type { TineCoreFlag } from "./main";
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
			.setName("页面属性与 YAML frontmatter 双向同步")
			.setDesc(
				"打开后，笔记的 YAML 属性会显示成 Tine 的页面属性（页面顶部那一行 key: value），"
					+ "在 Tine 里改属性、加属性、删属性都会写回 frontmatter，Obsidian 的属性面板、搜索和标签都能读到。"
					+ "嵌套对象、多行文本和带注释的属性只留在 frontmatter 里，Tine 不显示也不会改。关闭则 frontmatter 原样保留、Tine 里看不到。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.settings.syncProperties !== false).onChange(async (value) => {
					this.tine.settings.syncProperties = value;
					await this.tine.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("预加载并常驻 Tine 编辑器")
			.setDesc(
				"整个工作区只用一个 Tine 编辑器实例：启动时在后台先把它拉起来，换笔记、来回切标签页都只换页面，"
					+ "不再每次重读整个库、重建一次图。代价是常驻一份 Tine 前端的内存。"
					+ "关闭后每次打开都是全新的编辑器实例，标签页之间也互相独立。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.settings.preloadEditor !== false).onChange(async (value) => {
					this.tine.settings.preloadEditor = value;
					if (value) this.tine.editor.preload();
					else if (!this.tine.editor.current) this.tine.editor.destroy();
					await this.tine.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("图改由常驻 Rust 内核提供（实验）")
			.setDesc(
				"打开后 Tine 不再接收整库快照：页面正文、反向链接、未链接引用和页面清单都按需向常驻内核查询，"
					+ "打开 Tine 时省掉建图与传快照的开销，图在 Obsidian 重启后仍然复用。"
					+ "需要内核可执行文件（tine-kernel.exe）在插件目录内；切换后要重新打开一次 Tine 视图才完全生效。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.settings.kernelGraph === true).onChange(async (value) => {
					this.tine.settings.kernelGraph = value;
					await this.tine.saveSettings();
					// 快照开关在每次 page.open 时判定；销毁常驻实例，下次打开即是新路径。
					this.tine.editor.destroy();
				}),
			);

		new Setting(containerEl)
			.setName("内核随 Obsidian 启动")
			.setDesc(
				"打开后 Obsidian 一启动就在后台拉起常驻内核并打开当前库，托盘图标随即出现；"
					+ "首次打开 Tine 时省掉 spawn 与建图等待。失败只在插件日志里记录，不会弹窗。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.settings.kernelAutostart === true).onChange(async (value) => {
					this.tine.settings.kernelAutostart = value;
					await this.tine.saveSettings();
					if (value) void this.tine.ensureKernel().catch(() => undefined);
				}),
			);

		new Setting(containerEl).setName("Tine 编辑器").setHeading();

		new Setting(containerEl)
			.setName("拼写检查")
			.setDesc("编辑时给拼错的词画红色波浪线。语言留空则跟随系统。")
			.addToggle((toggle) =>
				toggle.setValue(this.tine.editorPrefs().spellcheck).onChange(async (value) => {
					await this.tine.updateEditorPrefs({ spellcheck: value });
				}),
			);

		new Setting(containerEl)
			.setName("拼写检查语言")
			.setDesc("逗号分隔的语言代码，例如 en_US, zh_CN；留空=跟随系统。")
			.addText((text) =>
				text
					.setPlaceholder("en_US, zh_CN")
					.setValue(this.tine.editorPrefs().spellcheckLanguages)
					.onChange(async (value) => {
						await this.tine.updateEditorPrefs({ spellcheckLanguages: value });
					}),
			);

		new Setting(containerEl)
			.setName("粘贴视频链接时自动嵌入")
			.setDesc("粘贴 YouTube / Vimeo / Loom / Bilibili 链接时直接变成嵌入块，而不是一行纯文本。")
			.addToggle((toggle) =>
				toggle.setValue(this.tine.editorPrefs().autoEmbedVideoLinks).onChange(async (value) => {
					await this.tine.updateEditorPrefs({ autoEmbedVideoLinks: value });
				}),
			);

		new Setting(containerEl)
			.setName("悬浮预览延迟（秒）")
			.setDesc("鼠标停在引用上多久才弹出预览；0=立刻。")
			.addText((text) =>
				text
					.setPlaceholder("1")
					.setValue(String(this.tine.editorPrefs().hoverPreviewDelaySeconds))
					.onChange(async (value) => {
						const seconds = Number(value.trim() === "" ? NaN : value);
						if (!Number.isFinite(seconds) || seconds < 0) return;
						await this.tine.updateEditorPrefs({ hoverPreviewDelaySeconds: seconds });
					}),
			);

		new Setting(containerEl)
			.setName("链接补全后补一个空格")
			.setDesc("接受 [[链接]] 补全后自动留出空格再继续打字；关闭即 Logseq 的原样行为。")
			.addToggle((toggle) =>
				toggle.setValue(this.tine.editorPrefs().spaceAfterRefCompletion).onChange(async (value) => {
					await this.tine.updateEditorPrefs({ spaceAfterRefCompletion: value });
				}),
			);

		new Setting(containerEl)
			.setName("复制时去掉 collapsed::")
			.setDesc("复制块时丢掉折叠状态这类界面标记；关闭则原样复制。")
			.addToggle((toggle) =>
				toggle.setValue(this.tine.editorPrefs().copyStripCollapsed).onChange(async (value) => {
					await this.tine.updateEditorPrefs({ copyStripCollapsed: value });
				}),
			);

		new Setting(containerEl)
			.setName("点击块引用时缩放进去")
			.setDesc("普通点击块引用直接缩放到那块（Logseq 行为）；关闭则原地滚动定位。")
			.addToggle((toggle) =>
				toggle.setValue(this.tine.editorPrefs().refClickZoom).onChange(async (value) => {
					await this.tine.updateEditorPrefs({ refClickZoom: value });
				}),
			);

		// 下面两个不住在 iframe 里，而是 Tine 内核的 GraphMeta + config.edn：
		// 内核把值写进 logseq/config.edn，重开库后回传新 meta，前端与 Tine
		// 自带设置页读的是同一份。
		this.coreToggle(
			containerEl,
			"逻辑取消缩进",
			"对应内核的 :editor/logical-outdenting?。关闭时（Tine 默认），取消缩进的同级块成为被移动块的子块；打开则留在原处。",
			"logical_outdenting",
			false,
		);

		this.coreToggle(
			containerEl,
			"引用悬浮预览",
			"对应内核的 :editor/enable-tooltip?。控制鼠标悬停时是否弹出引用预览；延迟由上面的「悬浮预览延迟」决定。",
			"enable_tooltip",
			true,
		);

		new Setting(containerEl)
			.setName("切换当前笔记")
			.setDesc("已经打开的标签页不会被强制转换；用下面的按钮或命令手动切换。")
			.addButton((button) =>
				button
					.setButtonText("用 Tine 打开当前文件")
					.onClick(() => void this.tine.openActive()),
			);

		new Setting(containerEl)
			.setName("双中括号链接也指向虚拟文档树的库外文件")
			.setDesc(
				"Tine 里的 [[链接]] 本来只认库内 Markdown。打开后，库内非 md 文件（PDF、图片、代码……）和"
					+ "「虚拟文档树」里已启用的库外挂载文件都会出现在补全里，点开即用对应编辑器打开；"
					+ "库内 Markdown 仍然走 Tine 自己的页面。关闭则只保留 Markdown 页面。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.settings.linkMounts !== false).onChange(async (value) => {
					this.tine.settings.linkMounts = value;
					this.tine.treeLinks.invalidate();
					await this.tine.saveSettings();
				}),
			);
	}

	/**
	 * 内核图形开关：值不在 data.json，而是 config.edn。当前值来自 bridge 读到的
	 * GraphMeta（iframe 启动时缓存）；改动直接写内核，写完用回传的 meta 校正 UI。
	 */
	private coreToggle(
		containerEl: HTMLElement,
		name: string,
		desc: string,
		key: TineCoreFlag,
		fallback: boolean,
	): void {
		new Setting(containerEl)
			.setName(name)
			.setDesc(desc)
			.addToggle((toggle) => {
				toggle.setValue(this.tine.coreFlag(key, fallback)).onChange(async (value) => {
					const actual = await this.tine.setCoreFlag(key, value);
					toggle.setValue(actual);
				});
			});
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
