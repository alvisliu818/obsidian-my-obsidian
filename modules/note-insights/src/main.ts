/**
 * 笔记速览侧栏（2026-12-13 自建）。
 *
 * 参考 Sidebar Highlights and Tasks / HiNote / Highlight-Extractor / Block View
 * 的使用方式，但把「高亮、加粗、代码块、引述块、带标签的行」收进同一个
 * 可切换分类的侧栏：当前笔记、当前文件夹、全库三种范围；每条都能回跳到
 * 原文行。解析器在 insights.ts，纯函数、可单测。
 */
import {
	ItemView,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	WorkspaceLeaf,
	setIcon,
	type App,
	type TAbstractFile,
} from "obsidian";
import {
	INSIGHT_ICONS,
	INSIGHT_KINDS,
	INSIGHT_LABELS,
	filterInsights,
	groupInsights,
	parseInsights,
	previewCode,
	stripInlineMarkdown,
	type InsightItem,
	type InsightKind,
} from "./insights";

export const VIEW_NOTE_INSIGHTS = "myobs-note-insights";

type InsightScope = "current" | "folder" | "vault";
type InsightTab = InsightKind | "all";

interface NoteInsightsSettings {
	defaultScope: InsightScope;
	defaultKind: InsightTab;
	autoFollow: boolean;
	includeFrontmatterTags: boolean;
	folderRecursive: boolean;
	tagLineText: boolean;
	codePreviewLines: number;
	maxVaultFiles: number;
	maxItemsPerKind: number;
}

const DEFAULT_SETTINGS: NoteInsightsSettings = {
	defaultScope: "current",
	defaultKind: "all",
	autoFollow: true,
	includeFrontmatterTags: true,
	folderRecursive: false,
	tagLineText: true,
	codePreviewLines: 12,
	maxVaultFiles: 300,
	maxItemsPerKind: 400,
};

function sanitizeSettings(raw: Partial<NoteInsightsSettings> | null): NoteInsightsSettings {
	const scope: InsightScope =
		raw?.defaultScope === "folder" || raw?.defaultScope === "vault" ? raw.defaultScope : "current";
	const kind: InsightTab =
		raw?.defaultKind && (raw.defaultKind === "all" || INSIGHT_KINDS.includes(raw.defaultKind))
			? raw.defaultKind
			: "all";
	const int = (value: unknown, fallback: number, min: number, max: number): number => {
		const n = typeof value === "number" ? value : Number(value);
		if (!Number.isFinite(n)) return fallback;
		return Math.min(max, Math.max(min, Math.round(n)));
	};
	return {
		defaultScope: scope,
		defaultKind: kind,
		autoFollow: raw?.autoFollow !== false,
		includeFrontmatterTags: raw?.includeFrontmatterTags !== false,
		folderRecursive: raw?.folderRecursive === true,
		tagLineText: raw?.tagLineText !== false,
		codePreviewLines: int(raw?.codePreviewLines, DEFAULT_SETTINGS.codePreviewLines, 3, 80),
		maxVaultFiles: int(raw?.maxVaultFiles, DEFAULT_SETTINGS.maxVaultFiles, 20, 5000),
		maxItemsPerKind: int(raw?.maxItemsPerKind, DEFAULT_SETTINGS.maxItemsPerKind, 20, 5000),
	};
}

function activeMarkdownFile(app: App): TFile | null {
	const file = app.workspace.getActiveFile();
	return file instanceof TFile && file.extension === "md" ? file : null;
}

function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(Math.max(1, limit), Math.max(1, items.length)) }, async () => {
		while (true) {
			const index = next++;
			if (index >= items.length) return;
			results[index] = await fn(items[index] as T);
		}
	});
	return Promise.all(workers).then(() => results);
}

interface InsightRow extends InsightItem {
	path: string;
	basename: string;
}

