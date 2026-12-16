import { App, Modal, Notice, PluginSettingTab, Setting, TextComponent } from "obsidian";
import type TineOutlinePlugin from "./main";
import {
	DEFAULT_GLOBAL_HOTKEY_LINK,
	DEFAULT_GLOBAL_HOTKEY_LINK_BLOCK,
	normalizeGlobalHotkey,
	type TineCoreFlag,
} from "./main";
import { normalizeFolders } from "./routing";
import {
	formatShortcutInput,
	parseShortcutInput,
	type TineShortcutBinding,
	type TineShortcutCatalogRow,
} from "./shortcutCatalog";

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
	/** Shortcut section DOM and rows, refreshed asynchronously from the iframe. */
	private shortcutListEl: HTMLElement | null = null;
	private shortcutRows: TineShortcutCatalogRow[] = [];
	private shortcutFilter = "";
	private shortcutRequest = 0;
	/** 全局热键状态行；推完配置就地改文字，不整页重画（重画会丢焦点）。 */
	private hotkeyStatusEl: HTMLElement | null = null;

	constructor(app: App, plugin: TineOutlinePlugin) {
		super(app, plugin);
	}

	/** Base class types `plugin` as the generic plugin; this module knows better. */
	private get tine(): TineOutlinePlugin {
		return this.plugin as TineOutlinePlugin;
	}

	/**
	 * 规范化一个组合键、落库、推给内核。
	 *
	 * `refresh` 为 false 时不重画设置页——正在输入的时候重画会把焦点弄丢，
	 * 只有光标离开（或按 Enter）才回填规范写法并刷新状态行。
	 */
	private async applyHotkeyField(
		key: "globalHotkeyLink" | "globalHotkeyLinkBlock",
		fallback: string,
		text: TextComponent | null,
	): Promise<void> {
		const normalized = normalizeGlobalHotkey(this.tine.settings[key], fallback);
		this.tine.settings[key] = normalized;
		if (text && document.activeElement !== text.inputEl) text.setValue(normalized);
		await this.tine.saveSettings();
		await this.tine.pushHotkeySetting();
		this.renderHotkeyStatus();
	}

	/** 状态行文字：直接反映内核回报，没握手/被占用都写清楚。 */
	private renderHotkeyStatus(): void {
		const el = this.hotkeyStatusEl;
		if (!el) return;
		const linkOn = this.tine.settings.globalHotkeyLinkEnabled !== false;
		const blockOn = this.tine.settings.globalHotkeyLinkBlockEnabled !== false;
		if (!linkOn && !blockOn) {
			el.setText("全局热键：两项都已关闭（内核没有占用任何组合键）。");
			return;
		}
		const status = this.tine.hotkeyStatus;
		if (!status) {
			const off = [
				!linkOn ? "生成文档链接文件：已关闭" : "",
				!blockOn ? "链接到块：已关闭" : "",
			].filter(Boolean);
			el.setText(off.length > 0
				? `全局热键：${off.join(" · ")}（还没和内核握手，其余项打开一次 Tine 后显示生效状态）。`
				: "全局热键：还没和内核握手，打开一次 Tine 后这里会显示生效状态。");
			return;
		}
		if (status.error) {
			el.setText(`全局热键：未生效 — ${status.error}`);
			return;
		}
		const line = (
			label: string,
			enabled: boolean,
			entry?: { accel: string; registered: boolean; error?: string | null },
		): string => {
			if (!enabled) return `${label}：已关闭`;
			if (!entry) return `${label}：未知`;
			return entry.registered
				? `${label}：${entry.accel} 已生效`
				: `${label}：${entry.accel} 未生效 — ${entry.error ?? "系统未注册"}`;
		};
		el.setText([
			line("生成文档链接文件", linkOn, status.link),
			line("链接到块", blockOn, status.linkBlock),
			status.trayReady === false ? "（内核托盘未就绪，热键要等托盘起来才注册）" : "",
		].filter(Boolean).join(" · "));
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
			.setName("Tine 里点击链接的打开方式")
			.setDesc(
				"选择在 Tine 里点击页面链接时：在新标签页打开（默认），或在原标签页跳转。" +
					"按住 Ctrl/Cmd/Shift 点击或鼠标中键始终在新标签页打开。原标签页跳转会记录导航历史，可用标签页头部的 ← 后退。",
			)
			.addDropdown((dropdown) =>
				dropdown
					.addOption("newTab", "新标签页打开")
					.addOption("currentTab", "原标签页跳转（支持后退）")
					.setValue(this.tine.settings.linkOpenMode === "currentTab" ? "currentTab" : "newTab")
					.onChange(async (value) => {
						this.tine.settings.linkOpenMode = value === "currentTab" ? "currentTab" : "newTab";
						await this.tine.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("页面属性与 YAML frontmatter 双向同步")
			.setDesc(
				"打开后，笔记的 YAML 属性会显示成 Tine 的页面属性（页面顶部那一行 key: value），"
					+ "在 Tine 里改属性、加属性、删属性都会写回 frontmatter，Obsidian 的属性面板、搜索和标签都能读到。"
					+ "嵌套对象和数组由内置的 Nested Properties 模块显示成可展开的树，可逐项查看；关闭下面的只读开关后可逐项编辑。"
					+ "树形保存会重写该键的 YAML（注释不保留），要保留注释请用“原文”编辑。关闭本开关则 frontmatter 原样保留、Tine 里看不到。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.settings.syncProperties !== false).onChange(async (value) => {
					this.tine.settings.syncProperties = value;
					await this.tine.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("页面属性写入格式")
			.setDesc(
				"在 Tine 里改的属性，写进 .md 文件时用哪种语法。" +
					"Obsidian（默认）= YAML frontmatter（文件顶部的 --- 块），Obsidian 的属性面板、搜索、标签、Dataview 都能读；" +
					"Tine = 文件顶部的 key:: value 属性行（Logseq/Tine 格式），Obsidian 只当正文文字。" +
					"两种格式在 Tine 里都显示成同样的属性行，切换后下一次保存生效。" +
					"同一开关也在 Tine 自己的设置页里（设置 → 文件/属性），两边同步。",
			)
			.addDropdown((dropdown) =>
				dropdown
					.addOption("obsidian", "Obsidian — YAML frontmatter")
					.addOption("tine", "Tine — key:: value 属性块")
					.setValue(this.tine.editorPrefs().pagePropertiesFormat)
					.onChange(async (value) => {
						await this.tine.updateEditorPrefs({
							pagePropertiesFormat: value === "tine" ? "tine" : "obsidian",
						});
					}),
			);

		new Setting(containerEl)
			.setName("页面属性只读")
			.setDesc(
				"默认开启。开启后 Tine 里的页面属性只能查看：属性行、完整 YAML 按钮和 Tine 属性面板都不能改；" +
					"Obsidian 原生的「笔记属性」面板仍可编辑。关闭后 Tine 也能直接改页面属性。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.editorPrefs().pagePropertiesReadOnly !== false).onChange(async (value) => {
					await this.tine.updateEditorPrefs({ pagePropertiesReadOnly: value });
				}),
			);

		containerEl.createEl("h4", { text: "内核全局快捷键" });
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"下面两个系统级热键分别开关、分别改键，Obsidian 在后台也能用；关掉其中一项只注销这一项，不影响另一项。"
				+ "组合键写法如 Ctrl+Alt+L，支持 Ctrl / Alt / Shift / Win 加字母、数字、F1–F24、方向键。"
				+ "Obsidian 内的命令快捷键（Mod+Shift+L / K / J）在「设置 → 快捷键」里单独改。",
		});

		const hotkeyRow = (
			name: string,
			desc: string,
			enabledKey: "globalHotkeyLinkEnabled" | "globalHotkeyLinkBlockEnabled",
			key: "globalHotkeyLink" | "globalHotkeyLinkBlock",
			fallback: string,
		): void => {
			let timer: number | null = null;
			let textCtl: TextComponent | null = null;
			const commit = async (): Promise<void> => {
				if (timer !== null) {
					window.clearTimeout(timer);
					timer = null;
				}
				await this.applyHotkeyField(key, fallback, textCtl);
			};
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addToggle((toggle) =>
					toggle
						.setValue(this.tine.settings[enabledKey] !== false)
						.onChange(async (value) => {
							this.tine.settings[enabledKey] = value;
							textCtl?.setDisabled(!value);
							await this.tine.saveSettings();
							await this.tine.pushHotkeySetting();
							this.renderHotkeyStatus();
						}),
				)
				.addText((text) => {
					textCtl = text;
					text
						.setPlaceholder(fallback)
						.setValue(this.tine.settings[key] ?? fallback)
						.setDisabled(this.tine.settings[enabledKey] === false)
						.onChange((value) => {
							this.tine.settings[key] = value;
							// 边打字边生效：停手 800ms 就推给内核，不用等光标离开。
							if (timer !== null) window.clearTimeout(timer);
							timer = window.setTimeout(() => {
								timer = null;
								void this.applyHotkeyField(key, fallback, null);
							}, 800);
						});
					text.inputEl.addEventListener("blur", () => void commit());
					text.inputEl.addEventListener("keydown", (event: KeyboardEvent) => {
						if (event.key === "Enter") {
							event.preventDefault();
							text.inputEl.blur();
						}
					});
				});
		};

		hotkeyRow(
			"生成文档链接文件",
			"默认 Ctrl+Alt+L。关闭后只注销这一项；输入框会变灰，但保留已设置的组合键。",
			"globalHotkeyLinkEnabled",
			"globalHotkeyLink",
			DEFAULT_GLOBAL_HOTKEY_LINK,
		);
		hotkeyRow(
			"链接到笔记里的块",
			"默认 Ctrl+Alt+K。打开块选择器，从当前笔记里挑一个块生成链接文件；关闭后不影响上面那一项。",
			"globalHotkeyLinkBlockEnabled",
			"globalHotkeyLinkBlock",
			DEFAULT_GLOBAL_HOTKEY_LINK_BLOCK,
		);

		this.hotkeyStatusEl = containerEl.createDiv({ cls: "tine-hotkey-status" });
		this.renderHotkeyStatus();

		new Setting(containerEl)
			.setName("预加载并常驻 Tine 编辑器")
			.setDesc(
				"默认关闭：只在真正打开 Tine 时启动编辑器，关掉最后一个 Tine 标签页就释放 iframe 内存。"
					+ "开启后启动即在后台常驻一个 Tine 前端实例（共享图），换笔记/切标签不再冷启动，"
					+ "代价是长期多占一份前端与整库图的内存。",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.tine.settings.preloadEditor === true).onChange(async (value) => {
					this.tine.settings.preloadEditor = value;
					if (value) this.tine.editor.preload();
					else if (!this.tine.editor.current) this.tine.editor.destroy();
					await this.tine.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("随 Obsidian 启动打开 Tine")
			.setDesc(
				"启动后若上次布局里开着 Tine，就用标签页恢复上次在 Tine 里看的笔记；"
					+ "如果上次已经手动关掉 Tine，则不会强行补开，等你再次手动打开。"
					+ "不会替换当前笔记。",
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
			.setName("显示帮助悬浮按钮")
			.setDesc("Tine 编辑区右下角的 ? 帮助悬浮图标；默认关闭。关闭后仍可从命令面板或 Tine 设置打开帮助。")
			.addToggle((toggle) =>
				toggle.setValue(this.tine.editorPrefs().showHelpButton).onChange(async (value) => {
					await this.tine.updateEditorPrefs({ showHelpButton: value });
				}),
			);

		this.shortcutSettings(containerEl);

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
	/**
	 * Tine 自带设置页的「快捷键」搬到这里：命令目录由运行中的 Tine iframe
	 * 提供（label / 默认键位 / scope 都只有 Tine 知道），插件只保存覆盖。
	 * 输入框接受 Tine 的绑定语法（`t w` 是两段序列，多个备选用逗号分隔），
	 * 也可以点键盘按钮直接录制一个组合键。
	 */
	private shortcutSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName("Tine 快捷键").setHeading();
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"这里直接修改 Tine 自己的命令键位，和 Tine 设置页的 Keyboard shortcuts 是同一份覆盖：保存进插件 data.json，重启后继续生效；"
				+ "在 Tine 里改键位也会回写到这里。输入框里 t w 表示依次按 t、w 两段；多个备选键位用逗号分隔；留空表示解除绑定。",
		});

		new Setting(containerEl)
			.setName("筛选命令")
			.setDesc("按命令名、命令 id 或当前键位过滤；命令很多时用它快速定位。")
			.addText((text) =>
				text
					.setPlaceholder("例如 toggle-wide-mode 或 t w")
					.onChange((value) => {
						this.shortcutFilter = value.trim();
						this.renderShortcutRows();
					}),
			);

		new Setting(containerEl)
			.setName("刷新命令目录")
			.setDesc("目录由当前 Tine 前端提供；Tine 尚未启动时会在后台预热后读取。")
			.addButton((button) =>
				button
					.setButtonText("刷新")
					.setTooltip("重新从 Tine 读取命令与当前键位")
					.onClick(() => void this.loadShortcutRows(true)),
			);

		this.shortcutFilter = "";
		this.shortcutListEl = containerEl.createDiv({ cls: "tine-shortcut-list" });
		this.shortcutRows = this.tine.shortcutCatalog();
		if (this.shortcutRows.length > 0) this.renderShortcutRows();
		else {
			this.shortcutListEl.createEl("p", {
				cls: "setting-item-description",
				text: "正在从 Tine 读取快捷键目录…",
			});
		}
		void this.loadShortcutRows(false);
	}

	private async loadShortcutRows(manual: boolean): Promise<void> {
		const request = ++this.shortcutRequest;
		const rows = await this.tine.refreshShortcutCatalog();
		if (request !== this.shortcutRequest || !this.shortcutListEl) return;
		if (rows && rows.length > 0) {
			this.shortcutRows = rows;
			this.renderShortcutRows();
			if (manual) new Notice(`已读取 ${rows.length} 个 Tine 命令的快捷键`);
			return;
		}
		if (this.shortcutRows.length > 0) {
			this.renderShortcutRows();
			return;
		}
		this.shortcutListEl.empty();
		this.shortcutListEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"暂时读不到 Tine 的快捷键目录。请先打开一次 Tine 视图，或确认 Tine 前端已经构建并部署；"
				+ "读取成功后这里会自动出现命令列表。",
		});
	}

	private renderShortcutRows(): void {
		const list = this.shortcutListEl;
		if (!list) return;
		list.empty();
		const terms = this.shortcutFilter.toLocaleLowerCase().split(/\s+/).filter(Boolean);
		const matches = (...values: (string | undefined)[]) => {
			const text = values.filter(Boolean).join(" ").toLocaleLowerCase();
			return terms.every((term) => text.includes(term));
		};
		const rows = this.shortcutRows.filter((row) =>
			matches(row.label, row.english, row.id, formatShortcutInput(row.effective), row.binding),
		);
		if (rows.length === 0) {
			list.createEl("p", {
				cls: "setting-item-description",
				text: this.shortcutRows.length === 0 ? "还没有读到命令目录。" : "没有匹配的 Tine 命令。",
			});
			return;
		}

		const groups: { scope: TineShortcutCatalogRow["scope"]; title: string; description: string }[] = [
			{ scope: "global", title: "全局快捷键", description: "应用各处可用；带修饰键的组合优先。" },
			{ scope: "select", title: "选择模式", description: "没有文本编辑器焦点、选中块或页面时可用。" },
			{ scope: "editor", title: "编辑状态", description: "在块编辑器里打字时可用。" },
		];
		for (const group of groups) {
			const groupRows = rows.filter((row) => row.scope === group.scope);
			if (groupRows.length === 0) continue;
			const section = list.createDiv({ cls: "tine-shortcut-group" });
			section.createEl("h4", { text: group.title });
			section.createEl("p", { cls: "setting-item-description", text: group.description });
			for (const row of groupRows) this.shortcutRow(section, row);
		}
	}

	private shortcutRow(containerEl: HTMLElement, row: TineShortcutCatalogRow): void {
		const defaultText = row.binding || "无";
		const aliasText = row.alias ? ` · 备用 ${row.alias}` : "";
		const setting = new Setting(containerEl)
			.setName(row.label)
			.setDesc(`${row.id} · 默认 ${defaultText}${aliasText}${row.overridden ? " · 已自定义" : ""}`);

		setting.addText((text) => {
			text
				.setPlaceholder("未绑定")
				.setValue(formatShortcutInput(row.effective))
				.onChange(() => undefined);
			text.inputEl.spellcheck = false;
			text.inputEl.addClass("tine-shortcut-input");
			text.inputEl.setAttribute("aria-label", `${row.label} 的 Tine 快捷键`);
			// 原生 change 在回车或失焦时触发，避免每敲一个字都写盘、推 iframe。
			text.inputEl.addEventListener("change", () => {
				const next = parseShortcutInput(text.getValue());
				const current = formatShortcutInput(row.effective);
				if (formatShortcutInput(next) === current) return;
				void this.saveShortcut(row.id, next);
			});
		});

		setting.addExtraButton((button) =>
			button
				.setIcon("keyboard")
				.setTooltip("录制一个 Tine 快捷键")
				.onClick(() => {
					new TineShortcutRecorderModal(this.app, (binding) => {
						void this.saveShortcut(row.id, binding);
					}).open();
				}),
		);

		setting.addExtraButton((button) =>
			button
				.setIcon("rotate-ccw")
				.setTooltip("恢复默认键位")
				.setDisabled(!row.overridden)
				.onClick(async () => {
					await this.saveShortcut(row.id, null);
				}),
		);
	}

	private async saveShortcut(id: string, binding: TineShortcutBinding | null): Promise<void> {
		try {
			await this.tine.setTineShortcut(id, binding);
			// Tine 前端会立刻收到新覆盖；拉回目录拿到真实的 effective（可能落回
			// config.edn 或默认值），而不是由宿主猜测。
			const rows = await this.tine.refreshShortcutCatalog();
			if (rows && rows.length > 0) this.shortcutRows = rows;
			this.renderShortcutRows();
		} catch (error) {
			console.error("Tine outline: saving shortcut failed", error);
			new Notice(`保存 Tine 快捷键失败：${String((error as Error)?.message ?? error)}`);
		}
	}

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

