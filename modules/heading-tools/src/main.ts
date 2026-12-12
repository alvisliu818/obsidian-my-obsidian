/**
 * 标题拆分与合并（2026-12-12 自建）。
 *
 * 一组命令，不是单独的文件树视图：
 *  - 按 H1-H6 拆分当前笔记，子笔记继承 frontmatter，原笔记可改为索引；
 *  - 多选笔记按顺序拼接，或按同名标题合并；
 *  - 把当前文件夹按目录结构合并成一篇；
 *  - 把当前笔记里的 [[笔记#标题]] 行展开成目标章节正文。
 *
 * 纯解析逻辑在 headingUtils.ts；这里只负责 Vault 读写、弹窗和命令。
 */
import {
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	TFolder,
	normalizePath,
	type App,
} from "obsidian";
import {
	DEFAULT_MERGE_OPTIONS,
	DEFAULT_SPLIT_OPTIONS,
	buildSplitChildContent,
	buildSplitIndexContent,
	cleanInheritedFrontmatter,
	extractSection,
	expandHeadingLinks,
	mergeFolderTree,
	mergeNotesByFile,
	mergeNotesByHeading,
	parseHeadings,
	sanitizeFilename,
	splitFrontmatter,
	splitMarkdownByHeadings,
	type FolderMergeNode,
	type IndexLink,
	type MergeOptions,
	type MergeSource,
	type SplitOptions,
} from "./headingUtils";

type OriginalAction = "index" | "keep";

interface HeadingToolsSettings extends SplitOptions, MergeOptions {
	/** 默认拆分级别（1-6）；运行命令时仍可临时改。 */
	splitLevel: number;
	/** 合并稿标题级别（1-6）。 */
	mergeHeadingLevel: number;
	/** 空 = 原笔记所在目录。 */
	splitFolder: string;
	/** 拆分后原笔记：改为索引 / 原样保留。 */
	originalAction: OriginalAction;
	/** 空 = 合并结果放第一篇源笔记所在目录。 */
	mergeOutputFolder: string;
	/** 合并后把源笔记移入 Obsidian 回收站。 */
	trashMergeSources: boolean;
}

const DEFAULT_SETTINGS: HeadingToolsSettings = {
	...DEFAULT_SPLIT_OPTIONS,
	...DEFAULT_MERGE_OPTIONS,
	splitLevel: DEFAULT_SPLIT_OPTIONS.level,
	mergeHeadingLevel: DEFAULT_MERGE_OPTIONS.headingLevel,
	splitFolder: "",
	originalAction: "index",
	mergeOutputFolder: "",
	trashMergeSources: false,
};

function sanitizeSettings(raw: Partial<HeadingToolsSettings> | null): HeadingToolsSettings {
	const level = Number(raw?.splitLevel);
	const mergeLevel = Number(raw?.mergeHeadingLevel);
	return {
		...DEFAULT_SETTINGS,
		...raw,
		splitLevel: Number.isFinite(level) && level >= 1 && level <= 6 ? Math.round(level) : DEFAULT_SETTINGS.splitLevel,
		mergeHeadingLevel:
			Number.isFinite(mergeLevel) && mergeLevel >= 1 && mergeLevel <= 6
				? Math.round(mergeLevel)
				: DEFAULT_SETTINGS.mergeHeadingLevel,
		splitFolder: String(raw?.splitFolder ?? ""),
		mergeOutputFolder: String(raw?.mergeOutputFolder ?? ""),
		originalAction: raw?.originalAction === "keep" ? "keep" : "index",
		trashMergeSources: raw?.trashMergeSources === true,
	};
}

function uniquePath(app: App, folder: string, base: string, extension = "md"): string {
	const cleanBase = sanitizeFilename(base);
	let path = normalizePath(`${folder ? `${folder}/` : ""}${cleanBase}.${extension}`);
	let i = 2;
	while (app.vault.getAbstractFileByPath(path)) {
		path = normalizePath(`${folder ? `${folder}/` : ""}${cleanBase} ${i}.${extension}`);
		i++;
	}
	return path;
}

