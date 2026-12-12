/**
 * 标签页面与标签管理（2026-12-12 自建）。
 *
 * 把「标签点击 → 同名页面」和标签维护合成一个模块：
 *  - 点击 #标签 打开/创建真实 Markdown 标签页（Tag to Page 的 Logseq 体验）；
 *  - 标签页里放 tag-page 代码块，列出引用该标签的笔记与子标签；
 *  - 标签中心树（TagFolder / Tags Overview 的浏览方式）+ 重命名/合并
 *    （Tag Wrangler）+ 颜色/分组（Colored Tags / Tag Group Manager）+
 *    快速打标签（Quick Tagger）。
 *
 * 所有标签页都是普通 .md：别名和 tag-page 标记写在 frontmatter，反链、
 * 图谱、同步、手机端都按普通笔记处理，不引入私有格式。
 */
import {
	Editor,
	EditorSuggest,
	ItemView,
	Menu,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	TFolder,
	WorkspaceLeaf,
	getAllTags,
	normalizePath,
	setIcon,
	type App,
	type CachedMetadata,
	type EditorPosition,
	type EditorSuggestContext,
	type EditorSuggestTriggerInfo,
} from "obsidian";
import {
	DEFAULT_RENAME_OPTIONS,
	DEFAULT_TAG_PAGE_SETTINGS,
	buildTagPageContent,
	buildTagTree,
	colorForTag,
	filterTagTree,
	flattenTagTree,
	isSameOrSubTag,
	isValidTag,
	normalizeTag,
	parseTagPageBlock,
	renameTagsInMarkdown,
	sanitizeTagPageSettings,
	tagAliasesFromFrontmatter,
	tagDisplay,
	tagKey,
	tagListFromValue,
	tagPageFilePath,
	type TagGroup,
	type TagPageSettings,
	type TagTreeNode,
} from "./tagUtils";

export const VIEW_TAG_CENTER = "myobs-tag-center";

interface OpenTagOptions {
	newPane?: boolean;
	createIfMissing?: boolean;
}

interface TagPageCandidate {
	tag: string;
	path: string;
}

function tagList(value: unknown): string[] {
	const list = tagListFromValue(value);
	return [...new Set(list.map((tag) => normalizeTag(tag)).filter(Boolean))];
}

function yamlString(value: string): string {
	return JSON.stringify(String(value));
}

function hexToRgba(color: string, alpha: number): string {
	const hex = color.trim();
	if (/^#[0-9a-f]{3}$/i.test(hex)) {
		const r = parseInt(hex[1] + hex[1], 16);
		const g = parseInt(hex[2] + hex[2], 16);
		const b = parseInt(hex[3] + hex[3], 16);
		return `rgba(${r}, ${g}, ${b}, ${alpha})`;
	}
	if (/^#[0-9a-f]{6}$/i.test(hex)) {
		const r = parseInt(hex.slice(1, 3), 16);
		const g = parseInt(hex.slice(3, 5), 16);
		const b = parseInt(hex.slice(5, 7), 16);
		return `rgba(${r}, ${g}, ${b}, ${alpha})`;
	}
	return hex;
}

function tagsFromCache(cache: CachedMetadata | null): string[] {
	if (!cache) return [];
	const all = getAllTags(cache);
	if (all && all.length) return all.map(normalizeTag).filter(Boolean);
	const out: string[] = [];
	for (const tag of cache.tags ?? []) out.push(normalizeTag(tag.tag));
	const fm = cache.frontmatter ?? {};
	for (const tag of tagList(fm.tags ?? fm.tag)) out.push(tag);
	return [...new Set(out.filter(Boolean))];
}

function tagFromElement(element: HTMLElement | null): string | null {
	if (!element) return null;
	let text = element.getAttribute("data-tag") ?? element.dataset.tag ?? element.textContent ?? "";
	text = text.trim();
	if (element.classList.contains("cm-hashtag-begin")) {
		text += element.nextElementSibling?.textContent ?? "";
	} else if (!text.startsWith("#") && element.previousElementSibling?.classList.contains("cm-hashtag-begin")) {
		text = (element.previousElementSibling.textContent ?? "") + text;
	}
	const tag = normalizeTag(text);
	return tag && isValidTag(tag) ? tag : null;
}

function openFileInLeaf(app: App, file: TFile, newPane: boolean): void {
	const leaf = newPane ? app.workspace.getLeaf("tab") : app.workspace.getLeaf(false);
	void leaf.openFile(file);
}

class TagChoiceModal extends Modal {
	private readonly title: string;
	private readonly placeholder: string;
	private readonly onSubmit: (tag: string) => void;
	private inputEl!: HTMLInputElement;
	private tags: string[] = [];

	constructor(app: App, title: string, placeholder: string, onSubmit: (tag: string) => void) {
		super(app);
		this.title = title;
		this.placeholder = placeholder;
		this.onSubmit = onSubmit;
	}

	onOpen(): void {
		this.contentEl.empty();
		this.contentEl.addClass("myobs-tag-modal");
		this.contentEl.createEl("h2", { text: this.title });
		const all = this.app.metadataCache.getTags() ?? {};
		this.tags = Object.keys(all).map(normalizeTag).filter(Boolean).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
		this.inputEl = this.contentEl.createEl("input", {
			type: "text",
			placeholder: this.placeholder,
			cls: "myobs-tag-modal__input",
		});
		const listId = `myobs-tag-list-${Math.random().toString(36).slice(2)}`;
		this.inputEl.setAttribute("list", listId);
		const datalist = this.contentEl.createEl("datalist");
		datalist.id = listId;
		for (const tag of this.tags.slice(0, 2000)) {
			const option = document.createElement("option");
			option.value = tag;
			datalist.appendChild(option);
		}
		const hint = this.contentEl.createDiv({ cls: "myobs-tag-modal__hint" });
		hint.setText("输入标签名，可带 #；嵌套标签用 / 分隔。");
		const buttons = this.contentEl.createDiv({ cls: "myobs-tag-modal__buttons" });
		const ok = buttons.createEl("button", { text: "确定", cls: "mod-cta" });
		ok.type = "button";
		ok.addEventListener("click", () => this.submit());
		const cancel = buttons.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
		this.inputEl.addEventListener("keydown", (evt) => {
			if (evt.key === "Enter") {
				evt.preventDefault();
				this.submit();
			}
		});
		window.setTimeout(() => this.inputEl.focus(), 0);
	}

