/**
 * PDF 文本提取（2026-12-13 自建 PDF Studio）。
 *
 * 直接用 Obsidian 自带的 pdf.js（loadPdfJs）逐页取 textContent，保留页码，
 * 生成可检索的 Markdown。桌面端优先复用已经打开的 PDF 视图里的 pdfjsDoc，
 * 手机端或未打开 PDF 时回退到读二进制再交给 pdf.js。
 */
import { loadPdfJs, normalizePath, TFolder, type App, type TFile } from "obsidian";

export interface PdfTextPage {
	pageNumber: number;
	text: string;
}

export interface PdfTextResult {
	title: string;
	pages: PdfTextPage[];
	pageCount: number;
	extractor: "pdfjs" | "text-extractor";
}

export interface PdfTextItemLike {
	str?: string;
	hasEOL?: boolean;
	transform?: number[];
	width?: number;
	height?: number;
}

interface PdfJsPageLike {
	getTextContent(): Promise<{ items: unknown[] }>;
}

interface PdfJsDocumentLike {
	numPages: number;
	getPage(pageNumber: number): Promise<PdfJsPageLike>;
	getMetadata?(): Promise<{ info?: { Title?: string } }>;
	destroy?(): Promise<void> | void;
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const NO_SPACE_BEFORE = /^[,.;:!?，。；：！？、）】》〉」』]/;

function endsWithCjk(value: string): boolean {
	return CJK.test(value.slice(-1));
}

function startsWithCjk(value: string): boolean {
	return CJK.test(value.slice(0, 1));
}

function needsSpace(previous: string, next: string): boolean {
	if (!previous || !next) return false;
	if (/\s$/.test(previous) || /^\s/.test(next)) return false;
	if (previous.endsWith("-") || previous.endsWith("/") || previous.endsWith("—")) return false;
	if (NO_SPACE_BEFORE.test(next)) return false;
	if (endsWithCjk(previous) || startsWithCjk(next)) return false;
	return true;
}

/** 把 pdf.js 的 textContent.items 拼成尽量可读的纯文本。 */
export function textItemsToText(items: PdfTextItemLike[]): string {
	const lines: string[] = [];
	let current = "";

	const flush = (): void => {
		const line = current.replace(/[ \t]+/g, " ").trim();
		if (line) lines.push(line);
		current = "";
	};

	for (const item of items) {
		const raw = (item.str ?? "").replace(/\u00a0/g, " ");
		if (raw) {
			const chunks = raw.split(/\r?\n/);
			for (let index = 0; index < chunks.length; index += 1) {
				const chunk = chunks[index] ?? "";
				if (chunk && current && needsSpace(current, chunk)) current += " ";
				current += chunk;
				if (index < chunks.length - 1) flush();
			}
		}
		if (item.hasEOL) flush();
	}
	flush();
	return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export async function extractPdfTextFromDocument(document: PdfJsDocumentLike): Promise<PdfTextResult> {
	const pageCount = Math.max(0, Number(document.numPages) || 0);
	const pages: PdfTextPage[] = [];
	for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
		const page = await document.getPage(pageNumber);
		const content = await page.getTextContent();
		pages.push({
			pageNumber,
			text: textItemsToText(content.items as PdfTextItemLike[]),
		});
	}
	let title = "";
	try {
		const metadata = await document.getMetadata?.();
		title = metadata?.info?.Title?.trim() ?? "";
	} catch {
		title = "";
	}
	return { title, pages, pageCount, extractor: "pdfjs" };
}

export async function extractPdfTextFromFile(app: App, file: TFile): Promise<PdfTextResult> {
	const data = await app.vault.readBinary(file);
	const pdfjs = (await loadPdfJs()) as {
		getDocument(options: { data: ArrayBuffer }): { promise: Promise<PdfJsDocumentLike> };
	};
	const document = await pdfjs.getDocument({ data }).promise;
	try {
		const result = await extractPdfTextFromDocument(document);
		if (!result.title) result.title = file.basename;
		return result;
	} finally {
		await document.destroy?.();
	}
}

export function sanitizePdfFileName(value: string, fallback = "PDF"): string {
	const cleaned = value
		.replace(/[\\/:*?"<>|#^[\]]/g, " ")
		.replace(/\s+/g, " ")
		.replace(/^\.+|\.+$/g, "")
		.trim()
		.slice(0, 90);
	return cleaned || fallback;
}

/** 递归创建 Vault 内文件夹。 */
export async function ensureVaultFolder(app: App, folder: string): Promise<string> {
	const normalized = normalizePath(folder.trim());
	if (!normalized || normalized === "/" || normalized === ".") return "";
	const parts = normalized.split("/").filter(Boolean);
	let current = "";
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const existing = app.vault.getAbstractFileByPath(current);
		if (!existing) {
			await app.vault.createFolder(current);
		} else if (!(existing instanceof TFolder)) {
			throw new Error(`路径 ${current} 已被文件占用，无法创建文件夹`);
		}
	}
	return normalized;
}

function yamlString(value: string): string {
	return JSON.stringify(value);
}

export interface BuildPdfTextMarkdownOptions {
	pdfPath: string;
	pdfName: string;
	result: PdfTextResult;
	includePageHeadings: boolean;
	generatedAt?: string;
}

export function buildPdfTextMarkdown(options: BuildPdfTextMarkdownOptions): string {
	const title = options.result.title.trim() || options.pdfName;
	const generatedAt = options.generatedAt ?? new Date().toISOString().slice(0, 10);
	const lines: string[] = [
		"---",
		`source: ${yamlString(`[[${options.pdfPath}]]`)}`,
		`pdf_pages: ${options.result.pageCount}`,
		`extracted: ${yamlString(generatedAt)}`,
		`extractor: ${options.result.extractor}`,
		"---",
		"",
		`# ${title}`,
		"",
		`> 来源：[[${options.pdfPath}|${options.pdfName}]] · ${options.result.pageCount} 页`,
		"",
	];
	for (const page of options.result.pages) {
		if (options.includePageHeadings) {
			lines.push(`## 第 ${page.pageNumber} 页`, "");
		}
		const text = page.text.trim();
		lines.push(text || "（本页没有可提取的文字）", "");
	}
	return `${lines.join("\n").replace(/\n{4,}/g, "\n\n\n").trim()}\n`;
}

/**
 * 文字提取失败时的兜底：宿主里的 Text Extractor 模块已经缓存了 PDF 文本。
 * 只在 pdf.js 抛错时使用，避免主路径依赖模块是否启用。
 */
export async function extractPdfTextWithTextExtractor(
	app: App,
	file: TFile,
): Promise<PdfTextResult | null> {
	try {
		const host = (app as unknown as {
			plugins?: {
				plugins?: Record<string, { live?: { get?(id: string): unknown } }>;
			};
		}).plugins?.plugins?.["obsidian-my-obsidian"];
		const instance = host?.live?.get?.("text-extractor") as
			| { api?: { extractText?(file: TFile): Promise<string> } }
			| undefined;
		const text = await instance?.api?.extractText?.(file);
		if (!text?.trim()) return null;
		return {
			title: file.basename,
			pages: [{ pageNumber: 1, text }],
			pageCount: 1,
			extractor: "text-extractor",
		};
	} catch {
		return null;
	}
}
