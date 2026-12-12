/**
 * 与宿主 PDF 编辑器（office-suite 的 pdf-editor-view）的桥接层。
 *
 * PDF 编辑器是预构建产物，PDF Studio 不复制它的渲染器，只通过运行时暴露的
 * 视图对象读取选区、pdfDoc 批注和 pdfjsDoc；另外把带 `selection=` 的链接
 * 还原成页面上的短暂高亮，让 PDF++ 风格的深链真的能“跳回原选区”。
 */
import { type App, type TFile } from "obsidian";
import {
	parsePdfSubpath,
	selectionRectsFromLines,
	type PdfSelectionRect,
} from "./pdfLinks";
import { extractPdfTextFromDocument, type PdfTextResult } from "./pdfText";
import type { NativePdfAnnotationLike } from "./pdfReport";

export interface PdfSelectionLine {
	left: number;
	top: number;
	right: number;
	bottom: number;
	text?: string;
}

export interface PdfEditorViewLike {
	getViewType(): string;
	containerEl: HTMLElement;
	file?: TFile | null;
	pdfDoc?: {
		getAllAnnotations?(): NativePdfAnnotationLike[];
		getPageCount?(): number;
		getTitle?(): string;
	};
	pdfjsDoc?: unknown;
	currentPage?: number;
	selectedTextInfo?: {
		text: string;
		pageIndex: number;
		lines?: PdfSelectionLine[];
	} | null;
	pageViews?: Map<number, { element: HTMLElement }>;
	activeColor?: [number, number, number];
	onExportMarkdown?: () => Promise<void>;
	scrollToPage?(pageIndex: number): void;
}

export function asPdfEditorView(view: unknown): PdfEditorViewLike | null {
	if (!view || typeof view !== "object") return null;
	const candidate = view as { getViewType?: () => string };
	return candidate.getViewType?.() === "pdf-editor-view" ? (view as PdfEditorViewLike) : null;
}

export function activePdfEditorView(app: App): PdfEditorViewLike | null {
	return asPdfEditorView(app.workspace.activeLeaf?.view);
}

export function pdfFileForView(view: PdfEditorViewLike | null): TFile | null {
	return view?.file ?? null;
}

export function activePdfFile(app: App): TFile | null {
	const view = activePdfEditorView(app);
	if (view?.file) return view.file;
	const file = app.workspace.getActiveFile();
	return file && file.extension.toLowerCase() === "pdf" ? file : null;
}

export function rgbToHex(rgb: [number, number, number] | null | undefined): string | null {
	if (!rgb || rgb.length < 3) return null;
	const channel = (value: number): string =>
		Math.round(Math.min(1, Math.max(0, value)) * 255)
			.toString(16)
			.padStart(2, "0");
	return `#${channel(rgb[0])}${channel(rgb[1])}${channel(rgb[2])}`;
}

export function pageElement(view: PdfEditorViewLike, pageIndex: number): HTMLElement | null {
	const fromView = view.pageViews?.get(pageIndex)?.element;
	if (fromView) return fromView;
	return view.containerEl.querySelector<HTMLElement>(`.pdf-page-view[data-page-index="${pageIndex}"]`);
}

export function selectionFromView(view: PdfEditorViewLike): {
	text: string;
	page: number;
	rects: PdfSelectionRect[];
} | null {
	const info = view.selectedTextInfo;
	if (!info?.text?.trim()) return null;
	const page = info.pageIndex + 1;
	const element = pageElement(view, info.pageIndex);
	if (!element) return null;
	const pageRect = element.getBoundingClientRect();
	const rects = selectionRectsFromLines(info.lines ?? [], pageRect.width, pageRect.height);
	return { text: info.text.trim(), page, rects };
}

export async function extractTextFromPdfView(view: PdfEditorViewLike): Promise<PdfTextResult | null> {
	if (!view.pdfjsDoc) return null;
	return extractPdfTextFromDocument(view.pdfjsDoc as Parameters<typeof extractPdfTextFromDocument>[0]);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitForPageElement(
	view: PdfEditorViewLike,
	pageIndex: number,
	timeoutMs: number,
): Promise<HTMLElement | null> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const element = pageElement(view, pageIndex);
		if (element && element.querySelector("canvas")) return element;
		await sleep(180);
	}
	return pageElement(view, pageIndex);
}

/** 在 PDF 页面容器里画一层短暂选区高亮，2.4 秒后淡出。 */
export async function flashPdfSelection(
	view: PdfEditorViewLike,
	subpath: string,
	timeoutMs = 5000,
): Promise<boolean> {
	const parsed = parsePdfSubpath(subpath);
	if (parsed.selection.length === 0) return false;
	const pageIndex = Math.max(0, (parsed.page ?? 1) - 1);
	const element = await waitForPageElement(view, pageIndex, timeoutMs);
	if (!element) return false;

	element.querySelector(".myobs-pdf-selection-flash-layer")?.remove();
	const layer = element.createDiv({ cls: "myobs-pdf-selection-flash-layer" });
	for (const rect of parsed.selection.slice(0, 8)) {
		const overlay = layer.createDiv({ cls: "myobs-pdf-selection-flash-rect" });
		overlay.style.left = `${rect.x1}%`;
		overlay.style.top = `${rect.y1}%`;
		overlay.style.width = `${Math.max(0.2, rect.x2 - rect.x1)}%`;
		overlay.style.height = `${Math.max(0.2, rect.y2 - rect.y1)}%`;
	}
	element.scrollIntoView({ behavior: "smooth", block: "center" });
	const scroller = element.closest<HTMLElement>(".pdf-pages-scroll-area, .pdf-pages-scroll");
	if (scroller) scroller.scrollTop = Math.max(0, element.offsetTop - 12);
	window.setTimeout(() => layer.remove(), 2600);
	return true;
}