	private submit(): void {
		const tag = normalizeTag(this.inputEl.value);
		if (!tag || !isValidTag(tag)) {
			new Notice("标签名无效");
			return;
		}
		this.close();
		this.onSubmit(tag);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class RenameTagModal extends Modal {
	private readonly plugin: TagPagesPlugin;
	private readonly oldTag: string;
	private readonly after?: () => void;
	private inputEl!: HTMLInputElement;
	private subCheckbox!: HTMLInputElement;

	constructor(app: App, plugin: TagPagesPlugin, oldTag: string, after?: () => void) {
		super(app);
		this.plugin = plugin;
		this.oldTag = oldTag;
		this.after = after;
	}

	onOpen(): void {
		this.contentEl.empty();
		this.contentEl.addClass("myobs-tag-modal");
		this.contentEl.createEl("h2", { text: "重命名或合并标签" });
		this.contentEl.createEl("p", {
			text: `#${this.oldTag} 当前被 ${this.plugin.tagFileCount(this.oldTag)} 篇笔记使用。改名会改写全库正文和 frontmatter；输入已有标签即合并。`,
		});
		this.inputEl = this.contentEl.createEl("input", {
			type: "text",
			placeholder: "新标签名，例如 project/alpha",
			cls: "myobs-tag-modal__input",
		});
		this.inputEl.value = this.oldTag;
		const label = this.contentEl.createEl("label", { cls: "myobs-tag-modal__check" });
		this.subCheckbox = label.createEl("input", { type: "checkbox" });
		this.subCheckbox.checked = true;
		label.createSpan({ text: "同时重命名子标签（#foo/child → #bar/child）" });
		const warning = this.contentEl.createDiv({ cls: "myobs-tag-modal__hint" });
		warning.setText("合并后无法区分原标签与目标标签的旧引用，建议先提交一次 git。");
		const buttons = this.contentEl.createDiv({ cls: "myobs-tag-modal__buttons" });
		const ok = buttons.createEl("button", { text: "开始改写", cls: "mod-cta" });
		ok.type = "button";
		ok.addEventListener("click", () => void this.submit());
		const cancel = buttons.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
		this.inputEl.addEventListener("keydown", (evt) => {
			if (evt.key === "Enter") {
				evt.preventDefault();
				void this.submit();
			}
		});
		window.setTimeout(() => {
			this.inputEl.focus();
			this.inputEl.select();
		}, 0);
	}

	private async submit(): Promise<void> {
		const next = normalizeTag(this.inputEl.value);
		if (!next || !isValidTag(next)) {
			new Notice("标签名无效");
			return;
		}
		if (tagKey(next) === tagKey(this.oldTag)) {
			new Notice("新标签和旧标签相同");
			return;
		}
		this.close();
		await this.plugin.renameTag(this.oldTag, next, this.subCheckbox.checked);
		this.after?.();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class MissingTagPageModal extends Modal {
	private readonly plugin: TagPagesPlugin;
	private readonly tag: string;
	private readonly newPane: boolean;

	constructor(app: App, plugin: TagPagesPlugin, tag: string, newPane: boolean) {
		super(app);
		this.plugin = plugin;
		this.tag = tag;
		this.newPane = newPane;
	}

	onOpen(): void {
		this.contentEl.empty();
		this.contentEl.addClass("myobs-tag-modal");
		this.contentEl.createEl("h2", { text: `#${this.tag} 还没有页面` });
		this.contentEl.createEl("p", { text: "要创建同名 Markdown 页面，还是回退到标签搜索？" });
		const buttons = this.contentEl.createDiv({ cls: "myobs-tag-modal__buttons" });
		const create = buttons.createEl("button", { text: "创建页面", cls: "mod-cta" });
		create.type = "button";
		create.addEventListener("click", () => {
			this.close();
			void this.plugin.createTagPage(this.tag).then((file) => {
				if (file) openFileInLeaf(this.plugin.app, file, this.newPane);
			});
		});
		const search = buttons.createEl("button", { text: "搜索标签" });
		search.type = "button";
		search.addEventListener("click", () => {
			this.close();
			void this.plugin.openTagSearch(this.tag);
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class TagColorModal extends Modal {	private readonly plugin: TagPagesPlugin;
	private readonly tag: string;
	private colorInput!: HTMLInputElement;

	constructor(app: App, plugin: TagPagesPlugin, tag: string) {
		super(app);
		this.plugin = plugin;
		this.tag = tag;
	}

	onOpen(): void {
		this.contentEl.empty();
		this.contentEl.addClass("myobs-tag-modal");
		this.contentEl.createEl("h2", { text: `设置 #${this.tag} 的颜色` });
		const current = this.plugin.settings.tagColors[tagKey(this.tag)] ?? "#4f7cff";
		this.colorInput = this.contentEl.createEl("input", { type: "color", cls: "myobs-tag-color-input" });
		this.colorInput.value = current;
		const preview = this.contentEl.createSpan({ cls: "myobs-tag-color-preview", text: tagDisplay(this.tag) });
		const update = (): void => {
			preview.style.setProperty("color", this.colorInput.value, "important");
			preview.style.setProperty("background-color", hexToRgba(this.colorInput.value, 0.16), "important");
		};
		update();
		this.colorInput.addEventListener("input", update);
		const buttons = this.contentEl.createDiv({ cls: "myobs-tag-modal__buttons" });
		const ok = buttons.createEl("button", { text: "保存", cls: "mod-cta" });
		ok.type = "button";
		ok.addEventListener("click", () => {
			void this.plugin.setTagColor(this.tag, this.colorInput.value);
			this.close();
		});
		const remove = buttons.createEl("button", { text: "清除" });
		remove.type = "button";
		remove.addEventListener("click", () => {
			void this.plugin.removeTagColor(this.tag);
			this.close();
		});
		const cancel = buttons.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class QuickTagModal extends Modal {
	private readonly plugin: TagPagesPlugin;
	private inputEl!: HTMLInputElement;
	private modeEl!: HTMLSelectElement;

	constructor(app: App, plugin: TagPagesPlugin) {
		super(app);
		this.plugin = plugin;
	}

	onOpen(): void {
		this.contentEl.empty();
		this.contentEl.addClass("myobs-tag-modal");
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== "md") {
			new Notice("请先打开一篇 Markdown 笔记");
			this.close();
			return;
		}
		this.contentEl.createEl("h2", { text: `快速打标签 · ${file.basename}` });
		const current = tagList(this.app.metadataCache.getFileCache(file)?.frontmatter?.tags);
		this.contentEl.createEl("p", {
			text: current.length ? `当前属性标签：${current.map(tagDisplay).join(" ")}` : "当前笔记还没有属性标签。",
		});
		this.modeEl = this.contentEl.createEl("select", { cls: "dropdown" });
		for (const [value, label] of [
			["add", "添加"],
			["remove", "移除"],
			["replace", "替换为"],
		] as const) {
			const opt = this.modeEl.createEl("option", { text: label, value });
			if (value === "add") opt.selected = true;
		}
		this.inputEl = this.contentEl.createEl("input", {
			type: "text",
			placeholder: "多个标签用逗号或空格分隔",
			cls: "myobs-tag-modal__input",
		});
		const all = Object.keys(this.app.metadataCache.getTags() ?? {}).map(normalizeTag).filter(Boolean);
		const listId = `myobs-quick-tag-${Math.random().toString(36).slice(2)}`;
		this.inputEl.setAttribute("list", listId);
		const datalist = this.contentEl.createEl("datalist");
		datalist.id = listId;
		for (const tag of [...new Set(all)].slice(0, 2000)) {
			const opt = document.createElement("option");
			opt.value = tag;
			datalist.appendChild(opt);
		}
		const buttons = this.contentEl.createDiv({ cls: "myobs-tag-modal__buttons" });
		const ok = buttons.createEl("button", { text: "应用", cls: "mod-cta" });
		ok.type = "button";
		ok.addEventListener("click", () => void this.submit(file));
		const cancel = buttons.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
		this.inputEl.addEventListener("keydown", (evt) => {
			if (evt.key === "Enter") {
				evt.preventDefault();
				void this.submit(file);
			}
		});
		window.setTimeout(() => this.inputEl.focus(), 0);
	}

	private async submit(file: TFile): Promise<void> {
		const tags = tagList(this.inputEl.value);
		if (!tags.length) {
			new Notice("请输入至少一个标签");
			return;
		}
		const mode = this.modeEl.value as "add" | "remove" | "replace";
		await this.plugin.applyTagsToFile(file, tags, mode);
		new Notice(mode === "remove" ? `已移除 ${tags.length} 个标签` : `已更新 ${tags.length} 个标签`);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class TagPageSuggest extends EditorSuggest<TagPageCandidate> {
	private readonly plugin: TagPagesPlugin;

	constructor(app: App, plugin: TagPagesPlugin) {
		super(app);
		this.plugin = plugin;
		this.limit = 30;
	}

	override onTrigger(cursor: EditorPosition, editor: Editor, _file: TFile | null): EditorSuggestTriggerInfo | null {
		if (!this.plugin.settings.enableHashPageSuggest) return null;
		const line = editor.getLine(cursor.line).slice(0, cursor.ch);
		const match = line.match(/(?:^|\s)#([\p{L}\p{N}_\-/]*)$/u);
		if (!match) return null;
		return {
			start: { line: cursor.line, ch: cursor.ch - match[1].length - 1 },
			end: cursor,
			query: match[1],
		};
	}

	override getSuggestions(context: EditorSuggestContext): TagPageCandidate[] {
		const query = context.query.toLocaleLowerCase();
		const counts = this.app.metadataCache.getTags() ?? {};
		const seen = new Set<string>();
		const out: TagPageCandidate[] = [];
		for (const raw of Object.keys(counts)) {
			const tag = normalizeTag(raw);
			if (!tag || seen.has(tagKey(tag))) continue;
			if (query && !tag.toLocaleLowerCase().includes(query)) continue;
			seen.add(tagKey(tag));
			const file = this.plugin.resolveTagPage(tag);
			out.push({ tag, path: file?.path ?? "（未创建页面）" });
		}
		for (const [tag, file] of this.plugin.tagPageEntries()) {
			if (seen.has(tagKey(tag))) continue;
			if (query && !tag.toLocaleLowerCase().includes(query)) continue;
			seen.add(tagKey(tag));
			out.push({ tag, path: file.path });
		}
		return out.sort((a, b) => a.tag.localeCompare(b.tag, "zh-Hans-CN")).slice(0, this.limit);
	}

	override renderSuggestion(item: TagPageCandidate, el: HTMLElement): void {
		el.addClass("myobs-tag-suggest");
		el.createSpan({ cls: "myobs-tag-suggest__tag", text: tagDisplay(item.tag) });
		el.createSpan({ cls: "myobs-tag-suggest__path", text: item.path });
	}

	override selectSuggestion(item: TagPageCandidate, _evt: MouseEvent | KeyboardEvent): void {
		const context = this.context;
		if (!context) return;
		context.editor.replaceRange(`#${item.tag}`, context.start, context.end);
		this.close();
	}
}

class TagCenterView extends ItemView {
	private readonly plugin: TagPagesPlugin;
	private readonly expanded = new Set<string>();
	private query = "";
	private initialized = false;

	constructor(leaf: WorkspaceLeaf, plugin: TagPagesPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.navigation = true;
	}

	getViewType(): string {
		return VIEW_TAG_CENTER;
	}

	getDisplayText(): string {
		return "标签中心";
	}

	getIcon(): string {
		return "tags";
	}

	async onOpen(): Promise<void> {
		this.render();
	}

	refresh(): void {
		this.render();
	}

	private ensureExpanded(tree: TagTreeNode[]): void {
		if (this.initialized) return;
		this.initialized = true;
		for (const node of tree) this.expanded.add(node.tag);
	}

	private render(): void {
		if (!this.contentEl) return;
		const scrollBefore = this.contentEl.querySelector<HTMLElement>(".myobs-tag-center__scroll")?.scrollTop ?? 0;
		this.contentEl.empty();
		this.contentEl.addClass("myobs-tag-center");
		const counts = this.app.metadataCache.getTags() ?? {};
		const tree = buildTagTree(counts);
		this.ensureExpanded(tree);
		const toolbar = this.contentEl.createDiv({ cls: "myobs-tag-center__toolbar" });
		const title = toolbar.createDiv({ cls: "myobs-tag-center__title" });
		setIcon(title.createSpan({ cls: "myobs-tag-center__title-icon" }), "tags");
		title.createSpan({ text: "标签中心" });
		title.createSpan({ cls: "myobs-tag-center__count", text: `${flattenTagTree(tree).length}` });
		const actions = toolbar.createDiv({ cls: "myobs-tag-center__actions" });
		const newPage = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "新建标签页" } });
		setIcon(newPage, "file-plus");
		newPage.type = "button";
		newPage.addEventListener("click", () => {
			new TagChoiceModal(this.app, "新建标签页", "要打开/创建哪个标签的页面？", (tag) => {
				void this.plugin.openTagPage(tag, { createIfMissing: true });
			}).open();
		});
		const quick = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "快速打标签" } });
		setIcon(quick, "tag");
		quick.type = "button";
		quick.addEventListener("click", () => new QuickTagModal(this.app, this.plugin).open());
		const refresh = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "刷新" } });
		setIcon(refresh, "refresh-cw");
		refresh.type = "button";
		refresh.addEventListener("click", () => this.render());
		const search = toolbar.createEl("input", {
			type: "search",
			placeholder: "筛选标签…",
			cls: "myobs-tag-center__search",
		});
		search.value = this.query;
		search.addEventListener("input", () => {
			this.query = search.value;
			this.renderList(tree);
		});
		this.contentEl.createDiv({ cls: "myobs-tag-center__scroll" }).id = "myobs-tag-scroll";
		this.renderList(tree);
		const scroll = this.contentEl.querySelector<HTMLElement>(".myobs-tag-center__scroll");
		if (scroll) scroll.scrollTop = scrollBefore;
	}

	private renderList(tree: TagTreeNode[]): void {
		const scroll = this.contentEl.querySelector<HTMLElement>(".myobs-tag-center__scroll");
		if (!scroll) return;
		scroll.empty();
		const filtered = filterTagTree(tree, this.query);
		if (!filtered.length) {
			scroll.createDiv({ cls: "myobs-tag-center__empty", text: this.query ? "没有匹配的标签。" : "库里还没有标签。" });
			return;
		}
		const list = scroll.createDiv({ cls: "myobs-tag-center__list" });
		const renderNodes = (nodes: TagTreeNode[], host: HTMLElement, depth: number): void => {
			for (const node of nodes) {
				const row = host.createDiv({ cls: "myobs-tag-center__row" });
				row.style.setProperty("--myobs-tag-depth", String(depth));
				const caret = row.createSpan({ cls: "myobs-tag-center__caret" });
				if (node.children.length) {
					setIcon(caret, this.expanded.has(node.tag) ? "chevron-down" : "chevron-right");
					caret.addEventListener("click", (evt) => {
						evt.stopPropagation();
						if (this.expanded.has(node.tag)) this.expanded.delete(node.tag);
						else this.expanded.add(node.tag);
						this.renderList(tree);
					});
				} else {
					caret.addClass("is-empty");
				}
				const color = colorForTag(node.tag, this.plugin.settings);
				if (color) {
					row.createSpan({ cls: "myobs-tag-center__dot" }).style.setProperty("background-color", color);
				}
				const name = row.createSpan({ cls: "myobs-tag-center__name", text: node.name });
				name.title = tagDisplay(node.tag);
				name.addEventListener("click", () => void this.plugin.openTagPage(node.tag, { createIfMissing: true }));
				const page = this.plugin.resolveTagPage(node.tag);
				if (page) {
					const pageIcon = row.createSpan({ cls: "myobs-tag-center__page", attr: { "aria-label": page.path } });
					setIcon(pageIcon, "file-text");
					pageIcon.addEventListener("click", (evt) => {
						evt.stopPropagation();
						openFileInLeaf(this.app, page, evt.ctrlKey || evt.metaKey);
					});
				}
				row.createSpan({ cls: "myobs-tag-center__count", text: String(node.total) });
				const actions = row.createDiv({ cls: "myobs-tag-center__row-actions" });
				const menu = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "标签操作" } });
				setIcon(menu, "more-horizontal");
				menu.type = "button";
				menu.addEventListener("click", (evt) => {
					evt.stopPropagation();
					this.plugin.showTagMenu(node.tag, evt);
				});
				row.addEventListener("contextmenu", (evt) => {
					evt.preventDefault();
					evt.stopPropagation();
					this.plugin.showTagMenu(node.tag, evt);
				});
				if (this.expanded.has(node.tag) && node.children.length) {
					const childHost = host.createDiv({ cls: "myobs-tag-center__children" });
					renderNodes(node.children, childHost, depth + 1);
				}
			}
		};
		renderNodes(filtered, list, 0);
	}
}