function stamp(): string {
	const d = new Date();
	const pad = (n: number): string => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`;
}

class SplitModal extends Modal {
	private readonly plugin: HeadingToolsPlugin;
	private readonly file: TFile;
	private levelEl!: HTMLSelectElement;
	private folderEl!: HTMLInputElement;
	private keepHeadingEl!: HTMLInputElement;
	private normalizeEl!: HTMLInputElement;
	private inheritEl!: HTMLInputElement;
	private prefixEl!: HTMLInputElement;
	private originalEl!: HTMLSelectElement;

	constructor(app: App, plugin: HeadingToolsPlugin, file: TFile) {
		super(app);
		this.plugin = plugin;
		this.file = file;
	}

	onOpen(): void {
		this.contentEl.empty();
		this.contentEl.addClass("myobs-heading-modal");
		this.contentEl.createEl("h2", { text: `按标题拆分 · ${this.file.basename}` });
		this.contentEl.createEl("p", {
			text: "只在该级别的标题处切分；更低级别的子标题会留在对应子笔记里。",
		});
		const grid = this.contentEl.createDiv({ cls: "myobs-heading-form" });
		this.levelEl = this.selectRow(grid, "拆分级别", ["H1", "H2", "H3", "H4", "H5", "H6"], this.plugin.settings.splitLevel - 1);
		this.folderEl = this.textRow(
			grid,
			"输出目录",
			this.plugin.settings.splitFolder,
			this.file.parent?.path ? `空 = ${this.file.parent.path}` : "空 = 库根",
		);
		this.originalEl = this.selectRow(grid, "原笔记", ["改为索引", "原样保留"], this.plugin.settings.originalAction === "keep" ? 1 : 0);
		this.keepHeadingEl = this.checkRow(grid, "子笔记保留标题行", this.plugin.settings.keepHeading);
		this.normalizeEl = this.checkRow(grid, "标题统一为 H1（子标题整体上移）", this.plugin.settings.normalizeHeadingLevel);
		this.inheritEl = this.checkRow(grid, "继承 frontmatter（去掉 aliases）", this.plugin.settings.inheritFrontmatter);
		this.prefixEl = this.checkRow(grid, "文件名加 01- 序号", this.plugin.settings.prefixWithIndex);
		const buttons = this.contentEl.createDiv({ cls: "myobs-tag-modal__buttons" });
		const ok = buttons.createEl("button", { text: "开始拆分", cls: "mod-cta" });
		ok.type = "button";
		ok.addEventListener("click", () => void this.submit());
		const cancel = buttons.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
	}

	private selectRow(host: HTMLElement, label: string, options: string[], selected: number): HTMLSelectElement {
		const row = host.createDiv({ cls: "myobs-heading-form__row" });
		row.createSpan({ cls: "myobs-heading-form__label", text: label });
		const select = row.createEl("select");
		options.forEach((text, i) => {
			const opt = select.createEl("option", { text, value: String(i) });
			if (i === selected) opt.selected = true;
		});
		return select;
	}

	private textRow(host: HTMLElement, label: string, value: string, placeholder: string): HTMLInputElement {
		const row = host.createDiv({ cls: "myobs-heading-form__row" });
		row.createSpan({ cls: "myobs-heading-form__label", text: label });
		const input = row.createEl("input", { type: "text", value, placeholder });
		return input;
	}

	private checkRow(host: HTMLElement, label: string, checked: boolean): HTMLInputElement {
		const row = host.createDiv({ cls: "myobs-heading-form__row myobs-heading-form__row--check" });
		const input = row.createEl("input", { type: "checkbox" });
		input.checked = checked;
		row.createSpan({ text: label });
		return input;
	}

	private async submit(): Promise<void> {
		const options: SplitOptions & { splitFolder: string; originalAction: OriginalAction } = {
			level: Number(this.levelEl.value) + 1,
			keepHeading: this.keepHeadingEl.checked,
			normalizeHeadingLevel: this.normalizeEl.checked,
			inheritFrontmatter: this.inheritEl.checked,
			prefixWithIndex: this.prefixEl.checked,
			splitFolder: this.folderEl.value.trim(),
			originalAction: this.originalEl.value === "1" ? "keep" : "index",
		};
		this.close();
		await this.plugin.splitFile(this.file, options);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class MergeModal extends Modal {
	private readonly plugin: HeadingToolsPlugin;
	private readonly allFiles: TFile[];
	private readonly activeFolder: string;
	private readonly selected = new Map<string, TFile>();
	private listEl!: HTMLElement;
	private searchEl!: HTMLInputElement;
	private modeEl!: HTMLSelectElement;
	private outputEl!: HTMLInputElement;
	private trashEl!: HTMLInputElement;
	private filter = "";
	private scopeAll = false;

	constructor(app: App, plugin: HeadingToolsPlugin) {
		super(app);
		this.plugin = plugin;
		const active = app.workspace.getActiveFile();
		this.activeFolder = active?.parent?.path ?? "";
		this.allFiles = app.vault
			.getMarkdownFiles()
			.sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));
		if (active && active.extension === "md") this.selected.set(active.path, active);
	}

	private scopedFiles(): TFile[] {
		return this.scopeAll
			? this.allFiles
			: this.allFiles.filter((f) => f.parent?.path === this.activeFolder);
	}

	onOpen(): void {
		this.contentEl.empty();
		this.contentEl.addClass("myobs-heading-modal");
		this.contentEl.createEl("h2", { text: "合并笔记" });
		this.contentEl.createEl("p", {
			text: "勾选顺序就是合并顺序；默认已选当前笔记。可搜索并勾选全库文件。",
		});
		const top = this.contentEl.createDiv({ cls: "myobs-heading-merge__top" });
		this.searchEl = top.createEl("input", { type: "search", placeholder: "筛选文件…", cls: "myobs-heading-merge__search" });
		this.searchEl.addEventListener("input", () => {
			this.filter = this.searchEl.value.toLocaleLowerCase();
			this.renderList();
		});
		const scopeLabel = top.createEl("label", { cls: "myobs-heading-merge__scope" });
		const scope = scopeLabel.createEl("input", { type: "checkbox" });
		scopeLabel.createSpan({ text: "全库" });
		scope.addEventListener("change", () => {
			this.scopeAll = scope.checked;
			this.renderList();
		});
		const all = top.createEl("button", { text: "全选当前筛选" });
		all.type = "button";
		all.addEventListener("click", () => {
			for (const file of this.filtered().slice(0, 400)) this.selected.set(file.path, file);
			this.renderList();
		});
		const clear = top.createEl("button", { text: "清空" });
		clear.type = "button";
		clear.addEventListener("click", () => {
			this.selected.clear();
			this.renderList();
		});
		this.listEl = this.contentEl.createDiv({ cls: "myobs-heading-merge__list" });
		this.renderList();
		const form = this.contentEl.createDiv({ cls: "myobs-heading-form" });
		this.modeEl = this.selectRowFor(form, "合并方式", ["按文件顺序拼接", "按同名标题合并"]);
		this.outputEl = this.textRowFor(form, "输出文件名", `合并笔记 ${stamp()}`, "不含 .md");
		this.trashEl = this.checkRowFor(form, "合并后把源笔记移到回收站", this.plugin.settings.trashMergeSources);
		const buttons = this.contentEl.createDiv({ cls: "myobs-tag-modal__buttons" });
		const ok = buttons.createEl("button", { text: "开始合并", cls: "mod-cta" });
		ok.type = "button";
		ok.addEventListener("click", () => void this.submit());
		const cancel = buttons.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
	}

	private filtered(): TFile[] {
		const files = this.scopedFiles();
		if (!this.filter) return files;
		return files.filter((f) => f.path.toLocaleLowerCase().includes(this.filter));
	}

	private renderList(): void {
		if (!this.listEl) return;
		this.listEl.empty();
		const filtered = this.filtered();
		if (!filtered.length) {
			this.listEl.createDiv({ cls: "myobs-tag-center__empty", text: "没有匹配的笔记。" });
			return;
		}
		for (const file of filtered.slice(0, 400)) {
			const row = this.listEl.createEl("label", { cls: "myobs-heading-merge__row" });
			const check = row.createEl("input", { type: "checkbox" });
			check.checked = this.selected.has(file.path);
			check.addEventListener("change", () => {
				if (check.checked) this.selected.set(file.path, file);
				else this.selected.delete(file.path);
			});
			row.createSpan({ cls: "myobs-heading-merge__name", text: file.basename });
			row.createSpan({ cls: "myobs-heading-merge__path", text: file.parent?.path ?? "" });
		}
		if (filtered.length > 400) {
			this.listEl.createDiv({ cls: "myobs-tag-page-block__more", text: `只显示前 400 篇（共 ${filtered.length} 篇），用搜索缩小范围。` });
		}
	}

	private selectRowFor(host: HTMLElement, label: string, options: string[]): HTMLSelectElement {
		const row = host.createDiv({ cls: "myobs-heading-form__row" });
		row.createSpan({ cls: "myobs-heading-form__label", text: label });
		const select = row.createEl("select");
		options.forEach((text, i) => {
			const opt = select.createEl("option", { text, value: String(i) });
			if (i === 0) opt.selected = true;
		});
		return select;
	}

	private textRowFor(host: HTMLElement, label: string, value: string, placeholder: string): HTMLInputElement {
		const row = host.createDiv({ cls: "myobs-heading-form__row" });
		row.createSpan({ cls: "myobs-heading-form__label", text: label });
		return row.createEl("input", { type: "text", value, placeholder });
	}

	private checkRowFor(host: HTMLElement, label: string, checked: boolean): HTMLInputElement {
		const row = host.createDiv({ cls: "myobs-heading-form__row myobs-heading-form__row--check" });
		const input = row.createEl("input", { type: "checkbox" });
		input.checked = checked;
		row.createSpan({ text: label });
		return input;
	}

	private async submit(): Promise<void> {
		const files = [...this.selected.values()];
		if (!files.length) {
			new Notice("至少选择一篇笔记");
			return;
		}
		const outputName = this.outputEl.value.trim() || `合并笔记 ${stamp()}`;
		const options: MergeOptions & { mode: "file" | "heading"; outputName: string; trash: boolean } = {
			mode: this.modeEl.value === "1" ? "heading" : "file",
			outputName,
			trash: this.trashEl.checked,
			headingLevel: this.plugin.settings.mergeHeadingLevel,
			titleFromFilename: this.plugin.settings.titleFromFilename,
			addSourceLink: this.plugin.settings.addSourceLink,
			demoteSourceHeadings: this.plugin.settings.demoteSourceHeadings,
		};
		this.close();
		await this.plugin.mergeFiles(files, options);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class HeadingToolsSettingTab extends PluginSettingTab {
	private readonly owner: HeadingToolsPlugin;

	constructor(app: App, plugin: HeadingToolsPlugin) {
		super(app, plugin);
		this.owner = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("myobs-heading-settings");
		containerEl.createEl("h2", { text: "标题拆分与合并" });

		new Setting(containerEl)
			.setName("默认拆分级别")
			.setDesc("命令弹窗里仍可临时改。")
			.addDropdown((dropdown) => {
				for (let i = 1; i <= 6; i++) dropdown.addOption(String(i), `H${i}`);
				dropdown.setValue(String(this.owner.settings.splitLevel)).onChange(async (value) => {
					this.owner.settings.splitLevel = Number(value);
					await this.owner.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("默认拆分目录")
			.setDesc("空 = 原笔记所在目录。")
			.addText((text) =>
				text.setValue(this.owner.settings.splitFolder).onChange(async (value) => {
					this.owner.settings.splitFolder = value.trim();
					await this.owner.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("拆分后原笔记")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("index", "改为索引")
					.addOption("keep", "原样保留")
					.setValue(this.owner.settings.originalAction)
					.onChange(async (value) => {
						this.owner.settings.originalAction = value === "keep" ? "keep" : "index";
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("子笔记保留标题行")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.keepHeading).onChange(async (value) => {
					this.owner.settings.keepHeading = value;
					await this.owner.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("标题统一为 H1")
			.setDesc("子笔记里的下级标题整体上移，避免每篇都从 H2 开始。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.normalizeHeadingLevel).onChange(async (value) => {
					this.owner.settings.normalizeHeadingLevel = value;
					await this.owner.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("继承 frontmatter")
			.setDesc("会去掉 aliases/alias/cssclasses，并加 split-from；标签等其余字段保留。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.inheritFrontmatter).onChange(async (value) => {
					this.owner.settings.inheritFrontmatter = value;
					await this.owner.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("文件名加序号")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.prefixWithIndex).onChange(async (value) => {
					this.owner.settings.prefixWithIndex = value;
					await this.owner.saveSettings();
				}),
			);

		containerEl.createEl("h3", { text: "合并" });
		new Setting(containerEl)
			.setName("合并稿标题级别")
			.addDropdown((dropdown) => {
				for (let i = 1; i <= 6; i++) dropdown.addOption(String(i), `H${i}`);
				dropdown.setValue(String(this.owner.settings.mergeHeadingLevel)).onChange(async (value) => {
					this.owner.settings.mergeHeadingLevel = Number(value);
					await this.owner.saveSettings();
				});
			});
		new Setting(containerEl)
			.setName("默认输出目录")
			.setDesc("空 = 第一篇源笔记所在目录。")
			.addText((text) =>
				text.setValue(this.owner.settings.mergeOutputFolder).onChange(async (value) => {
					this.owner.settings.mergeOutputFolder = value.trim();
					await this.owner.saveSettings();
				}),
			);
		new Setting(containerEl)
			.setName("每篇加来源链接")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.addSourceLink).onChange(async (value) => {
					this.owner.settings.addSourceLink = value;
					await this.owner.saveSettings();
				}),
			);
		new Setting(containerEl)
			.setName("源笔记标题整体降级")
			.setDesc("合并到 H1 下时，源笔记里的 H1 → H2、H2 → H3，避免层级打架。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.demoteSourceHeadings).onChange(async (value) => {
					this.owner.settings.demoteSourceHeadings = value;
					await this.owner.saveSettings();
				}),
			);
		new Setting(containerEl)
			.setName("合并后把源笔记移入回收站")
			.setDesc("默认关闭；开启后仍可在 Obsidian 回收站恢复。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.trashMergeSources).onChange(async (value) => {
					this.owner.settings.trashMergeSources = value;
					await this.owner.saveSettings();
				}),
			);
	}
}

export default class HeadingToolsPlugin extends Plugin {
	settings: HeadingToolsSettings = { ...DEFAULT_SETTINGS };

	async onload(): Promise<void> {
		this.settings = sanitizeSettings((await this.loadData()) as Partial<HeadingToolsSettings> | null);
		this.addSettingTab(new HeadingToolsSettingTab(this.app, this));

		this.addCommand({
			id: "heading-tools-split",
			name: "按标题拆分当前笔记…",
			callback: () => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md") {
					new Notice("请先打开一篇 Markdown 笔记");
					return;
				}
				new SplitModal(this.app, this, file).open();
			},
		});
		this.addCommand({
			id: "heading-tools-merge",
			name: "合并笔记（多选 / 按同名标题）…",
			callback: () => new MergeModal(this.app, this).open(),
		});
		this.addCommand({
			id: "heading-tools-merge-folder",
			name: "合并当前文件夹为笔记",
			callback: () => void this.mergeActiveFolder(),
		});
		this.addCommand({
			id: "heading-tools-expand-links",
			name: "展开当前笔记中的标题链接",
			callback: () => void this.expandActiveLinks(),
		});
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	async splitFile(file: TFile, options: SplitOptions & { splitFolder: string; originalAction: OriginalAction }): Promise<void> {
		const content = await this.app.vault.cachedRead(file);
		const result = splitMarkdownByHeadings(content, options.level);
		if (!result.sections.length) {
			new Notice(`没有找到 H${options.level} 标题`);
			return;
		}
		const parentFolder = file.parent?.path ?? "";
		const folder = options.splitFolder ? normalizePath(options.splitFolder) : parentFolder;
		if (folder) await this.ensureFolder(folder);
		const parsed = splitFrontmatter(content);
		const links: IndexLink[] = [];
		const created: TFile[] = [];
		const intros: string[] = [];
		for (let i = 0; i < result.sections.length; i++) {
			const section = result.sections[i];
			const prefix = options.prefixWithIndex ? `${String(i + 1).padStart(2, "0")} - ` : "";
			const path = uniquePath(this.app, folder, `${prefix}${sanitizeFilename(section.heading)}`);
			const body = buildSplitChildContent(section, {
				...options,
				sourceName: file.basename,
				sourceFrontmatter: parsed.raw,
			});
			const createdFile = await this.app.vault.create(path, body);
			created.push(createdFile);
			links.push({ heading: section.heading, link: createdFile.path.replace(/\.md$/i, "") });
		}
		if (result.intro.trim() && this.hasIntroText(result.intro)) {
			const introPath = uniquePath(this.app, folder, `${options.prefixWithIndex ? "00 - " : ""}前言`);
			const introContent = [
				options.inheritFrontmatter ? cleanInheritedFrontmatter(parsed.raw, file.basename) : "",
				result.intro.trim(),
				`> 来源：[[${file.basename}]]`,
			]
				.filter(Boolean)
				.join("\n\n");
			const introFile = await this.app.vault.create(introPath, `${introContent}\n`);
			created.push(introFile);
			links.unshift({ heading: "前言", link: introFile.path.replace(/\.md$/i, "") });
			intros.push(introFile.path);
		}
		const index = buildSplitIndexContent(content, links, file.basename);
		if (options.originalAction === "index") {
			await this.app.vault.process(file, () => index);
			await this.app.workspace.getLeaf("tab").openFile(file);
		} else {
			const indexPath = uniquePath(this.app, folder, `${file.basename} 索引`);
			const indexFile = await this.app.vault.create(indexPath, index);
			await this.app.workspace.getLeaf("tab").openFile(indexFile);
		}
		const introNote = intros.length ? "，另有前言" : "";
		new Notice(`已拆成 ${created.length} 篇${introNote}；索引已生成`);
	}

	private hasIntroText(intro: string): boolean {
		const withoutHeadings = parseHeadings(intro).length
			? intro
					.split(/\r?\n/)
					.filter((line) => !/^#{1,6}\s+/.test(line))
					.join("\n")
			: intro;
		return withoutHeadings.replace(/<!--[\s\S]*?-->/g, "").trim().length > 0;
	}

	async mergeFiles(
		files: TFile[],
		options: MergeOptions & { mode: "file" | "heading"; outputName: string; trash: boolean },
	): Promise<void> {
		if (!files.length) return;
		const sources: MergeSource[] = [];
		for (const file of files) {
			sources.push({ path: file.path, name: file.basename, content: await this.app.vault.cachedRead(file) });
		}
		const merged =
			options.mode === "heading"
				? mergeNotesByHeading(sources, 2, options)
				: mergeNotesByFile(sources, options);
		const folder = this.settings.mergeOutputFolder
			? normalizePath(this.settings.mergeOutputFolder)
			: files[0]?.parent?.path ?? "";
		if (folder) await this.ensureFolder(folder);
		const outputName = options.outputName || `合并笔记 ${stamp()}`;
		const path = uniquePath(this.app, folder, outputName);
		const output = await this.app.vault.create(path, merged);
		await this.app.workspace.getLeaf("tab").openFile(output);
		if (options.trash) {
			for (const file of files) await this.app.fileManager.trashFile(file);
		}
		new Notice(`已合并 ${files.length} 篇 → ${output.basename}`);
	}

	async mergeActiveFolder(): Promise<void> {
		const active = this.app.workspace.getActiveFile();
		if (!active || !active.parent) {
			new Notice("请先打开一篇笔记，或把光标放在文件树中的文件夹");
			return;
		}
		const folder = active.parent;
		const tree = await this.buildFolderTree(folder);
		if (!tree.files.length && !tree.children.length) {
			new Notice("这个文件夹里没有 Markdown 笔记");
			return;
		}
		const merged = mergeFolderTree(tree, {
			headingLevel: this.settings.mergeHeadingLevel,
			titleFromFilename: this.settings.titleFromFilename,
			addSourceLink: this.settings.addSourceLink,
			demoteSourceHeadings: this.settings.demoteSourceHeadings,
		});
		const parent = folder.parent?.path ?? "";
		if (parent) await this.ensureFolder(parent);
		const path = uniquePath(this.app, parent, `${folder.name} 合并 ${stamp()}`);
		const output = await this.app.vault.create(path, merged);
		await this.app.workspace.getLeaf("tab").openFile(output);
		new Notice(`已把 ${folder.name} 合并为 ${output.basename}`);
	}

	private async buildFolderTree(folder: TFolder): Promise<FolderMergeNode> {
		const files: FolderMergeNode["files"] = [];
		const children: FolderMergeNode[] = [];
		for (const child of folder.children) {
			if (child instanceof TFile && child.extension === "md") {
				files.push({ name: child.basename, content: await this.app.vault.cachedRead(child) });
			} else if (child instanceof TFolder) {
				children.push(await this.buildFolderTree(child));
			}
		}
		files.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
		children.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
		return { name: folder.name, files, children };
	}

	async expandActiveLinks(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== "md") {
			new Notice("请先打开一篇 Markdown 笔记");
			return;
		}
		const content = await this.app.vault.cachedRead(file);
		const cache = new Map<string, string>();
		const linkRe = /!?\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|[^\]]+)?\]\]/g;
		const matches = [...content.matchAll(linkRe)];
		for (const match of matches) {
			const name = match[1]?.trim();
			if (!name) continue;
			const target = this.app.metadataCache.getFirstLinkpathDest(name, file.path);
			if (!target) continue;
			try {
				cache.set(target.path, await this.app.vault.cachedRead(target));
			} catch {
				// 读失败就当缺失，原链接保留。
			}
		}
		const result = expandHeadingLinks(content, (name, heading) => {
			const target = this.app.metadataCache.getFirstLinkpathDest(name, file.path);
			if (!target) return null;
			const data = cache.get(target.path);
			if (data === undefined) return null;
			if (!heading) return data.trim();
			return extractSection(data, heading);
		});
		if (!result.expanded) {
			new Notice(result.missing.length ? `有 ${result.missing.length} 条链接无法展开` : "当前笔记里没有可展开的标题链接");
			return;
		}
		await this.app.vault.process(file, () => result.content);
		new Notice(`已展开 ${result.expanded} 条标题链接${result.missing.length ? `，${result.missing.length} 条保留` : ""}`);
	}

	private async ensureFolder(folder: string): Promise<void> {
		const parts = normalizePath(folder).split("/").filter(Boolean);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (!(this.app.vault.getAbstractFileByPath(current) instanceof TFolder)) {
				try {
					await this.app.vault.createFolder(current);
				} catch {
					// 已存在或并发创建。
				}
			}
		}
	}
}