/** One-chord recorder for the settings page. Multi-chord sequences remain
 *  editable in the row text field; recording a single chord covers the common
 *  case and mirrors Tine's own keycap capture. */
class TineShortcutRecorderModal extends Modal {
	private readonly onCapture: (binding: string) => void;
	private readonly keydown = (event: KeyboardEvent) => this.capture(event);

	constructor(app: App, onCapture: (binding: string) => void) {
		super(app);
		this.onCapture = onCapture;
	}

	onOpen(): void {
		this.contentEl.empty();
		this.contentEl.createEl("h2", { text: "录制 Tine 快捷键" });
		this.contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "按下要绑定的组合键；Esc 取消，Backspace 解除绑定。需要多段序列（例如 t w）时，取消后在输入框里直接填写。",
		});
		const status = this.contentEl.createEl("div", {
			text: "等待按键…",
			attr: { role: "status" },
		});
		status.style.cssText = "margin:16px 0;padding:12px;border:1px solid var(--background-modifier-border);border-radius:8px;font-family:var(--font-monospace);";
		window.addEventListener("keydown", this.keydown, true);
	}

	onClose(): void {
		window.removeEventListener("keydown", this.keydown, true);
		this.contentEl.empty();
	}

	private capture(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229 || event.repeat) return;
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopImmediatePropagation();
			this.close();
			return;
		}
		const binding = shortcutFromKeyboardEvent(event);
		if (!binding) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		if (binding === "backspace" || binding === "delete") {
			this.onCapture("false");
			this.close();
			return;
		}
		this.onCapture(binding);
		this.close();
	}
}