function renderInline(parent: HTMLElement, source: string): void {
	const text = source.replace(/\r/g, "");
	const re = /(\*\*[^*\n]+\*\*|__[^_\n]+__|==[^=\n]+==|`[^`\n]+`)/g;
	let last = 0;
	let match: RegExpExecArray | null;
	while ((match = re.exec(text))) {
		if (match.index > last) parent.appendText(text.slice(last, match.index));
		const token = match[0];
		if (token.startsWith("**") || token.startsWith("__")) {
			parent.createEl("strong", { text: stripInlineMarkdown(token.slice(2, -2)) });
		} else if (token.startsWith("==")) {
			parent.createEl("mark", { text: stripInlineMarkdown(token.slice(2, -2)) });
		} else {
			parent.createEl("code", { text: token.slice(1, -1) });
		}
		last = match.index + token.length;
	}
	if (last < text.length) parent.appendText(text.slice(last));
}

class NoteInsightsView extends ItemView {
	private insightScope: InsightScope;
	private kind: InsightTab;
	private query = "";
	private follow: boolean;
	private pinnedFile: TFile | null = null;
	private rows: InsightRow[] = [];
	private counts: Record<InsightKind, number> = {
		highlight: 0,
		bold: 0,
		code: 0,
		quote: 0,
		tag: 0,
	};
	private frontmatterTags: string[] = [];
	private scannedFiles = 0;
	private loading = false;
	private error = "";
	private refreshTimer = 0;
	private scanToken = 0;
	private expanded = new Set<string>();

	constructor(leaf: WorkspaceLeaf, private readonly owner: NoteInsightsPlugin) {
		super(leaf);
		this.insightScope = owner.settings.defaultScope;
		this.kind = owner.settings.defaultKind;
		this.follow = owner.settings.autoFollow;
		this.pinnedFile = activeMarkdownFile(this.app);
	}

	getViewType(): string {
		return VIEW_NOTE_INSIGHTS;
	}

	getDisplayText(): string {
		return "笔记速览";
	}

	getIcon(): string {
		return "scan-eye";
	}

	async onOpen(): Promise<void> {
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				if (!this.follow) return;
				this.pinnedFile = activeMarkdownFile(this.app);
				this.scheduleRefresh(80);
			}),
		);
		this.registerEvent(
			this.app.workspace.on("editor-change", () => {
				if (this.insightScope === "current") this.scheduleRefresh(500);
			}),
		);
		this.registerEvent(
			this.app.vault.on("modify", (file: TAbstractFile) => {
				if (this.isPathInScope(file.path)) this.scheduleRefresh(600);
			}),
		);
		this.registerEvent(
			this.app.metadataCache.on("changed", (file: TFile) => {
				if (this.isPathInScope(file.path)) this.scheduleRefresh(600);
			}),
		);
		this.render();
		await this.refresh();
	}

	async onClose(): Promise<void> {
		if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
	}

	private scheduleRefresh(delay = 400): void {
		if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = 0;
			void this.refresh();
		}, delay);
	}

	refreshNow(): void {
		void this.refresh();
	}

	setScope(scope: InsightScope): void {
		this.insightScope = scope;
		void this.refresh();
	}

	private currentFile(): TFile | null {
		if (this.follow) {
			const active = activeMarkdownFile(this.app);
			if (active) this.pinnedFile = active;
			return active;
		}
		return this.pinnedFile;
	}

	private filesInScope(): TFile[] {
		const current = this.currentFile();
		if (this.insightScope === "current") return current ? [current] : [];
		if (this.insightScope === "folder") {
			if (!current?.parent) return [];
			const prefix = current.parent.path;
			const files = this.app.vault
				.getMarkdownFiles()
				.filter((file) => {
					if (file.path === current.path) return true;
					return this.owner.settings.folderRecursive
						? prefix === "/" || file.path.startsWith(`${prefix}/`)
						: file.parent?.path === prefix;
				});
			return files.sort((a, b) => b.stat.mtime - a.stat.mtime);
		}
		const files = this.app.vault.getMarkdownFiles().sort((a, b) => b.stat.mtime - a.stat.mtime);
		return files.slice(0, this.owner.settings.maxVaultFiles);
	}

	private isPathInScope(path: string): boolean {
		const current = this.currentFile();
		if (!current) return false;
		if (this.insightScope === "vault") return true;
		if (this.insightScope === "current") return current.path === path;
		const prefix = current.parent?.path ?? "";
		if (prefix === "/") return true;
		return this.owner.settings.folderRecursive
			? path.startsWith(`${prefix}/`)
			: path.startsWith(`${prefix}/`) && !path.slice(prefix.length + 1).includes("/");
	}

	async refresh(): Promise<void> {
		const token = ++this.scanToken;
		const files = this.filesInScope();
		this.loading = true;
		this.error = "";
		this.render();

		if (!files.length) {
			this.rows = [];
			this.counts = { highlight: 0, bold: 0, code: 0, quote: 0, tag: 0 };
			this.frontmatterTags = [];
			this.scannedFiles = 0;
			this.loading = false;
			this.render();
			return;
		}

		try {
			const parsed = await mapLimit(files, 6, async (file) => {
				try {
					const content = await this.app.vault.cachedRead(file);
					const result = parseInsights(content, {
						includeFrontmatterTags: this.owner.settings.includeFrontmatterTags,
						tagLineText: this.owner.settings.tagLineText,
					});
					return { file, result };
				} catch {
					return {
						file,
						result: { items: [], counts: { highlight: 0, bold: 0, code: 0, quote: 0, tag: 0 }, frontmatterTags: [] },
					};
				}
			});
			if (token !== this.scanToken) return;

			const rows: InsightRow[] = [];
			const counts: Record<InsightKind, number> = { highlight: 0, bold: 0, code: 0, quote: 0, tag: 0 };
			const frontmatterTags = new Set<string>();
			for (const { file, result } of parsed) {
				for (const item of result.items) {
					counts[item.kind] += 1;
					rows.push({ ...item, id: `${file.path}:${item.id}`, path: file.path, basename: file.basename });
				}
				for (const tag of result.frontmatterTags) frontmatterTags.add(tag);
			}

			const limited: InsightRow[] = [];
			for (const kind of INSIGHT_KINDS) {
				const ofKind = rows.filter((row) => row.kind === kind);
				limited.push(...ofKind.slice(0, this.owner.settings.maxItemsPerKind));
			}
			this.rows = limited;
			this.counts = counts;
			this.frontmatterTags = [...frontmatterTags].sort((a, b) => a.localeCompare(b));
			this.scannedFiles = files.length;
		} catch (e) {
			if (token !== this.scanToken) return;
			this.error = `读取失败：${(e as Error).message}`;
			this.rows = [];
		} finally {
			if (token === this.scanToken) {
				this.loading = false;
				this.render();
			}
		}
	}

	private render(): void {
		const oldScroll = this.contentEl.querySelector<HTMLElement>(".myobs-insights__scroll")?.scrollTop ?? 0;
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-insights");

		const top = contentEl.createDiv({ cls: "myobs-insights__top" });
		const titleRow = top.createDiv({ cls: "myobs-insights__title-row" });
		titleRow.createSpan({ cls: "myobs-insights__title", text: "笔记速览" });
		const total = this.counts.highlight + this.counts.bold + this.counts.code + this.counts.quote + this.counts.tag;
		titleRow.createSpan({ cls: "myobs-insights__total", text: String(total) });
		const actions = titleRow.createDiv({ cls: "myobs-insights__actions" });
		const iconButton = (icon: string, label: string, onClick: () => void, active = false): HTMLButtonElement => {
			const button = actions.createEl("button", {
				cls: `clickable-icon myobs-insights__icon${active ? " is-active" : ""}`,
				attr: { "aria-label": label, title: label },
			});
			setIcon(button, icon);
			button.type = "button";
			button.addEventListener("click", onClick);
			return button;
		};
		iconButton("refresh-cw", "刷新", () => this.refreshNow());
		iconButton(
			this.follow ? "pin" : "pin-off",
			this.follow ? "跟随当前笔记（点击固定）" : "已固定（点击恢复跟随）",
			() => {
				if (this.follow) {
					this.pinnedFile = this.currentFile();
					this.follow = false;
				} else {
					this.follow = true;
					this.pinnedFile = activeMarkdownFile(this.app);
				}
				this.render();
				this.scheduleRefresh(80);
			},
			this.follow,
		);

		const scopeRow = top.createDiv({ cls: "myobs-insights__scope-row" });
		const scopeSelect = scopeRow.createEl("select", { cls: "dropdown myobs-insights__scope" });
		const scopes: Array<[InsightScope, string]> = [
			["current", "当前笔记"],
			["folder", "当前文件夹"],
			["vault", "全库"],
		];
		for (const [value, label] of scopes) scopeSelect.createEl("option", { value, text: label });
		scopeSelect.value = this.insightScope;
		scopeSelect.addEventListener("change", () => {
			this.insightScope = scopeSelect.value as InsightScope;
			void this.refresh();
		});

		const search = scopeRow.createEl("input", {
			type: "search",
			cls: "myobs-insights__search",
			attr: { placeholder: "筛选内容…", "aria-label": "筛选速览内容" },
		});
		search.value = this.query;
		search.addEventListener("input", () => {
			this.query = search.value;
			this.render();
		});

		const stats = top.createDiv({ cls: "myobs-insights__stats" });
		const file = this.currentFile();
		const scopeText =
			this.insightScope === "current"
				? file?.basename ?? "未打开笔记"
				: this.insightScope === "folder"
					? `${file?.parent?.name ?? "文件夹"}${this.owner.settings.folderRecursive ? "（含子目录）" : ""}`
					: "全库";
		stats.createSpan({ text: scopeText });
		stats.createSpan({ text: `${this.scannedFiles} 篇` });
		if (this.frontmatterTags.length) {
			const tagWrap = stats.createSpan({ cls: "myobs-insights__frontmatter-tags" });
			tagWrap.createSpan({ text: "属性标签" });
			for (const tag of this.frontmatterTags.slice(0, 8)) {
				tagWrap.createSpan({ cls: "myobs-insights__tag-chip", text: `#${tag}` });
			}
			if (this.frontmatterTags.length > 8) tagWrap.createSpan({ text: `+${this.frontmatterTags.length - 8}` });
		}

		const tabs = contentEl.createDiv({ cls: "myobs-insights__tabs" });
		const tabButton = (id: InsightTab, label: string, count: number): void => {
			const button = tabs.createEl("button", {
				cls: `myobs-insights__tab${this.kind === id ? " is-active" : ""}`,
				text: label,
			});
			button.type = "button";
			button.createSpan({ cls: "myobs-insights__tab-count", text: String(count) });
			button.addEventListener("click", () => {
				this.kind = id;
				this.render();
			});
		};
		tabButton("all", "全部", total);
		for (const kind of INSIGHT_KINDS) tabButton(kind, INSIGHT_LABELS[kind], this.counts[kind]);

		const scroll = contentEl.createDiv({ cls: "myobs-insights__scroll" });
		scroll.scrollTop = oldScroll;

		if (this.error) {
			scroll.createDiv({ cls: "myobs-insights__error", text: this.error });
			return;
		}
		if (this.loading && !this.rows.length) {
			scroll.createDiv({ cls: "myobs-insights__empty", text: "正在读取…" });
			return;
		}
		if (this.insightScope === "current" && !file) {
			scroll.createDiv({ cls: "myobs-insights__empty", text: "当前没有打开 Markdown 笔记。" });
			return;
		}

		const filtered = filterInsights(this.rows, this.query).filter(
			(item) => this.kind === "all" || item.kind === this.kind,
		);
		if (!filtered.length) {
			scroll.createDiv({
				cls: "myobs-insights__empty",
				text: this.query
					? "没有匹配的内容。"
					: "这篇笔记里没有高亮、加粗、代码、引述或带标签的行。",
			});
			return;
		}

		if (this.kind === "all") {
			for (const group of groupInsights(filtered)) {
				const section = scroll.createDiv({ cls: `myobs-insights__group is-${group.kind}` });
				const head = section.createDiv({ cls: "myobs-insights__group-head" });
				head.createSpan({ cls: "myobs-insights__group-title", text: INSIGHT_LABELS[group.kind] });
				head.createSpan({ cls: "myobs-insights__group-count", text: String(group.items.length) });
				const list = section.createDiv({ cls: "myobs-insights__list" });
				for (const row of group.items) this.renderRow(list, row as InsightRow);
			}
		} else {
			const list = scroll.createDiv({ cls: `myobs-insights__list is-${this.kind}` });
			for (const row of filtered) this.renderRow(list, row as InsightRow);
		}
	}

	private renderRow(parent: HTMLElement, row: InsightRow): void {
		const card = parent.createDiv({ cls: `myobs-insights__card is-${row.kind}` });
		card.setAttribute("data-kind", row.kind);
		const head = card.createDiv({ cls: "myobs-insights__card-head" });
		const badge = head.createSpan({ cls: "myobs-insights__badge" });
		setIcon(badge.createSpan({ cls: "myobs-insights__badge-icon" }), INSIGHT_ICONS[row.kind]);
		badge.createSpan({ text: INSIGHT_LABELS[row.kind] });
		if (row.language && row.kind === "code") {
			head.createSpan({ cls: "myobs-insights__lang", text: row.language });
		}
		const loc = head.createSpan({
			cls: "myobs-insights__loc",
			text: `${row.basename}:${row.line + 1}`,
		});
		loc.title = `${row.path}:${row.line + 1}`;
		const ops = head.createDiv({ cls: "myobs-insights__card-ops" });
		const copy = ops.createEl("button", {
			cls: "clickable-icon",
			attr: { "aria-label": "复制", title: "复制" },
		});
		setIcon(copy, "copy");
		copy.type = "button";
		copy.addEventListener("click", (event) => {
			event.stopPropagation();
			void this.copy(row);
		});
		const jump = ops.createEl("button", {
			cls: "clickable-icon",
			attr: { "aria-label": "在笔记中打开", title: "在笔记中打开" },
		});
		setIcon(jump, "corner-down-right");
		jump.type = "button";
		jump.addEventListener("click", (event) => {
			event.stopPropagation();
			void this.openAt(row);
		});

		const body = card.createDiv({ cls: "myobs-insights__body" });
		if (row.kind === "code") {
			const lang = body.createDiv({ cls: "myobs-insights__code-head" });
			lang.createSpan({ text: row.language || "text" });
			lang.createSpan({ text: `${row.raw.split("\n").length} 行` });
			const preview = previewCode(row.raw, this.owner.settings.codePreviewLines);
			const expanded = this.expanded.has(row.id);
			const pre = body.createEl("pre", { cls: "myobs-insights__code" });
			pre.createEl("code", { text: expanded ? row.raw : preview.text });
			if (preview.truncated) {
				const expand = body.createEl("button", {
					cls: "myobs-insights__expand",
					text: expanded ? "收起" : `展开全部 ${preview.lines} 行`,
				});
				expand.type = "button";
				expand.addEventListener("click", (event) => {
					event.stopPropagation();
					if (expanded) this.expanded.delete(row.id);
					else this.expanded.add(row.id);
					this.render();
				});
			}
		} else if (row.kind === "quote") {
			const quote = body.createEl("blockquote", { cls: "myobs-insights__quote" });
			renderInline(quote, row.raw);
		} else if (row.kind === "highlight") {
			const mark = body.createEl("mark", { cls: "myobs-insights__highlight" });
			renderInline(mark, row.raw);
		} else if (row.kind === "bold") {
			const strong = body.createEl("strong", { cls: "myobs-insights__bold" });
			renderInline(strong, row.raw);
		} else {
			renderInline(body, row.raw);
			if (row.tags?.length) {
				const tags = body.createDiv({ cls: "myobs-insights__row-tags" });
				for (const tag of row.tags) tags.createSpan({ cls: "myobs-insights__tag-chip", text: `#${tag}` });
			}
		}

		const meta = card.createDiv({ cls: "myobs-insights__meta" });
		if (row.heading) meta.createSpan({ cls: "myobs-insights__heading", text: row.heading });
		meta.createSpan({ cls: "myobs-insights__path", text: row.path });
		card.addEventListener("click", (event) => {
			if ((event.target as HTMLElement).closest("button")) return;
			void this.openAt(row);
		});
		card.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			void this.openAt(row);
		});
	}

	private async copy(row: InsightRow): Promise<void> {
		try {
			await navigator.clipboard.writeText(row.raw);
			new Notice(`已复制${INSIGHT_LABELS[row.kind]}`);
		} catch {
			new Notice("复制失败");
		}
	}

	private async openAt(row: InsightRow): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(row.path);
		if (!(file instanceof TFile)) {
			new Notice("源文件不存在");
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.openFile(file);
		if (leaf.view instanceof MarkdownView) {
			const from = { line: row.line, ch: 0 };
			leaf.view.editor.setCursor(from);
			leaf.view.editor.scrollIntoView({ from, to: { line: row.endLine, ch: 0 } }, true);
		}
	}
}

class NoteInsightsSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly owner: NoteInsightsPlugin,
	) {
		super(app, owner);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("myobs-insights-settings");
		containerEl.createEl("h2", { text: "笔记速览" });

		new Setting(containerEl)
			.setName("默认范围")
			.setDesc("打开面板时默认看当前笔记、当前文件夹还是全库。")
			.addDropdown((dropdown) => {
				dropdown
					.addOption("current", "当前笔记")
					.addOption("folder", "当前文件夹")
					.addOption("vault", "全库")
					.setValue(this.owner.settings.defaultScope)
					.onChange(async (value) => {
						this.owner.settings.defaultScope = value as InsightScope;
						await this.owner.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName("默认分类")
			.setDesc("打开面板时默认显示全部分类还是某一类。")
			.addDropdown((dropdown) => {
				dropdown.addOption("all", "全部");
				for (const kind of INSIGHT_KINDS) dropdown.addOption(kind, INSIGHT_LABELS[kind]);
				dropdown.setValue(this.owner.settings.defaultKind).onChange(async (value) => {
					this.owner.settings.defaultKind = value as InsightTab;
					await this.owner.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("跟随当前笔记")
			.setDesc("切换标签页时自动更新面板；关闭后可用面板顶部的图钉固定一篇笔记。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.autoFollow).onChange(async (value) => {
					this.owner.settings.autoFollow = value;
					await this.owner.saveSettings();
					this.owner.refreshViews();
				}),
			);

		new Setting(containerEl)
			.setName("文件夹包含子目录")
			.setDesc("范围选“当前文件夹”时，是否递归扫描子文件夹。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.folderRecursive).onChange(async (value) => {
					this.owner.settings.folderRecursive = value;
					await this.owner.saveSettings();
					this.owner.refreshViews();
				}),
			);

		new Setting(containerEl)
			.setName("显示属性标签")
			.setDesc("把 frontmatter 里的 tags 也汇总到面板顶部。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.includeFrontmatterTags).onChange(async (value) => {
					this.owner.settings.includeFrontmatterTags = value;
					await this.owner.saveSettings();
					this.owner.refreshViews();
				}),
			);

		new Setting(containerEl)
			.setName("标签页显示整行")
			.setDesc("关闭后标签分类只显示 `#tag`，不显示它所在的整行。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.tagLineText).onChange(async (value) => {
					this.owner.settings.tagLineText = value;
					await this.owner.saveSettings();
					this.owner.refreshViews();
				}),
			);

		new Setting(containerEl)
			.setName("代码预览行数")
			.setDesc("代码块默认显示多少行，超出后可手动展开。")
			.addText((text) =>
				text
					.setValue(String(this.owner.settings.codePreviewLines))
					.setPlaceholder("12")
					.onChange(async (value) => {
						const n = Number(value);
						if (!Number.isFinite(n)) return;
						this.owner.settings.codePreviewLines = Math.min(80, Math.max(3, Math.round(n)));
						await this.owner.saveSettings();
						this.owner.refreshViews();
					}),
			);

		new Setting(containerEl)
			.setName("全库最多扫描文件数")
			.setDesc("全库范围按修改时间取最近的文件，避免大库一次读太多。")
			.addText((text) =>
				text
					.setValue(String(this.owner.settings.maxVaultFiles))
					.setPlaceholder("300")
					.onChange(async (value) => {
						const n = Number(value);
						if (!Number.isFinite(n)) return;
						this.owner.settings.maxVaultFiles = Math.min(5000, Math.max(20, Math.round(n)));
						await this.owner.saveSettings();
						this.owner.refreshViews();
					}),
			);

		new Setting(containerEl)
			.setName("每个分类最多显示")
			.setDesc("超出后只显示前 N 条；计数仍显示实际解析数量。")
			.addText((text) =>
				text
					.setValue(String(this.owner.settings.maxItemsPerKind))
					.setPlaceholder("400")
					.onChange(async (value) => {
						const n = Number(value);
						if (!Number.isFinite(n)) return;
						this.owner.settings.maxItemsPerKind = Math.min(5000, Math.max(20, Math.round(n)));
						await this.owner.saveSettings();
						this.owner.refreshViews();
					}),
			);
	}
}