class TagPagesSettingTab extends PluginSettingTab {
	private readonly owner: TagPagesPlugin;

	constructor(app: App, plugin: TagPagesPlugin) {
		super(app, plugin);
		this.owner = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("myobs-tag-settings");
		containerEl.createEl("h2", { text: "标签页面" });

		new Setting(containerEl)
			.setName("点击标签打开页面")
			.setDesc("像 Logseq 一样，点击正文里的 #标签 直接打开同名 Markdown 页面；关闭后仍可 Alt/Option 点击打开。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.openTagOnClick).onChange(async (value) => {
					this.owner.settings.openTagOnClick = value;
					await this.owner.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("页面不存在时")
			.setDesc("自动创建会生成带 aliases 与 tag-page 代码块的标签页。")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("create", "自动创建同名页面")
					.addOption("ask", "询问")
					.addOption("search", "回退到标签搜索")
					.setValue(this.owner.settings.missingPageAction)
					.onChange(async (value) => {
						this.owner.settings.missingPageAction = value as TagPageSettings["missingPageAction"];
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("标签页目录")
			.setDesc("空 = 库根；嵌套标签会按层级建子目录。默认 Tags/。")
			.addText((text) =>
				text
					.setPlaceholder("Tags")
					.setValue(this.owner.settings.tagPageFolder)
					.onChange(async (value) => {
						this.owner.settings.tagPageFolder = normalizeTag(value);
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("引用块包含子标签")
			.setDesc("打开 #project 页面时，除 #project 外也列出 #project/alpha 等子标签的笔记。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.includeNestedReferences).onChange(async (value) => {
					this.owner.settings.includeNestedReferences = value;
					await this.owner.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("每个引用块最多显示")
			.setDesc("避免一个标签有几千篇笔记时把页面渲染卡住；标签中心仍显示完整数量。")
			.addText((text) =>
				text.setValue(String(this.owner.settings.maxReferences)).onChange(async (value) => {
					const n = Number(value);
					if (Number.isFinite(n) && n > 0) {
						this.owner.settings.maxReferences = Math.min(2000, Math.round(n));
						await this.owner.saveSettings();
					}
				}),
			);

		new Setting(containerEl)
			.setName("输入 # 时补全页面")
			.setDesc("从已有标签和标签页别名里补全；默认关闭，避免覆盖 Obsidian 原生标签补全。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.enableHashPageSuggest).onChange(async (value) => {
					this.owner.settings.enableHashPageSuggest = value;
					await this.owner.saveSettings();
				}),
			);

		containerEl.createEl("h3", { text: "标签颜色与分组" });
		new Setting(containerEl)
			.setName("启用标签颜色")
			.setDesc("具体标签色优先于标签组；嵌套标签会继承父标签颜色。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.enableTagColors).onChange(async (value) => {
					this.owner.settings.enableTagColors = value;
					await this.owner.saveSettings();
					this.owner.applyColors();
				}),
			);

		const groupsHost = containerEl.createDiv({ cls: "myobs-tag-settings__groups" });
		const renderGroups = (): void => {
			groupsHost.empty();
			if (!this.owner.settings.tagGroups.length) {
				groupsHost.createDiv({ cls: "myobs-tag-settings__empty", text: "还没有标签组。组按前缀/通配/正则匹配，用来批量配色。" });
			}
			this.owner.settings.tagGroups.forEach((group, index) => {
				const row = new Setting(groupsHost)
					.setName(group.name || `标签组 ${index + 1}`)
					.setDesc(`匹配：${group.pattern || "（未填）"}`);
				row.addText((text) =>
					text
						.setPlaceholder("组名")
						.setValue(group.name)
						.onChange(async (value) => {
							group.name = value.trim();
							await this.owner.saveSettings();
						}),
				);
				row.addText((text) =>
					text
						.setPlaceholder("project, work/*, /^daily\\//")
						.setValue(group.pattern)
						.onChange(async (value) => {
							group.pattern = value.trim();
							await this.owner.saveSettings();
							this.owner.applyColors();
						}),
				);
				row.addColorPicker((picker) =>
					picker.setValue(group.color || "#4f7cff").onChange(async (value) => {
						group.color = value;
						await this.owner.saveSettings();
						this.owner.applyColors();
					}),
				);
				row.addExtraButton((button) =>
					button
						.setIcon("trash")
						.setTooltip("删除这个标签组")
						.onClick(async () => {
							this.owner.settings.tagGroups = this.owner.settings.tagGroups.filter((g) => g.id !== group.id);
							await this.owner.saveSettings();
							renderGroups();
							this.owner.applyColors();
						}),
				);
			});
		};
		renderGroups();
		new Setting(containerEl).addButton((button) =>
			button
				.setButtonText("添加标签组")
				.setCta()
				.onClick(async () => {
					const group: TagGroup = {
						id: `group-${Date.now().toString(36)}`,
						name: "新标签组",
						pattern: "project",
						color: "#4f7cff",
					};
					this.owner.settings.tagGroups.push(group);
					await this.owner.saveSettings();
					renderGroups();
				}),
		);

		const colorsHost = containerEl.createDiv({ cls: "myobs-tag-settings__colors" });
		const renderColors = (): void => {
			colorsHost.empty();
			const entries = Object.entries(this.owner.settings.tagColors);
			if (!entries.length) {
				colorsHost.createDiv({ cls: "myobs-tag-settings__empty", text: "还没有单独配色的标签。右键标签或在标签中心里设置。" });
				return;
			}
			for (const [tag, color] of entries.slice(0, 200)) {
				const row = new Setting(colorsHost).setName(tagDisplay(tag));
				row.addColorPicker((picker) =>
					picker.setValue(color).onChange(async (value) => {
						this.owner.settings.tagColors[tag] = value;
						await this.owner.saveSettings();
						this.owner.applyColors();
					}),
				);
				row.addExtraButton((button) =>
					button
						.setIcon("trash")
						.setTooltip("清除这个标签的颜色")
						.onClick(async () => {
							delete this.owner.settings.tagColors[tag];
							await this.owner.saveSettings();
							renderColors();
							this.owner.applyColors();
						}),
				);
			}
		};
		renderColors();
	}
}

export default class TagPagesPlugin extends Plugin {
	settings: TagPageSettings = { ...DEFAULT_TAG_PAGE_SETTINGS };
	private aliasIndex = new Map<string, TFile>();
	private aliasDirty = true;
	private colorTimer: number | null = null;
	private refreshTimer: number | null = null;
	private colorObserver: MutationObserver | null = null;

	async onload(): Promise<void> {
		this.settings = sanitizeTagPageSettings((await this.loadData()) as Partial<TagPageSettings> | null);
		this.addSettingTab(new TagPagesSettingTab(this.app, this));

		this.registerView(VIEW_TAG_CENTER, (leaf) => new TagCenterView(leaf, this));
		this.addRibbonIcon("tags", "标签中心", () => void this.openCenter());

		this.addCommand({
			id: "tag-pages-open-center",
			name: "打开标签中心",
			callback: () => void this.openCenter(),
		});
		this.addCommand({
			id: "tag-pages-open-page",
			name: "打开标签页…",
			callback: () =>
				new TagChoiceModal(this.app, "打开标签页", "要打开哪个标签的页面？", (tag) => {
					void this.openTagPage(tag, { createIfMissing: true });
				}).open(),
		});
		this.addCommand({
			id: "tag-pages-rename",
			name: "重命名或合并标签…",
			callback: () =>
				new TagChoiceModal(this.app, "重命名或合并标签", "要改哪个标签？", (tag) => {
					new RenameTagModal(this.app, this, tag, () => this.refreshTagViews()).open();
				}).open(),
		});
		this.addCommand({
			id: "tag-pages-quick-tag",
			name: "快速给当前笔记打标签",
			callback: () => new QuickTagModal(this.app, this).open(),
		});
		this.addCommand({
			id: "tag-pages-create-page",
			name: "为标签新建页面…",
			callback: () =>
				new TagChoiceModal(this.app, "新建标签页", "要创建哪个标签的页面？", (tag) => {
					void this.createTagPage(tag).then((file) => {
						if (file) openFileInLeaf(this.app, file, false);
					});
				}).open(),
		});

		this.registerEditorSuggest(new TagPageSuggest(this.app, this));
		this.registerMarkdownCodeBlockProcessor("tag-page", (source, el, ctx) => {
			const tag = parseTagPageBlock(source);
			if (!tag) {
				el.createDiv({ cls: "myobs-tag-page-block__empty", text: "tag-page 代码块缺少 tag: 标签名" });
				return;
			}
			void this.renderTagPageBlock(tag, el, ctx.sourcePath);
		});

		document.addEventListener("click", this.handleDocumentClick, true);
		document.addEventListener("contextmenu", this.handleDocumentContextMenu, true);
		this.register(() => document.removeEventListener("click", this.handleDocumentClick, true));
		this.register(() => document.removeEventListener("contextmenu", this.handleDocumentContextMenu, true));

		this.registerEvent(
			this.app.metadataCache.on("changed", () => {
				this.aliasDirty = true;
				this.scheduleApplyColors();
				this.scheduleRefresh();
			}),
		);
		this.registerEvent(this.app.vault.on("rename", () => this.invalidateAliasIndex()));
		this.registerEvent(this.app.vault.on("delete", () => this.invalidateAliasIndex()));
		this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleApplyColors()));

		this.app.workspace.onLayoutReady(() => {
			this.startColorObserver();
			this.scheduleApplyColors();
		});
	}

	onunload(): void {
		this.app.workspace.detachLeavesOfType(VIEW_TAG_CENTER);
		if (this.colorTimer !== null) window.clearTimeout(this.colorTimer);
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.colorObserver?.disconnect();
		this.colorObserver = null;
		document.removeEventListener("click", this.handleDocumentClick, true);
		document.removeEventListener("contextmenu", this.handleDocumentContextMenu, true);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.startColorObserver();
		this.applyColors();
		this.refreshTagViews();
	}

	async openCenter(): Promise<void> {
		const leaf = this.app.workspace.getLeavesOfType(VIEW_TAG_CENTER)[0] ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TAG_CENTER, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	tagCounts(): Record<string, number> {
		return this.app.metadataCache.getTags() ?? {};
	}

	tagPageEntries(): Array<[string, TFile]> {
		this.ensureAliasIndex();
		return [...this.aliasIndex.entries()].map(([key, file]) => [key, file]);
	}

	hasTagPage(tag: string): boolean {
		return !!this.resolveTagPage(tag);
	}

	resolveTagPage(tag: string): TFile | null {
		const normalized = normalizeTag(tag);
		if (!normalized) return null;
		this.ensureAliasIndex();
		const byAlias = this.aliasIndex.get(tagKey(normalized));
		if (byAlias) return byAlias;
		const direct = this.app.metadataCache.getFirstLinkpathDest(normalized, "");
		if (direct) return direct;
		const expected = normalizePath(tagPageFilePath(normalized, this.settings.tagPageFolder));
		const byPath = this.app.vault.getAbstractFileByPath(expected);
		if (byPath instanceof TFile) return byPath;
		return null;
	}

	private invalidateAliasIndex(): void {
		this.aliasDirty = true;
		this.scheduleRefresh();
	}

	private ensureAliasIndex(): void {
		if (!this.aliasDirty) return;
		this.aliasDirty = false;
		const next = new Map<string, TFile>();
		for (const file of this.app.vault.getMarkdownFiles()) {
			const cache = this.app.metadataCache.getFileCache(file);
			const aliases = tagAliasesFromFrontmatter(cache?.frontmatter);
			const pageTag = normalizeTag(cache?.frontmatter?.["tag-page-tag"] ?? "");
			if (pageTag) aliases.push(pageTag);
			for (const alias of aliases) {
				const key = tagKey(alias);
				if (key && !next.has(key)) next.set(key, file);
			}
			const base = tagKey(file.basename);
			if (base && !next.has(base)) next.set(base, file);
		}
		this.aliasIndex = next;
	}

	tagFileCount(tag: string): number {
		return this.filesWithTag(tag, false).length;
	}

	filesWithTag(tag: string, includeSubtags = false): TFile[] {
		const out: TFile[] = [];
		const target = normalizeTag(tag);
		for (const file of this.app.vault.getMarkdownFiles()) {
			const cache = this.app.metadataCache.getFileCache(file);
			const tags = tagsFromCache(cache);
			if (tags.some((t) => isSameOrSubTag(t, target, includeSubtags))) out.push(file);
			else {
				const aliases = tagAliasesFromFrontmatter(cache?.frontmatter);
				if (aliases.some((a) => isSameOrSubTag(a, target, includeSubtags))) out.push(file);
			}
		}
		return out.sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0));
	}