const MODIFIER_KEYS = new Set(["control", "shift", "alt", "meta", "super", "hyper", "os", "altgraph", "capslock"]);

/** Turn an Obsidian keydown into the same chord string Tine's keybindings use. */
function shortcutFromKeyboardEvent(event: KeyboardEvent): string | null {
	const rawKey = event.key.toLowerCase();
	if (MODIFIER_KEYS.has(rawKey) || /^(Control|Shift|Alt|Meta|OS|Super|Hyper)(Left|Right)?$/.test(event.code)) {
		return null;
	}
	let key = event.code === "Tab" ? "tab" : rawKey;
	if (event.shiftKey && event.code === "Slash" && key === "/") key = "?";
	switch (key) {
		case "arrowup": key = "up"; break;
		case "arrowdown": key = "down"; break;
		case "arrowleft": key = "left"; break;
		case "arrowright": key = "right"; break;
		case "escape": key = "esc"; break;
		case " ":
		case "spacebar": key = "space"; break;
		default: break;
	}
	if (!key || key === "dead" || key === "unidentified") return null;

	const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
	const parts: string[] = [];
	if (isMac) {
		if (event.ctrlKey) parts.push("ctrl");
		if (event.metaKey) parts.push("mod");
	} else {
		if (event.ctrlKey) parts.push("mod");
		if (event.metaKey) parts.push("super");
	}
	if (event.altKey) parts.push("alt");
	if (event.shiftKey) parts.push("shift");
	parts.push(key);
	return parts.join("+");
}

