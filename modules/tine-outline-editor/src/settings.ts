import { App, PluginSettingTab, Setting } from "obsidian";
import type TineOutlinePlugin from "./main";
import type { TineCoreFlag } from "./main";
import { normalizeFolders } from "./routing";

/** 新建 journal 的默认日期格式：与现有 `2026_09_19.md` 文件同名。 */
export const DEFAULT_JOURNAL_TITLE_FORMAT = "yyyy_MM_dd";

/** 设置页下拉的常用格式；Tine 的 :journal/page-title-format 语法。 */
const JOURNAL_TITLE_FORMATS: ReadonlyArray<[value: string, example: string]> = [
	["yyyy_MM_dd", "2026_09_19"],
	["yyyy/MM/dd", "2026/09/19"],
	["yyyy-MM-dd", "2026-09-19"],
	["yyyyMMdd", "20260919"],
	["yyyy年MM月dd日", "2026年09月19日"],
	["MMM do, yyyy", "Sep 19th, 2026"],
	["MMMM do, yyyy", "September 19th, 2026"],
];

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
			.setName("随 Obsidian 启动打开 Tine")
			.setDesc(
				"启动后用一个新标签页打开上次在 Tine 里看的笔记；没有记录则打开最近的日记，再退回配置文件夹里的第一个笔记。"
					+ "不会替换当前笔记。关闭后只在后台预热，等你手动打开 Tine。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.settings.startWithObsidian !== false).onChange(async (value) => {
					this.tine.settings.startWithObsidian = value;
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
				"打开后 Obsidian 一启动就在后台拉起常驻内核并打开当前库；"
					+ "首次打开 Tine 时省掉启动与建图等待。失败只在插件日志里记录，不会弹窗。",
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

		new Setting(containerEl)
			.setName("Journal 日期格式")
			.setDesc(
				"日记显示标题与新建 [[日期]] 的写法。默认 yyyy_MM_dd（2026_09_19）；"
					+ "已有日记的文件名不会重命名，Tine 仍能按日期打开。",
			)
			.addDropdown((dropdown) => {
				const add = (value: string, example?: string) => {
					dropdown.addOption(value, example ? `${value} — ${example}` : value);
				};
				for (const [value, example] of JOURNAL_TITLE_FORMATS) add(value, example);
				const current = this.tine.journalTitleFormat();
				if (!JOURNAL_TITLE_FORMATS.some(([value]) => value === current)) add(current);
				dropdown.setValue(current).onChange(async (value) => {
					const actual = await this.tine.setJournalTitleFormat(value);
					if (actual !== value) {
						if (!JOURNAL_TITLE_FORMATS.some(([option]) => option === actual)) add(actual);
						dropdown.setValue(actual);
					}
				});
				// 内核可能还没启动；拿到新 meta 后把下拉校正成图里的真值。
				void this.tine.refreshCoreMeta().then(() => {
					const actual = this.tine.journalTitleFormat();
					if (actual === dropdown.getValue()) return;
					if (!JOURNAL_TITLE_FORMATS.some(([value]) => value === actual)) add(actual);
					dropdown.setValue(actual);
				});
			});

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

		containerEl.createEl("h3", { text: "Git 自动提交" });
		const gitStatusEl = containerEl.createEl("p", {
			cls: "setting-item-description",
			text: "正在读取当前库的 Git 状态…",
		});
		const refreshGitStatus = async (): Promise<void> => {
			const status = await this.tine.gitRepoStatus();
			if (!status.repository) {
				gitStatusEl.setText(
					`未检测到 Git 仓库：${status.error ?? "当前库根目录没有 .git"}`,
				);
				return;
			}
			const last = this.tine.gitAuto.last;
			const bits = [
				`分支 ${status.branch ?? "(未出生)"}`,
				`HEAD ${status.head ?? "(无提交)"}`,
				status.scope.length > 0 ? `范围 ${status.scope.join("、")}` : "范围 整个库",
				status.dirty
					? (status.scope.length > 0 ? "范围内有未提交的更改" : "有未提交的更改")
					: (status.scope.length > 0 ? "范围内工作区干净" : "工作区干净"),
			];
			if (status.error) bits.push(status.error);
			if (last?.committed) bits.push(`上次：${last.message}`);
			else if (last?.error) bits.push(`上次：${last.error}`);
			gitStatusEl.setText(bits.join(" · "));
		};

		new Setting(containerEl)
			.setName("自动提交到 Git")
			.setDesc(
				"对应 Tine 的 Git 自动提交。开启后，编辑停止约 1 分钟提交一次，" +
					"并至少每隔下面的分钟数提交一次（即使还在连续编辑）。" +
					"只执行 git add + commit，不自动 push；默认关闭。" +
					"提交遵守库的 .gitignore；范围由下面的文件夹列表决定。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.gitAutoCommitEnabled()).onChange(async (value) => {
					await this.tine.setGitAutoCommit(value, this.tine.gitCommitIntervalMinutes());
					if (value) await refreshGitStatus();
				}),
			);

		new Setting(containerEl)
			.setName("自动提交范围（文件夹）")
			.setDesc(
				"留空 = 整个库。每行一个库内文件夹（如 Tine、20-Diary）。" +
					"只对这些文件夹执行 git status/add/commit；其他文件夹的改动不会被自动提交，" +
					"已经暂存的其他文件也不会被这次提交带走。" +
					"页面属性显式指定给 Tine 的文件由下一项单独补充。",
			)
			.addTextArea((text) => {
				text.inputEl.rows = 4;
				text.inputEl.cols = 24;
				text
					.setPlaceholder("Tine\n20-Diary")
					.setValue(this.tine.gitCommitFoldersText())
					.onChange(async (value) => {
						await this.tine.setGitCommitFolders(value);
						await refreshGitStatus();
					});
			});

		new Setting(containerEl)
			.setName("页面属性指定 Tine 的文件也自动提交")
			.setDesc(
				"识别 YAML frontmatter 的 editor: tine，以及文件顶部属性块的 editor:: tine。" +
					"这些文件即使不在上面的文件夹里，也会加入自动提交范围。" +
					"仅在设置了文件夹范围时作为补充；留空即整个库时无需开启。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.gitCommitPageProps()).onChange(async (value) => {
					await this.tine.setGitCommitPageProps(value);
					await refreshGitStatus();
				}),
			);

		new Setting(containerEl)
			.setName("最长等待间隔（分钟）")
			.setDesc("两次自动提交之间最多等待的时间；编辑停止后的 1 分钟提交不受此项影响。")
			.addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = "1";
				text.inputEl.max = "1440";
				text
					.setPlaceholder("10")
					.setValue(String(this.tine.gitCommitIntervalMinutes()))
					.onChange(async (value) => {
						const minutes = Number(value.trim() === "" ? NaN : value);
						if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return;
						await this.tine.setGitAutoCommit(
							this.tine.gitAutoCommitEnabled(),
							minutes,
						);
					});
			});

		new Setting(containerEl)
			.setName("立即提交一次")
			.setDesc("跳过等待，马上按上面的范围执行 add + commit；结果会显示在上面的状态行并弹一次提示。")
			.addButton((button) =>
				button.setButtonText("提交一次").onClick(async () => {
					button.setDisabled(true);
					try {
						const result = await this.tine.commitGitNow();
						gitStatusEl.setText(result.message);
					} finally {
						button.setDisabled(false);
					}
				}),
			);
		void refreshGitStatus();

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