	async openTagPage(tag: string, options: OpenTagOptions = {}): Promise<void> {
		const normalized = normalizeTag(tag);
		if (!normalized) {
			new Notice("标签名为空");
			return;
		}
		let file = this.resolveTagPage(normalized);
		if (!file) {
			const action = options.createIfMissing ? "create" : this.settings.missingPageAction;
			if (action === "search") {
				await this.openTagSearch(normalized);
				return;
			}
			if (action === "ask") {
				new MissingTagPageModal(this.app, this, normalized, !!options.newPane).open();
				return;
			}
			file = await this.createTagPage(normalized);
		}
		if (file) openFileInLeaf(this.app, file, !!options.newPane);
	}

	async createTagPage(tag: string): Promise<TFile | null> {
		const normalized = normalizeTag(tag);
		if (!normalized) return null;
		const existing = this.resolveTagPage(normalized);
		if (existing) return existing;
		const path = normalizePath(tagPageFilePath(normalized, this.settings.tagPageFolder));
		const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (folder) await this.ensureFolder(folder);
		const found = this.app.vault.getAbstractFileByPath(path);
		if (found instanceof TFile) {
			await this.addTagAliasToFile(found, normalized);
			this.invalidateAliasIndex();
			return found;
		}
		try {
			const file = await this.app.vault.create(path, buildTagPageContent(normalized));
			this.aliasDirty = true;
			this.refreshTagViews();
			new Notice(`已创建标签页 #${normalized}`);
			return file;
		} catch (e) {
			new Notice(`创建标签页失败：${(e as Error).message}`);
			return null;
		}
	}

