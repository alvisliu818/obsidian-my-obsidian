/**
 * PDF 标注中心侧栏（2026-12-13 自建）。
 *
 * 三种范围：全库、当前 PDF、当前笔记。分组按 PDF 聚合，条目显示页码、
 * 颜色、引文、批注评论与来源行；点击条目回到笔记行，点击 PDF 按钮回到
 * PDF 对应页。底部可以直接生成全库标注报告。
 */
import {
	ItemView,
	Notice,
	MarkdownView,
	TFile,
	setIcon,
	type App,
	type WorkspaceLeaf,
} from "obsidian";
import { collectPdfAnnotations, pdfColorLabel, type PdfAnnotationItem, type PdfStudioIndex } from "./pdfIndex";
import { activePdfFile } from "./pdfIntegration";
import type { PdfStudioSettings } from "./settings";

export const VIEW_PDF_STUDIO = "myobs-pdf-studio";

type PdfScope = "all" | "pdf" | "note";

export interface PdfStudioViewHost {
	app: App;
	settings: PdfStudioSettings;
	buildVaultReport(pdfPath?: string): Promise<void>;
}

function currentMarkdownFile(app: App): TFile | null {
	const file = app.workspace.getActiveFile();
	return file instanceof TFile && file.extension.toLowerCase() === "md" ? file : null;
}

function formatCount(value: number): string {
	return value > 9999 ? `${(value / 1000).toFixed(1)}k` : String(value);
}

