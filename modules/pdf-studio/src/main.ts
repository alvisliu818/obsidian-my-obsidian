/**
 * PDF Studio（2026-12-13 自建）。
 *
 * 把此前分散在 PDF++、PDF Annotator、PDF Highlights、Extract PDF Annotations、
 * PDF++ Exporter、PDF 转 Markdown 等插件里的能力收进一个第一方模块：
 *
 * - PDF++ 风格链接解析与选区引用复制；
 * - 全库 PDF 标注中心侧栏（按 PDF 分组、搜索、跳回来源行）；
 * - 当前 PDF 原生批注导出 / 插入最近笔记；
 * - 用 Obsidian 自带 pdf.js 把 PDF 逐页转成 Markdown；
 * - 带 selection= 的深链在 PDF 页面上恢复短暂高亮；
 * - 全库 / 单 PDF 标注报告。
 *
 * PDF 的渲染、批注写回仍由 office-suite 的 pdf-editor-view 负责，本模块
 * 只做索引、桥接和转换，避免复制一套 PDF 编辑器。
 */
import {
	FuzzySuggestModal,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	WorkspaceLeaf,
	normalizePath,
	type App,
	type Menu,
	type OpenViewState,
	type TAbstractFile,
} from "obsidian";
import {
	buildPdfLink,
	cleanPdfAlias,
	parsePdfSubpath,
} from "./pdfLinks";
import {
	collectPdfAnnotations,
	type PdfStudioIndex,
} from "./pdfIndex";
import {
	activePdfEditorView,
	activePdfFile,
	asPdfEditorView,
	extractTextFromPdfView,
	flashPdfSelection,
	pageElement,
	rgbToHex,
	selectionFromView,
} from "./pdfIntegration";
import {
	buildPdfTextMarkdown,
	ensureVaultFolder,
	extractPdfTextFromFile,
	extractPdfTextWithTextExtractor,
	sanitizePdfFileName,
	type PdfTextResult,
} from "./pdfText";
import {
	renderNativeAnnotationBlock,
	renderPdfReport,
} from "./pdfReport";
import {
	DEFAULT_SETTINGS,
	sanitizeSettings,
	type PdfReferenceFormat,
	type PdfStudioSettings,
} from "./settings";
import { PdfStudioView, VIEW_PDF_STUDIO, type PdfStudioViewHost } from "./view";

type PdfScope = "all" | "pdf" | "note";

function basename(path: string): string {
	const last = path.split("/").filter(Boolean).pop() ?? path;
	return last.replace(/\.pdf$/i, "");
}

function currentMarkdownFile(app: App): TFile | null {
	const view = app.workspace.getActiveViewOfType(MarkdownView);
	if (view?.file) return view.file;
	const file = app.workspace.getActiveFile();
	return file instanceof TFile && file.extension.toLowerCase() === "md" ? file : null;
}

function yamlString(value: string): string {
	return JSON.stringify(value);
}

class PdfFileSuggestModal extends FuzzySuggestModal<TFile> {
	constructor(
		app: App,
		private readonly onChoose: (file: TFile) => void,
	) {
		super(app);
		this.setPlaceholder("选择要处理的 PDF…");
	}

	getItems(): TFile[] {
		return this.app.vault
			.getFiles()
			.filter((file) => file.extension.toLowerCase() === "pdf")
			.sort((a, b) => b.stat.mtime - a.stat.mtime);
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.onChoose(file);
	}
}

class PdfStudioSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly owner: PdfStudioPlugin,
	) {
		super(app, owner);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("myobs-pdf-settings");
		containerEl.createEl("h2", { text: "PDF Studio" });
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text: "PDF 标注中心、PDF 深链与 PDF 转 Markdown 的设置。PDF 编辑器本身在 Office Suite 模块中。",
		});

		new Setting(containerEl)
			.setName("全库最多扫描文件数")
			.setDesc("扫描 Markdown 时按修改时间取最近的文件；大库可调低。")
			.addText((text) =>
				text
					.setValue(String(this.owner.settings.maxFiles))
					.setPlaceholder("2000")
					.onChange(async (value) => {
						const number = Number(value);
						if (!Number.isFinite(number)) return;
						this.owner.settings.maxFiles = Math.min(20000, Math.max(20, Math.round(number)));
						await this.owner.saveSettings();
						this.owner.refreshViews();
					}),
			);

		new Setting(containerEl)
			.setName("最多收录标注数")
			.setDesc("超过后停止收录，避免一次渲染几万条。")
			.addText((text) =>
				text
					.setValue(String(this.owner.settings.maxAnnotations))
					.setPlaceholder("5000")
					.onChange(async (value) => {
						const number = Number(value);
						if (!Number.isFinite(number)) return;
						this.owner.settings.maxAnnotations = Math.min(
							50000,
							Math.max(100, Math.round(number)),
						);
						await this.owner.saveSettings();
						this.owner.refreshViews();
					}),
			);

		new Setting(containerEl)
			.setName("收录 PDF 嵌入")
			.setDesc("开启后，![[paper.pdf#page=3]] 这类嵌入也会作为标注条目出现。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.includeEmbeds).onChange(async (value) => {
					this.owner.settings.includeEmbeds = value;
					await this.owner.saveSettings();
					this.owner.refreshViews();
				}),
			);

		new Setting(containerEl)
			.setName("恢复选区高亮")
			.setDesc("打开带 selection= 的 PDF 链接时，在 PDF 页面上短暂高亮链接指向的选区。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.restoreSelection).onChange(async (value) => {
					this.owner.settings.restoreSelection = value;
					await this.owner.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("复制选区引用格式")
			.setDesc("在 PDF 中选中文字后执行「复制当前 PDF 选区引用」时使用的格式。")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("callout", "Callout 引文块")
					.addOption("quote", "引用 + 链接")
					.addOption("link", "仅链接")
					.setValue(this.owner.settings.selectionFormat)
					.onChange(async (value) => {
						this.owner.settings.selectionFormat = value as PdfReferenceFormat;
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("选区默认颜色")
			.setDesc("写入链接 color= 参数，支持 yellow/red/green/blue 或 #ffd400。")
			.addText((text) =>
				text
					.setValue(this.owner.settings.selectionColor)
					.setPlaceholder("yellow")
					.onChange(async (value) => {
						this.owner.settings.selectionColor = value.trim() || "yellow";
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("报告目录")
			.setDesc("全库 / 单 PDF 标注报告写入的 Vault 目录。")
			.addText((text) =>
				text
					.setValue(this.owner.settings.reportFolder)
					.setPlaceholder("PDF 报告")
					.onChange(async (value) => {
						this.owner.settings.reportFolder = value.trim() || "PDF 报告";
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("PDF 文本目录")
			.setDesc("PDF 转 Markdown 的输出目录。")
			.addText((text) =>
				text
					.setValue(this.owner.settings.extractFolder)
					.setPlaceholder("PDF 文本")
					.onChange(async (value) => {
						this.owner.settings.extractFolder = value.trim() || "PDF 文本";
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("文本按页分节")
			.setDesc("开启后用「## 第 N 页」分节；关闭则输出连续全文。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.includePageHeadings).onChange(async (value) => {
					this.owner.settings.includePageHeadings = value;
					await this.owner.saveSettings();
				}),
			);
	}
}

type PdfOpenFileHook = (
	file: TFile,
	openViewState?: OpenViewState,
) => Promise<void>;

let pdfOpenOwner: PdfStudioPlugin | null = null;
let pdfOpenHookInstalled = false;

function subpathFromOpenState(openViewState?: OpenViewState): string {
	const state = openViewState as
		| { state?: { subpath?: unknown }; eState?: { subpath?: unknown } }
		| undefined;
	const value = state?.eState?.subpath ?? state?.state?.subpath;
	return typeof value === "string" ? value : "";
}

export default class PdfStudioPlugin extends Plugin implements PdfStudioViewHost {
	settings: PdfStudioSettings = { ...DEFAULT_SETTINGS };
	lastMarkdownFile: TFile | null = null;
	private flashTimer = 0;
	private lastFlashKey = "";

	async onload(): Promise<void> {
		this.settings = sanitizeSettings((await this.loadData()) as Partial<PdfStudioSettings> | null);
		this.lastMarkdownFile = currentMarkdownFile(this.app);

		this.addSettingTab(new PdfStudioSettingTab(this.app, this));
		this.registerView(VIEW_PDF_STUDIO, (leaf) => new PdfStudioView(leaf, this));

		this.addRibbonIcon("book-open", "PDF 标注中心", () => void this.openHub());
		this.registerCommands();
		this.registerMenus();
		this.registerWorkspaceEvents();
		this.installPdfOpenHook();

		this.app.workspace.onLayoutReady(() => this.scheduleSelectionFlash());
	}

	onunload(): void {
		if (this.flashTimer) window.clearTimeout(this.flashTimer);
		if (pdfOpenOwner === this) pdfOpenOwner = null;
		this.app.workspace.detachLeavesOfType(VIEW_PDF_STUDIO);
	}

	/**
	 * Obsidian 把 `#page=2&selection=...` 放在 `openViewState.eState.subpath`，
	 * 而 office-suite 的 PDF 视图只在 `getViewState().state.subpath` 里找，
	 * 两边对不上。这里统一截一次 openFile，拿到真实 subpath 后滚动页面并
	 * 交给 PDF Studio 画选区高亮。
	 */
	private installPdfOpenHook(): void {
		pdfOpenOwner = this;
		if (pdfOpenHookInstalled) return;
		const proto = WorkspaceLeaf.prototype as unknown as { openFile: PdfOpenFileHook };
		const original = proto.openFile;
		const hook: PdfOpenFileHook = async function (
			this: WorkspaceLeaf,
			file: TFile,
			openViewState?: OpenViewState,
		): Promise<void> {
			const subpath = subpathFromOpenState(openViewState);
			await original.call(this, file, openViewState);
			const owner = pdfOpenOwner;
			if (!owner || !subpath || file.extension.toLowerCase() !== "pdf") return;
			owner.applyPdfSubpath(this, subpath);
		};
		proto.openFile = hook;
		pdfOpenHookInstalled = true;
	}

	private applyPdfSubpath(leaf: WorkspaceLeaf, subpath: string): void {
		const parsed = parsePdfSubpath(subpath);
		const pageIndex = parsed.page ? Math.max(0, parsed.page - 1) : null;
		const scroll = (): void => {
			const view = asPdfEditorView(leaf.view);
			if (!view || pageIndex === null) return;
			// PDF 编辑器的 scrollToPage 只更新 currentPage，scrollIntoView 在这个
			// flex 滚动容器里不生效；这里直接设滚动容器的 scrollTop。
			view.scrollToPage?.(pageIndex);
			const element = pageElement(view, pageIndex);
			const scroller = view.containerEl.querySelector<HTMLElement>(
				".pdf-pages-scroll-area, .pdf-pages-scroll",
			);
			if (element && scroller) scroller.scrollTop = Math.max(0, element.offsetTop - 12);
		};
		if (pageIndex !== null) {
			scroll();
			window.setTimeout(scroll, 320);
			window.setTimeout(scroll, 1200);
		}
		if (parsed.annot) {
			const pulse = (): void => {
				const view = asPdfEditorView(leaf.view) as unknown as
					| { pulseAnnotation?: (id: string) => void }
					| null;
				view?.pulseAnnotation?.(parsed.annot as string);
			};
			window.setTimeout(pulse, 420);
			window.setTimeout(pulse, 1400);
		}
		const view = asPdfEditorView(leaf.view);
		if (view && this.settings.restoreSelection && parsed.selection.length > 0) {
			void flashPdfSelection(view, subpath);
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	private registerCommands(): void {
		this.addCommand({
			id: "pdf-studio-open",
			name: "PDF Studio：打开标注中心",
			callback: () => void this.openHub(),
		});
		this.addCommand({
			id: "pdf-studio-open-current-pdf",
			name: "PDF Studio：查看当前 PDF 的标注",
			callback: () => void this.openHub("pdf"),
		});
		this.addCommand({
			id: "pdf-studio-refresh",
			name: "PDF Studio：刷新标注中心",
			callback: () => this.refreshViews(),
		});
		this.addCommand({
			id: "pdf-studio-copy-selection-reference",
			name: "PDF Studio：复制当前 PDF 选区引用",
			callback: () => void this.copySelectionReference(),
		});
		this.addCommand({
			id: "pdf-studio-copy-page-link",
			name: "PDF Studio：复制当前 PDF 页面链接",
			callback: () => void this.copyPageLink(),
		});
		this.addCommand({
			id: "pdf-studio-extract-active",
			name: "PDF Studio：提取当前 PDF 文本到 Markdown",
			callback: () => void this.extractActivePdf(),
		});
		this.addCommand({
			id: "pdf-studio-extract-pick",
			name: "PDF Studio：选择 PDF 并提取文本",
			callback: () => new PdfFileSuggestModal(this.app, (file) => void this.extractPdfFile(file)).open(),
		});
		this.addCommand({
			id: "pdf-studio-export-annotations",
			name: "PDF Studio：导出当前 PDF 原生批注",
			callback: () => void this.exportActiveAnnotations(),
		});
		this.addCommand({
			id: "pdf-studio-insert-native-annotations",
			name: "PDF Studio：把当前 PDF 原生批注插入最近笔记",
			callback: () => void this.insertNativeAnnotations(),
		});
		this.addCommand({
			id: "pdf-studio-report",
			name: "PDF Studio：生成全库 PDF 标注报告",
			callback: () => void this.buildVaultReport(),
		});
		this.addCommand({
			id: "pdf-studio-report-active",
			name: "PDF Studio：生成当前 PDF 标注报告",
			callback: () => void this.buildVaultReport(activePdfFile(this.app)?.path),
		});
	}

	private registerMenus(): void {
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
				if (!(file instanceof TFile) || file.extension.toLowerCase() !== "pdf") return;
				menu.addSeparator();
				menu.addItem((item) =>
					item
						.setTitle("PDF Studio：打开标注中心")
						.setIcon("book-open")
						.onClick(() => void this.openHub("pdf")),
				);
				menu.addItem((item) =>
					item
						.setTitle("PDF Studio：提取文本到 Markdown")
						.setIcon("file-text")
						.onClick(() => void this.extractPdfFile(file)),
				);
				menu.addItem((item) =>
					item
						.setTitle("PDF Studio：生成此 PDF 的标注报告")
						.setIcon("file-text")
						.onClick(() => void this.buildVaultReport(file.path)),
				);
				menu.addItem((item) =>
					item
						.setTitle("PDF Studio：打开并导出原生批注")
						.setIcon("download")
						.onClick(() => void this.openPdfAndExport(file)),
				);
			}),
		);
	}

	private registerWorkspaceEvents(): void {
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				const file = leaf?.view instanceof MarkdownView ? leaf.view.file : null;
				if (file) this.lastMarkdownFile = file;
				else {
					const active = currentMarkdownFile(this.app);
					if (active) this.lastMarkdownFile = active;
				}
				this.scheduleSelectionFlash();
			}),
		);
		this.registerEvent(
			this.app.workspace.on("file-open", (file) => {
				if (file && file.extension.toLowerCase() === "md") this.lastMarkdownFile = file;
				this.scheduleSelectionFlash();
			}),
		);
		this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleSelectionFlash()));
	}

	private scheduleSelectionFlash(): void {
		if (!this.settings.restoreSelection) return;
		if (!activePdfEditorView(this.app)) {
			this.lastFlashKey = "";
			return;
		}
		if (this.flashTimer) window.clearTimeout(this.flashTimer);
		this.flashTimer = window.setTimeout(() => {
			this.flashTimer = 0;
			void this.flashActiveSelection();
		}, 320);
	}

	private async flashActiveSelection(): Promise<void> {
		const view = activePdfEditorView(this.app);
		if (!view || !this.settings.restoreSelection) return;
		const leaf = this.app.workspace.activeLeaf;
		const state = leaf?.getViewState();
		const subpath = (state?.state as { subpath?: string } | undefined)?.subpath ?? "";
		const key = `${view.file?.path ?? "?"}::${subpath}`;
		if (!subpath || key === this.lastFlashKey) return;
		this.lastFlashKey = key;
		if (!subpath.includes("selection=")) return;
		await flashPdfSelection(view, subpath);
	}

	async openHub(scope?: PdfScope): Promise<void> {
		const leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_PDF_STUDIO, active: true });
		this.app.workspace.revealLeaf(leaf);
		if (scope) {
			for (const candidate of this.app.workspace.getLeavesOfType(VIEW_PDF_STUDIO)) {
				if (candidate.view instanceof PdfStudioView) candidate.view.setScope(scope);
			}
		}
	}

	refreshViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_PDF_STUDIO)) {
			if (leaf.view instanceof PdfStudioView) leaf.view.refreshNow();
		}
	}

	private formatSelectionReference(text: string, link: string, page: number): string {
		const quote = cleanPdfAlias(text, 200);
		switch (this.settings.selectionFormat) {
			case "quote":
				return `> “${quote}”\n> — ${link}`;
			case "link":
				return link;
			default:
				return `> [!quote] ${link}\n> — 第 ${page} 页`;
		}
	}

	async copySelectionReference(): Promise<void> {
		const view = activePdfEditorView(this.app);
		if (!view) {
			new Notice("请先打开 PDF（Office Suite 的 PDF 编辑器）并选中文字");
			return;
		}
		const file = view.file;
		if (!file) {
			new Notice("当前 PDF 没有文件路径");
			return;
		}
		const selected = selectionFromView(view);
		if (!selected) {
			new Notice("请先在 PDF 中选中文字");
			return;
		}
		const color = this.settings.selectionColor || rgbToHex(view.activeColor) || "yellow";
		const link = buildPdfLink({
			target: file.path,
			page: selected.page,
			selection: selected.rects,
			color,
			alias: selected.text,
			format: "wiki",
		});
		const reference = this.formatSelectionReference(selected.text, link, selected.page);
		try {
			await navigator.clipboard.writeText(reference);
			new Notice(`已复制选区引用（第 ${selected.page} 页）`);
		} catch {
			new Notice("复制失败");
		}
	}

	async copyPageLink(): Promise<void> {
		const view = activePdfEditorView(this.app);
		const file = view?.file ?? activePdfFile(this.app);
		if (!file) {
			new Notice("请先打开一个 PDF");
			return;
		}
		const page = Math.max(1, view?.currentPage ?? 1);
		const link = buildPdfLink({ target: file.path, page, format: "wiki" });
		try {
			await navigator.clipboard.writeText(link);
			new Notice(`已复制第 ${page} 页链接`);
		} catch {
			new Notice("复制失败");
		}
	}

	async extractActivePdf(): Promise<void> {
		const file = activePdfEditorView(this.app)?.file ?? activePdfFile(this.app);
		if (!file) {
			new Notice("请先打开一个 PDF");
			return;
		}
		await this.extractPdfFile(file);
	}

	async extractPdfFile(file: TFile): Promise<void> {
		if (file.extension.toLowerCase() !== "pdf") {
			new Notice("请选择 PDF 文件");
			return;
		}
		new Notice(`正在提取 ${file.basename} 的文本…`);
		let result: PdfTextResult | null = null;
		try {
			const view = activePdfEditorView(this.app);
			if (view?.file?.path === file.path) result = await extractTextFromPdfView(view);
			if (!result) result = await extractPdfTextFromFile(this.app, file);
		} catch (error) {
			console.error("[pdf-studio] pdf.js 提取失败，尝试 Text Extractor", error);
			result = await extractPdfTextWithTextExtractor(this.app, file);
		}
		if (!result) {
			new Notice("PDF 文本提取失败：文件可能加密、损坏或没有文字层");
			return;
		}
		try {
			const output = await this.writeTextNote(file, result);
			new Notice(`已生成 ${output.path}`);
		} catch (error) {
			new Notice(`写入 Markdown 失败：${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private async writeTextNote(file: TFile, result: PdfTextResult): Promise<TFile> {
		const folder = await ensureVaultFolder(this.app, this.settings.extractFolder);
		const name = `${sanitizePdfFileName(file.basename)} - 文本.md`;
		const path = normalizePath(folder ? `${folder}/${name}` : name);
		const content = buildPdfTextMarkdown({
			pdfPath: file.path,
			pdfName: file.basename,
			result,
			includePageHeadings: this.settings.includePageHeadings,
		});
		const existing = this.app.vault.getAbstractFileByPath(path);
		let output: TFile;
		if (existing instanceof TFile) {
			await this.app.vault.modify(existing, content);
			output = existing;
		} else {
			output = await this.app.vault.create(path, content);
		}
		await this.app.workspace.getLeaf("tab").openFile(output);
		return output;
	}

	async exportActiveAnnotations(): Promise<void> {
		const view = activePdfEditorView(this.app);
		if (!view?.onExportMarkdown) {
			new Notice("请先在 Office Suite 的 PDF 编辑器中打开 PDF");
			return;
		}
		await view.onExportMarkdown();
	}

	async openPdfAndExport(file: TFile): Promise<void> {
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.openFile(file);
		window.setTimeout(() => {
			void (async () => {
				for (let attempt = 0; attempt < 12; attempt += 1) {
					const view = asPdfEditorView(leaf.view);
					if (view?.pdfDoc && view.onExportMarkdown) {
						await view.onExportMarkdown();
						return;
					}
					await new Promise((resolve) => window.setTimeout(resolve, 350));
				}
				new Notice("PDF 编辑器未接管这个文件，或批注尚未加载完成");
			})();
		}, 250);
	}

	private appendToEditor(editor: MarkdownView["editor"], text: string): void {
		const lastLine = Math.max(0, editor.lineCount() - 1);
		const lastCh = editor.getLine(lastLine).length;
		editor.replaceRange(`\n\n${text}\n`, { line: lastLine, ch: lastCh });
		editor.setCursor({ line: editor.lineCount() - 1, ch: 0 });
	}

	async insertNativeAnnotations(): Promise<void> {
		const view = activePdfEditorView(this.app);
		const pdf = view?.file;
		if (!view || !pdf) {
			new Notice("请先打开 PDF");
			return;
		}
		const annotations = view.pdfDoc?.getAllAnnotations?.() ?? [];
		if (annotations.length === 0) {
			new Notice("当前 PDF 没有原生批注");
			return;
		}
		const block = renderNativeAnnotationBlock(pdf.path, pdf.basename, annotations);
		if (!block) {
			new Notice("当前 PDF 的批注没有可写入的文字内容");
			return;
		}
		const activeMarkdown = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (activeMarkdown?.file) {
			this.appendToEditor(activeMarkdown.editor, block);
			new Notice(`已插入到 ${activeMarkdown.file.basename}`);
			return;
		}
		const last = this.lastMarkdownFile;
		if (last) {
			const target = this.app.vault.getAbstractFileByPath(last.path);
			if (target instanceof TFile) {
				await this.app.vault.process(target, (content) => `${content.trimEnd()}\n\n${block}`);
				await this.app.workspace.getLeaf("tab").openFile(target);
				new Notice(`已插入到 ${target.basename}`);
				return;
			}
		}
		const folder = await ensureVaultFolder(this.app, this.settings.extractFolder);
		const path = normalizePath(
			folder
				? `${folder}/PDF 批注 - ${sanitizePdfFileName(pdf.basename)}.md`
				: `PDF 批注 - ${sanitizePdfFileName(pdf.basename)}.md`,
		);
		const header = `---\nsource: ${yamlString(`[[${pdf.path}]]`)}\ntype: pdf-annotations\n---\n\n`;
		const output = await this.app.vault.create(path, `${header}${block}`);
		await this.app.workspace.getLeaf("tab").openFile(output);
		new Notice(`已创建 ${output.path}`);
	}

	async buildVaultReport(pdfPath?: string): Promise<void> {
		const index: PdfStudioIndex = await collectPdfAnnotations(this.app, {
			maxFiles: this.settings.maxFiles,
			maxAnnotations: this.settings.maxAnnotations,
			includeEmbeds: this.settings.includeEmbeds,
			excludedPrefixes: [this.settings.reportFolder, this.settings.extractFolder],
		});
		if (pdfPath) {
			index.items = index.items.filter((item) => item.pdfPath === pdfPath);
			index.groups = index.groups.filter((group) => group.pdfPath === pdfPath);
		}
		const title = pdfPath ? `${basename(pdfPath)} · PDF 标注` : "PDF 标注总览";
		const report = renderPdfReport(index, { title });
		const folder = await ensureVaultFolder(this.app, this.settings.reportFolder);
		const name = pdfPath
			? `${sanitizePdfFileName(basename(pdfPath))} - PDF 标注.md`
			: "PDF 标注总览.md";
		const path = normalizePath(folder ? `${folder}/${name}` : name);
		const existing = this.app.vault.getAbstractFileByPath(path);
		let output: TFile;
		if (existing instanceof TFile) {
			await this.app.vault.modify(existing, report);
			output = existing;
		} else {
			output = await this.app.vault.create(path, report);
		}
		await this.app.workspace.getLeaf("tab").openFile(output);
		new Notice(
			`已生成 ${output.path}（${index.items.length} 条标注）`,
		);
	}
}