	private async addTagAliasToFile(file: TFile, tag: string): Promise<void> {
		try {
			await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
				const aliases = tagListFromValue(fm.aliases ?? fm.alias);
				if (!aliases.some((a) => tagKey(a) === tagKey(tag))) aliases.push(tag);
				fm.aliases = aliases;
				fm["tag-page"] = true;
				fm["tag-page-tag"] = tag;
			});
		} catch (e) {
			console.warn("[tag-pages] 写入标签页别名失败", file.path, e);
		}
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
					// 并发创建或已存在：下一轮 getAbstractFileByPath 会确认。
				}
			}
		}
	}

	async openTagSearch(tag: string): Promise<void> {
		try {
			const leaf = this.app.workspace.getLeaf("tab");
			await leaf.setViewState({
				type: "search",
				active: true,
				state: { query: `tag:#${tag}` },
			});
		} catch (e) {
			new Notice(`无法打开搜索：${(e as Error).message}`);
		}
	}

	private handleDocumentClick = (evt: MouseEvent): void => {
		if (evt.button !== 0) return;
		const target = evt.target as HTMLElement | null;
		const el = target?.closest?.(".tag, .cm-hashtag, a.tag") as HTMLElement | null;
		if (!el || el.closest(".myobs-tag-center, .myobs-tag-modal, .suggestion-container")) return;
		const tag = tagFromElement(el);
		if (!tag) return;
		if (!this.settings.openTagOnClick && !evt.altKey) return;
		evt.preventDefault();
		evt.stopPropagation();
		void this.openTagPage(tag, { newPane: evt.ctrlKey || evt.metaKey });
	};

	private handleDocumentContextMenu = (evt: MouseEvent): void => {
		const target = evt.target as HTMLElement | null;
		const el = target?.closest?.(".tag, .cm-hashtag, a.tag") as HTMLElement | null;
		if (!el || el.closest(".myobs-tag-center, .myobs-tag-modal")) return;
		const tag = tagFromElement(el);
		if (!tag) return;
		evt.preventDefault();
		evt.stopPropagation();
		this.showTagMenu(tag, evt);
	};

	showTagMenu(tag: string, evt: MouseEvent): void {
		const normalized = normalizeTag(tag);
		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setTitle("打开标签页")
				.setIcon("file-text")
				.onClick(() => void this.openTagPage(normalized, { createIfMissing: true })),
		);
		menu.addItem((item) =>
			item
				.setTitle(this.resolveTagPage(normalized) ? "在新标签页打开" : "创建标签页")
				.setIcon("file-plus")
				.onClick(() => {
					if (this.resolveTagPage(normalized)) void this.openTagPage(normalized, { newPane: true });
					else void this.createTagPage(normalized).then((file) => file && openFileInLeaf(this.app, file, false));
				}),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle("重命名或合并标签…")
				.setIcon("pencil")
				.onClick(() => new RenameTagModal(this.app, this, normalized, () => this.refreshTagViews()).open()),
		);
		menu.addItem((item) =>
			item
				.setTitle("设置标签颜色…")
				.setIcon("palette")
				.onClick(() => new TagColorModal(this.app, this, normalized).open()),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle("搜索此标签")
				.setIcon("search")
				.onClick(() => void this.openTagSearch(normalized)),
		);
		menu.addItem((item) =>
			item
				.setTitle("复制标签")
				.setIcon("copy")
				.onClick(async () => {
					await navigator.clipboard.writeText(tagDisplay(normalized));
					new Notice("已复制标签");
				}),
		);
		menu.showAtMouseEvent(evt);
	}

	private async renderTagPageBlock(tag: string, el: HTMLElement, sourcePath: string): Promise<void> {
		const normalized = normalizeTag(tag);
		el.empty();
		el.addClass("myobs-tag-page-block");
		const files = this.filesWithTag(normalized, this.settings.includeNestedReferences).filter(
			(file) => file.path !== sourcePath,
		);
		const header = el.createDiv({ cls: "myobs-tag-page-block__header" });
		const title = header.createDiv({ cls: "myobs-tag-page-block__title" });
		setIcon(title.createSpan({ cls: "myobs-tag-page-block__icon" }), "links-coming-in");
		title.createSpan({ text: `引用 #${normalized}` });
		title.createSpan({ cls: "myobs-tag-page-block__count", text: String(files.length) });
		const actions = header.createDiv({ cls: "myobs-tag-page-block__actions" });
		const add = actions.createEl("button", { text: "新建带此标签的笔记", cls: "mod-cta" });
		add.type = "button";
		add.addEventListener("click", () => void this.createNoteWithTag(normalized));
		const center = actions.createEl("button", { text: "标签中心" });
		center.type = "button";
		center.addEventListener("click", () => void this.openCenter());

		const counts = this.tagCounts();
		const childTags = Object.keys(counts)
			.map(normalizeTag)
			.filter((t) => t && t !== normalized && isSameOrSubTag(t, normalized, true))
			.sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
		if (childTags.length) {
			const children = el.createDiv({ cls: "myobs-tag-page-block__children" });
			for (const child of childTags.slice(0, 30)) {
				const chip = children.createSpan({ cls: "myobs-tag-page-block__chip", text: tagDisplay(child) });
				chip.addEventListener("click", () => void this.openTagPage(child, { createIfMissing: true }));
			}
		}
		if (!files.length) {
			el.createDiv({ cls: "myobs-tag-page-block__empty", text: "还没有笔记使用这个标签。" });
			return;
		}
		const list = el.createDiv({ cls: "myobs-tag-page-block__list" });
		for (const file of files.slice(0, this.settings.maxReferences)) {
			const row = list.createDiv({ cls: "myobs-tag-page-block__row" });
			const link = row.createEl("a", { cls: "myobs-tag-page-block__link", text: file.basename });
			link.addEventListener("click", (evt) => {
				evt.preventDefault();
				openFileInLeaf(this.app, file, evt.ctrlKey || evt.metaKey);
			});
			row.createSpan({ cls: "myobs-tag-page-block__path", text: file.parent?.path ?? "" });
			const when = file.stat?.mtime ? new Date(file.stat.mtime).toLocaleDateString() : "";
			if (when) row.createSpan({ cls: "myobs-tag-page-block__date", text: when });
		}
		if (files.length > this.settings.maxReferences) {
			el.createDiv({
				cls: "myobs-tag-page-block__more",
				text: `只显示前 ${this.settings.maxReferences} 条，共 ${files.length} 条。可在设置里调大上限。`,
			});
		}
	}

	private async createNoteWithTag(tag: string): Promise<void> {
		const folder = this.settings.tagPageFolder;
		if (folder) await this.ensureFolder(folder);
		let index = 1;
		let path = normalizePath(`${folder ? `${folder}/` : ""}未命名.md`);
		while (this.app.vault.getAbstractFileByPath(path)) {
			index++;
			path = normalizePath(`${folder ? `${folder}/` : ""}未命名 ${index}.md`);
		}
		const content = ["---", "tags:", `  - ${yamlString(tag)}`, "---", "", `# ${tag}`, ""].join("\n");
		try {
			const file = await this.app.vault.create(path, content);
			openFileInLeaf(this.app, file, false);
			new Notice(`已新建并打上 #${tag}`);
		} catch (e) {
			new Notice(`新建笔记失败：${(e as Error).message}`);
		}
	}

	async applyTagsToFile(file: TFile, tags: string[], mode: "add" | "remove" | "replace"): Promise<void> {
		await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
			const current = tagList(fm.tags ?? fm.tag);
			let next: string[];
			if (mode === "add") next = [...new Set([...current, ...tags])];
			else if (mode === "remove") next = current.filter((t) => !tags.some((tag) => tagKey(tag) === tagKey(t)));
			else next = [...tags];
			if (next.length) fm.tags = next;
			else delete fm.tags;
			if ("tag" in fm) delete fm.tag;
		});
		this.scheduleApplyColors();
	}

	async renameTag(oldTag: string, newTag: string, renameSubtags: boolean): Promise<void> {
		const oldNorm = normalizeTag(oldTag);
		const newNorm = normalizeTag(newTag);
		if (!oldNorm || !newNorm) return;
		const files = this.filesWithTag(oldNorm, renameSubtags);
		if (!files.length) {
			new Notice(`没有找到使用 #${oldNorm} 的笔记`);
			return;
		}
		let changed = 0;
		for (const file of files) {
			try {
				const result = await this.app.vault.process(file, (data) =>
					renameTagsInMarkdown(data, oldNorm, newNorm, {
						...DEFAULT_RENAME_OPTIONS,
						renameSubtags,
					}).content,
				);
				if (result !== undefined) changed++;
			} catch (e) {
				console.warn("[tag-pages] 重命名标签失败", file.path, e);
			}
		}
		for (const [key, color] of Object.entries(this.settings.tagColors)) {
			if (isSameOrSubTag(key, oldNorm, renameSubtags)) {
				const next = key === tagKey(oldNorm) ? tagKey(newNorm) : `${tagKey(newNorm)}/${key.slice(tagKey(oldNorm).length + 1)}`;
				delete this.settings.tagColors[key];
				this.settings.tagColors[next] = color;
			}
		}
		await this.saveSettings();
		this.invalidateAliasIndex();
		this.refreshTagViews();
		new Notice(`已把 #${oldNorm} 改为 #${newNorm}（处理 ${changed} 篇）`);
	}

	async setTagColor(tag: string, color: string): Promise<void> {
		if (!/^#[0-9a-f]{3,8}$/i.test(color)) {
			new Notice("颜色格式无效");
			return;
		}
		this.settings.tagColors[tagKey(tag)] = color;
		await this.saveSettings();
		this.applyColors();
	}

	async removeTagColor(tag: string): Promise<void> {
		delete this.settings.tagColors[tagKey(tag)];
		await this.saveSettings();
		this.applyColors();
	}

	private scheduleRefresh(): void {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = null;
			this.refreshTagViews();
		}, 900);
	}

	refreshTagViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TAG_CENTER)) {
			const view = leaf.view;
			if (view instanceof TagCenterView) view.refresh();
		}
	}

	private startColorObserver(): void {
		if (!this.settings.enableTagColors || this.colorObserver) return;
		this.colorObserver = new MutationObserver(() => this.scheduleApplyColors());
		this.colorObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
	}

	private scheduleApplyColors(): void {
		if (!this.settings.enableTagColors) return;
		if (this.colorTimer !== null) window.clearTimeout(this.colorTimer);
		this.colorTimer = window.setTimeout(() => {
			this.colorTimer = null;
			this.applyColors();
		}, 80);
	}

	applyColors(): void {
		const nodes = document.querySelectorAll<HTMLElement>(".tag, .cm-hashtag");
		for (const el of Array.from(nodes)) {
			if (!this.settings.enableTagColors) {
				this.clearTagColor(el);
				continue;
			}
			const tag = tagFromElement(el);
			if (!tag) continue;
			const color = colorForTag(tag, this.settings);
			if (!color) {
				this.clearTagColor(el);
				continue;
			}
			el.dataset.myobsTagColor = "1";
			el.style.setProperty("color", color, "important");
			if (el.classList.contains("tag")) {
				el.style.setProperty("background-color", hexToRgba(color, 0.14), "important");
				el.style.setProperty("border-color", hexToRgba(color, 0.32), "important");
			}
		}
	}

	private clearTagColor(el: HTMLElement): void {
		if (el.dataset.myobsTagColor !== "1") return;
		delete el.dataset.myobsTagColor;
		el.style.removeProperty("color");
		el.style.removeProperty("background-color");
		el.style.removeProperty("border-color");
	}
}