export class PdfStudioView extends ItemView {
	private pdfScope: PdfScope = "all";
	private query = "";
	private index: PdfStudioIndex | null = null;
	private loading = false;
	private error = "";
	private collapsed = new Set<string>();
	private listEl: HTMLElement | null = null;
	private statsEl: HTMLElement | null = null;
	private refreshTimer = 0;
	private scanToken = 0;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly owner: PdfStudioViewHost,
	) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_PDF_STUDIO;
	}

	getDisplayText(): string {
		return "PDF 标注中心";
	}

	getIcon(): string {
		return "book-open";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("myobs-pdf-studio");
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				if (this.pdfScope !== "all") this.scheduleRefresh(120);
			}),
		);
		this.registerEvent(
			this.app.vault.on("modify", () => this.scheduleRefresh(700)),
		);
		this.registerEvent(
			this.app.metadataCache.on("changed", () => this.scheduleRefresh(700)),
		);
		this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleRefresh(180)));
		this.render();
		await this.refresh();
	}

	async onClose(): Promise<void> {
		if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
	}

	setScope(scope: PdfScope): void {
		this.pdfScope = scope;
		this.render();
		void this.refresh();
	}

	refreshNow(): void {
		void this.refresh();
	}

	private scheduleRefresh(delay: number): void {
		if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = 0;
			void this.refresh();
		}, delay);
	}

	private sourcePathForScope(): string | undefined {
		if (this.pdfScope !== "note") return undefined;
		return currentMarkdownFile(this.app)?.path;
	}

	private activePdfPath(): string | null {
		return activePdfFile(this.app)?.path ?? null;
	}

	private async refresh(): Promise<void> {
		const token = ++this.scanToken;
		this.loading = true;
		this.error = "";
		this.renderResults();
		try {
			const index = await collectPdfAnnotations(this.app, {
				maxFiles: this.owner.settings.maxFiles,
				maxAnnotations: this.owner.settings.maxAnnotations,
				includeEmbeds: this.owner.settings.includeEmbeds,
				sourcePath: this.sourcePathForScope(),
				excludedPrefixes: [
					this.owner.settings.reportFolder,
					this.owner.settings.extractFolder,
				],
			});
			if (token !== this.scanToken) return;
			this.index = index;
		} catch (error) {
			if (token !== this.scanToken) return;
			this.error = error instanceof Error ? error.message : String(error);
		} finally {
			if (token === this.scanToken) {
				this.loading = false;
				this.renderResults();
			}
		}
	}

	private render(): void {
		this.contentEl.empty();
		this.contentEl.addClass("myobs-pdf-studio");

		const header = this.contentEl.createDiv({ cls: "myobs-pdf__header" });
		const titleRow = header.createDiv({ cls: "myobs-pdf__title-row" });
		const icon = titleRow.createSpan({ cls: "myobs-pdf__title-icon" });
		setIcon(icon, "book-open");
		titleRow.createEl("h3", { text: "PDF 标注中心" });

		const actions = titleRow.createDiv({ cls: "myobs-pdf__actions" });
		const refresh = actions.createEl("button", {
			cls: "clickable-icon",
			attr: { "aria-label": "刷新", title: "刷新" },
		});
		setIcon(refresh, "refresh-cw");
		refresh.onclick = () => void this.refresh();
		const report = actions.createEl("button", {
			cls: "clickable-icon",
			attr: { "aria-label": "生成报告", title: "生成全库标注报告" },
		});
		setIcon(report, "file-text");
		report.onclick = () =>
			void this.owner.buildVaultReport(this.pdfScope === "pdf" ? this.activePdfPath() ?? undefined : undefined);

		const search = header.createEl("input", {
			cls: "myobs-pdf__search",
			attr: {
				type: "search",
				placeholder: "搜索引文、批注、PDF 或来源笔记…",
				"aria-label": "搜索 PDF 标注",
			},
		});
		search.value = this.query;
		search.oninput = () => {
			this.query = search.value.trim();
			this.renderResults();
		};

		const scopeRow = header.createDiv({ cls: "myobs-pdf__scope" });
		const scopes: Array<{ id: PdfScope; label: string; icon: string }> = [
			{ id: "all", label: "全库", icon: "library" },
			{ id: "pdf", label: "当前 PDF", icon: "file-text" },
			{ id: "note", label: "当前笔记", icon: "file-pen-line" },
		];
		for (const entry of scopes) {
			const button = scopeRow.createEl("button", {
				cls: `myobs-pdf__scope-btn ${this.pdfScope === entry.id ? "is-active" : ""}`,
			});
			const buttonIcon = button.createSpan({ cls: "myobs-pdf__scope-icon" });
			setIcon(buttonIcon, entry.icon);
			button.createSpan({ text: entry.label });
			button.onclick = () => {
				if (this.pdfScope === entry.id) return;
				this.pdfScope = entry.id;
				this.render();
				void this.refresh();
			};
		}

		this.statsEl = this.contentEl.createDiv({ cls: "myobs-pdf__stats" });
		this.listEl = this.contentEl.createDiv({ cls: "myobs-pdf__list" });
		this.renderResults();
	}

	private visibleItems(): PdfAnnotationItem[] {
		if (!this.index) return [];
		const query = this.query.toLowerCase();
		const pdfPath = this.pdfScope === "pdf" ? this.activePdfPath() : null;
		const notePath = this.pdfScope === "note" ? currentMarkdownFile(this.app)?.path : null;
		if (this.pdfScope === "pdf" && !pdfPath) return [];
		if (this.pdfScope === "note" && !notePath) return [];
		return this.index.items.filter((item) => {
			if (pdfPath && item.pdfPath !== pdfPath) return false;
			if (notePath && item.sourcePath !== notePath) return false;
			if (!query) return true;
			const haystack = `${item.quote} ${item.comment} ${item.pdfName} ${item.pdfPath} ${item.sourceName} ${item.sourcePath}`.toLowerCase();
			return haystack.includes(query);
		});
	}

	private renderResults(): void {
		if (!this.statsEl || !this.listEl) return;
		this.statsEl.empty();
		this.listEl.empty();

		if (this.loading) {
			this.statsEl.createSpan({ cls: "myobs-pdf__muted", text: "正在扫描全库 PDF 链接…" });
			this.listEl.createDiv({ cls: "myobs-pdf__empty", text: "读取 Markdown 与 PDF 索引中…" });
			return;
		}
		if (this.error) {
			this.statsEl.createSpan({ cls: "myobs-pdf__error", text: this.error });
			this.listEl.createDiv({ cls: "myobs-pdf__empty", text: "扫描失败，点右上角刷新重试。" });
			return;
		}
		if (!this.index) {
			this.listEl.createDiv({ cls: "myobs-pdf__empty", text: "还没有扫描结果。" });
			return;
		}

		const visible = this.visibleItems();
		const groupMap = new Map<string, PdfAnnotationItem[]>();
		for (const item of visible) {
			const list = groupMap.get(item.pdfPath) ?? [];
			list.push(item);
			groupMap.set(item.pdfPath, list);
		}
		const groups = this.index.groups.filter((group) => groupMap.has(group.pdfPath));
		const sources = new Set(visible.map((item) => item.sourcePath));
		this.statsEl.createSpan({
			text: `${formatCount(groups.length)} 个 PDF · ${formatCount(visible.length)} 条标注 · ${formatCount(sources.size)} 篇来源`,
		});
		if (this.index.truncated) {
			this.statsEl.createSpan({ cls: "myobs-pdf__truncated", text: "已达扫描上限" });
		}

		if (groups.length === 0) {
			const empty = this.listEl.createDiv({ cls: "myobs-pdf__empty" });
			empty.createEl("p", {
				text:
					this.pdfScope === "pdf"
						? "当前没有打开 PDF，或这个 PDF 还没有被笔记引用。"
						: this.pdfScope === "note"
							? "当前笔记里没有 PDF 链接。"
							: "还没有在笔记里找到 PDF 链接或标注。",
			});
			const hint = empty.createEl("p", {
				cls: "myobs-pdf__muted",
				text: "支持 PDF++ 的 [[paper.pdf#page=3&selection=…]]、普通 [[paper.pdf#page=3]] 和 Markdown 链接。",
			});
			hint.addClass("myobs-pdf__hint");
			const actions = empty.createDiv({ cls: "myobs-pdf__empty-actions" });
			const all = actions.createEl("button", { text: "扫描全库", cls: "mod-cta" });
			all.onclick = () => {
				this.pdfScope = "all";
				this.render();
				void this.refresh();
			};
			const report = actions.createEl("button", { text: "生成报告" });
			report.onclick = () => void this.owner.buildVaultReport();
			return;
		}

		for (const group of groups) {
			const items = groupMap.get(group.pdfPath) ?? [];
			this.renderGroup(group.pdfPath, group.pdfName, group.missing, items);
		}
	}

	private renderGroup(pdfPath: string, pdfName: string, missing: boolean, items: PdfAnnotationItem[]): void {
		if (!this.listEl) return;
		const collapsed = this.collapsed.has(pdfPath);
		const groupEl = this.listEl.createDiv({ cls: `myobs-pdf__group ${collapsed ? "is-collapsed" : ""}` });
		const header = groupEl.createEl("button", { cls: "myobs-pdf__group-header" });
		const chevron = header.createSpan({ cls: "myobs-pdf__chevron" });
		setIcon(chevron, collapsed ? "chevron-right" : "chevron-down");
		const icon = header.createSpan({ cls: "myobs-pdf__group-icon" });
		setIcon(icon, "file-text");
		header.createSpan({ cls: "myobs-pdf__group-title", text: pdfName });
		header.createSpan({ cls: "myobs-pdf__badge", text: String(items.length) });
		if (missing) header.createSpan({ cls: "myobs-pdf__missing", text: "缺失" });
		header.onclick = () => {
			if (collapsed) this.collapsed.delete(pdfPath);
			else this.collapsed.add(pdfPath);
			this.renderResults();
		};
		if (collapsed) return;

		const pages = Array.from(new Set(items.map((item) => item.page).filter((page): page is number => page !== null))).sort(
			(a, b) => a - b,
		);
		const meta = groupEl.createDiv({ cls: "myobs-pdf__group-meta" });
		meta.createSpan({ text: `${new Set(items.map((item) => item.sourcePath)).size} 篇来源` });
		if (pages.length > 0) meta.createSpan({ text: `第 ${pages.slice(0, 8).join("、")} 页` });

		const list = groupEl.createDiv({ cls: "myobs-pdf__items" });
		for (const item of items) {
			this.renderItem(list, item);
		}
	}

	private renderItem(parent: HTMLElement, item: PdfAnnotationItem): void {
		const itemEl = parent.createDiv({ cls: "myobs-pdf__item" });
		itemEl.onclick = () => void this.openSource(item);

		const top = itemEl.createDiv({ cls: "myobs-pdf__item-top" });
		const color = top.createSpan({ cls: "myobs-pdf__color" });
		if (item.color) color.style.backgroundColor = item.color;
		else color.addClass("is-reference");
		if (item.page) top.createSpan({ cls: "myobs-pdf__page", text: `第 ${item.page} 页` });
		top.createSpan({
			cls: "myobs-pdf__kind",
			text: item.color ? pdfColorLabel(item.color) : item.kind === "note" ? "批注" : "引用",
		});
		const spacer = top.createSpan({ cls: "myobs-pdf__spacer" });
		spacer.setAttr("aria-hidden", "true");
		const copy = top.createEl("button", {
			cls: "clickable-icon myobs-pdf__copy",
			attr: { "aria-label": "复制链接", title: "复制原始链接" },
		});
		setIcon(copy, "copy");
		copy.onclick = (event) => {
			event.stopPropagation();
			void this.copy(item.raw);
		};

		itemEl.createDiv({ cls: "myobs-pdf__quote", text: item.quote });
		if (item.comment) itemEl.createDiv({ cls: "myobs-pdf__comment", text: item.comment });

		const footer = itemEl.createDiv({ cls: "myobs-pdf__item-footer" });
		const source = footer.createEl("button", { cls: "myobs-pdf__source", text: `${item.sourceName} · 第 ${item.line} 行` });
		source.onclick = (event) => {
			event.stopPropagation();
			void this.openSource(item);
		};
		const open = footer.createEl("button", { cls: "myobs-pdf__open", text: "打开 PDF" });
		open.onclick = (event) => {
			event.stopPropagation();
			void this.openPdf(item);
		};
	}

	private async copy(value: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(value);
			new Notice("已复制 PDF 链接");
		} catch {
			new Notice("复制失败");
		}
	}

	private async openSource(item: PdfAnnotationItem): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(item.sourcePath);
		if (!(file instanceof TFile)) {
			new Notice("来源笔记不存在");
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.openFile(file);
		if (leaf.view instanceof MarkdownView) {
			const line = Math.max(0, item.line - 1);
			const from = { line, ch: 0 };
			leaf.view.editor.setCursor(from);
			leaf.view.editor.scrollIntoView({ from, to: from }, true);
		}
	}

	private async openPdf(item: PdfAnnotationItem): Promise<void> {
		const pdf = this.app.vault.getAbstractFileByPath(item.pdfPath);
		if (!(pdf instanceof TFile)) {
			new Notice("PDF 文件不存在或路径未解析");
			return;
		}
		const subpath = item.subpath ? `#${item.subpath}` : item.page ? `#page=${item.page}` : "";
		await this.app.workspace.openLinkText(`${item.pdfPath}${subpath}`, item.sourcePath, false);
	}
}