export default class NoteInsightsPlugin extends Plugin {
	settings: NoteInsightsSettings = { ...DEFAULT_SETTINGS };

	async onload(): Promise<void> {
		this.settings = sanitizeSettings((await this.loadData()) as Partial<NoteInsightsSettings> | null);
		this.addSettingTab(new NoteInsightsSettingTab(this.app, this));
		this.registerView(VIEW_NOTE_INSIGHTS, (leaf) => new NoteInsightsView(leaf, this));
		this.addRibbonIcon("scan-eye", "笔记速览", () => void this.open());
		this.addCommand({
			id: "note-insights-open",
			name: "打开笔记速览",
			callback: () => void this.open(),
		});
		this.addCommand({
			id: "note-insights-open-current",
			name: "笔记速览：查看当前笔记",
			callback: () => void this.openForCurrent(),
		});
		this.addCommand({
			id: "note-insights-refresh",
			name: "笔记速览：刷新",
			callback: () => this.refreshViews(true),
		});
	}

	async onunload(): Promise<void> {
		this.app.workspace.detachLeavesOfType(VIEW_NOTE_INSIGHTS);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	async open(): Promise<void> {
		const leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_NOTE_INSIGHTS, active: true });
		this.app.workspace.revealLeaf(leaf);
		this.refreshViews();
	}

	async openForCurrent(): Promise<void> {
		await this.open();
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_NOTE_INSIGHTS)) {
			if (leaf.view instanceof NoteInsightsView) leaf.view.setScope("current");
		}
	}

	refreshViews(_force = false): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_NOTE_INSIGHTS)) {
			if (leaf.view instanceof NoteInsightsView) leaf.view.refreshNow();
		}
	}
}
