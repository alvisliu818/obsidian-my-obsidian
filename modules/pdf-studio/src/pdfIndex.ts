/**
 * PDF Studio 的全库标注索引（2026-12-13 自建）。
 *
 * 不依赖 PDF++ 运行时：直接扫描 Markdown 里的 PDF 链接，把
 * `#page=...&selection=...&color=...` 解析成可浏览的标注条目，并按 PDF
 * 分组。这样 PDF++ 写进笔记的批注、普通 PDF 页链接、嵌入预览都能进同一个
 * 侧栏；点击条目回到来源行，点击 PDF 按钮回到对应页。
 */
import { getLinkpath, TFile, type App } from "obsidian";
import {
	isGenericPdfAlias,
	parsePdfLinks,
	resolvePdfTarget,
	type PdfLinkOccurrence,
	type PdfSelectionRect,
} from "./pdfLinks";

export type PdfAnnotationKind = "highlight" | "selection" | "note" | "reference";

export interface PdfAnnotationItem {
	id: string;
	sourcePath: string;
	sourceName: string;
	line: number;
	quote: string;
	comment: string;
	kind: PdfAnnotationKind;
	color: string | null;
	page: number | null;
	pdfPath: string;
	pdfName: string;
	raw: string;
	selection: PdfSelectionRect[];
	subpath: string;
}

export interface PdfAnnotationGroup {
	pdfPath: string;
	pdfName: string;
	items: PdfAnnotationItem[];
	pages: number[];
	colors: string[];
	sourceCount: number;
	latestMtime: number;
	missing: boolean;
}

export interface PdfFileSummary {
	path: string;
	name: string;
	mtime: number;
	size: number;
	annotationCount: number;
}

export interface PdfStudioIndex {
	items: PdfAnnotationItem[];
	groups: PdfAnnotationGroup[];
	pdfFiles: PdfFileSummary[];
	scannedFiles: number;
	truncated: boolean;
}

export interface PdfScanOptions {
	maxFiles: number;
	maxAnnotations: number;
	includeEmbeds: boolean;
	/** 只扫描一篇笔记（用于“当前笔记”范围）。 */
	sourcePath?: string;
	/** 不扫描这些目录，避免把报告/提取结果再次收进标注中心。 */
	excludedPrefixes?: string[];
}

const COLOR_HEX: Record<string, string> = {
	yellow: "#ffd400",
	red: "#ff6666",
	green: "#5fb236",
	blue: "#2ea8e5",
	purple: "#a28ae5",
	magenta: "#e56eee",
	orange: "#f19837",
	gray: "#aaaaaa",
	grey: "#aaaaaa",
};

export function normalizePdfColor(color: string | null | undefined): string | null {
	if (!color) return null;
	const value = color.trim();
	if (!value) return null;
	if (/^#[0-9a-f]{3,8}$/i.test(value)) return value;
	return COLOR_HEX[value.toLowerCase()] ?? value;
}

export function pdfColorLabel(color: string | null | undefined): string {
	if (!color) return "引用";
	const key = color.trim().toLowerCase();
	if (key.startsWith("#")) return "高亮";
	const labels: Record<string, string> = {
		yellow: "黄色高亮",
		red: "红色标注",
		green: "绿色标注",
		blue: "蓝色标注",
		purple: "紫色标注",
		magenta: "洋红标注",
		orange: "橙色标注",
		gray: "灰色标注",
		grey: "灰色标注",
	};
	return labels[key] ?? "标注";
}

function stripMarkdown(value: string): string {
	return value
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
		.replace(/[*_~`=]{1,3}/g, "")
		.replace(/<[^>]+>/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

function stripQuotePrefix(value: string): string {
	return value.replace(/^\s*>\s?/, "").replace(/^\s*\[![^\]]+\]\s*/i, "").trim();
}

function meaningful(value: string | null | undefined): string {
	const cleaned = stripMarkdown(value ?? "");
	if (!cleaned) return "";
	if (/^(pdf|link|open|打开|链接)$/i.test(cleaned)) return "";
	return cleaned;
}

function basename(path: string): string {
	const last = path.split("/").filter(Boolean).pop() ?? path;
	return last.replace(/\.pdf$/i, "");
}

function resolvePdfFile(app: App, link: PdfLinkOccurrence, sourcePath: string): TFile | null {
	const linkpath = getLinkpath(link.target);
	const dest = app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
	if (dest && dest.extension.toLowerCase() === "pdf") return dest;
	const resolved = resolvePdfTarget(sourcePath, link.target);
	const abstract = app.vault.getAbstractFileByPath(resolved);
	if (abstract instanceof TFile && abstract.extension.toLowerCase() === "pdf") {
		return abstract;
	}
	return null;
}

interface ContextResult {
	quote: string;
	comment: string;
}

function contextAroundLink(content: string, link: PdfLinkOccurrence): ContextResult {
	const lines = content.split(/\r?\n/);
	const lineIndex = Math.max(0, link.line - 1);
	const line = lines[lineIndex] ?? "";
	const alias = meaningful(link.alias);
	const trimmed = line.trim();
	const isQuote = trimmed.startsWith(">");

	if (!isQuote) {
		const withoutLink = stripMarkdown(line.replace(link.raw, " "));
		const quote = alias || withoutLink;
		const comment = alias && withoutLink && withoutLink !== alias ? withoutLink : "";
		return {
			quote: quote || `第 ${link.page ?? "?"} 页 PDF 引用`,
			comment,
		};
	}

	let start = lineIndex;
	while (start > 0 && lines[start - 1]?.trim().startsWith(">")) start -= 1;
	let end = lineIndex;
	while (end + 1 < lines.length && lines[end + 1]?.trim().startsWith(">")) end += 1;

	const block = lines.slice(start, end + 1);
	const linkBody = stripQuotePrefix(line);
	const withoutLink = stripMarkdown(linkBody.replace(link.raw, " "));
	const commentParts: string[] = [];
	let quote = alias;

	if (!quote) {
		quote = withoutLink;
	} else if (withoutLink && withoutLink !== quote) {
		commentParts.push(withoutLink);
	}

	for (let index = 0; index < block.length; index += 1) {
		const absoluteLine = start + index;
		if (absoluteLine === lineIndex) continue;
		const body = stripQuotePrefix(block[index] ?? "");
		if (!body) continue;
		const cleaned = stripMarkdown(body);
		if (cleaned && cleaned !== quote) commentParts.push(cleaned);
	}

	if (!quote) {
		const firstNonEmpty = block
			.map((entry) => stripMarkdown(stripQuotePrefix(entry)))
			.find((entry) => entry && !isGenericPdfAlias(entry));
		quote = firstNonEmpty ?? "";
	}

	return {
		quote: quote || `第 ${link.page ?? "?"} 页 PDF 引用`,
		comment: Array.from(new Set(commentParts)).join(" · "),
	};
}

function kindFor(link: PdfLinkOccurrence): PdfAnnotationKind {
	if (link.color) return "highlight";
	if (link.selection.length > 0) return "selection";
	if (link.annot) return "note";
	return "reference";
}

function insideExcluded(path: string, prefixes: string[]): boolean {
	return prefixes.some((prefix) => prefix && (path === prefix || path.startsWith(`${prefix}/`)));
}

/**
 * metadataCache 已经知道每篇笔记有哪些链接。先按 cache 过滤掉完全不含
 * `.pdf` 链接的笔记，避免为了找几条标注把全库 Markdown 都 cachedRead 一遍。
 * cache 尚未建立（新文件/刚启动）时保守地扫描。
 */
function mayReferencePdf(app: App, file: TFile): boolean {
	const cache = app.metadataCache.getFileCache(file);
	if (!cache) return true;
	const references = [
		...(cache.links ?? []),
		...(cache.embeds ?? []),
		...(cache.frontmatterLinks ?? []),
	];
	return references.some((reference) => /\.pdf(?:[#|]|$)/i.test(reference.link ?? ""));
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const workers = Array.from(
		{ length: Math.min(Math.max(1, limit), Math.max(1, items.length)) },
		async () => {
			while (true) {
				const index = next;
				next += 1;
				if (index >= items.length) return;
				results[index] = await fn(items[index] as T);
			}
		},
	);
	await Promise.all(workers);
	return results;
}

/**
 * 扫描全库 Markdown，返回按 PDF 分组的标注索引。
 * 读取失败的文件会被跳过，不让一个坏文件拖垮整个面板。
 */
export async function collectPdfAnnotations(app: App, options: PdfScanOptions): Promise<PdfStudioIndex> {
	const excluded = (options.excludedPrefixes ?? []).filter(Boolean);
	const allMarkdown = app.vault.getMarkdownFiles();
	const candidates = options.sourcePath
		? allMarkdown.filter((file) => file.path === options.sourcePath)
		: allMarkdown
				.filter((file) => !insideExcluded(file.path, excluded) && mayReferencePdf(app, file))
				.sort((a, b) => b.stat.mtime - a.stat.mtime)
				.slice(0, Math.max(1, options.maxFiles));

	const items: PdfAnnotationItem[] = [];
	let truncated = false;
	let scannedFiles = 0;

	const perFile = await mapLimit(candidates, 10, async (file): Promise<PdfAnnotationItem[]> => {
		let content = "";
		try {
			content = await app.vault.cachedRead(file);
		} catch {
			return [];
		}
		scannedFiles += 1;
		const links = parsePdfLinks(content);
		const found: PdfAnnotationItem[] = [];
		for (const link of links) {
			if (link.embed && !options.includeEmbeds) continue;
			if (/^https?:\/\//i.test(link.target)) continue;
			const dest = resolvePdfFile(app, link, file.path);
			const pdfPath = dest?.path ?? resolvePdfTarget(file.path, link.target);
			const context = contextAroundLink(content, link);
			found.push({
				id: `${file.path}:${link.start}`,
				sourcePath: file.path,
				sourceName: file.basename,
				line: link.line,
				quote: context.quote,
				comment: context.comment,
				kind: kindFor(link),
				color: normalizePdfColor(link.color),
				page: link.page,
				pdfPath,
				pdfName: dest?.basename ?? basename(pdfPath),
				raw: link.raw,
				selection: link.selection,
				subpath: link.subpath,
			});
		}
		return found;
	});

	for (const found of perFile) {
		for (const item of found) {
			if (items.length >= options.maxAnnotations) {
				truncated = true;
				break;
			}
			items.push(item);
		}
		if (truncated) break;
	}

	const counts = new Map<string, number>();
	for (const item of items) counts.set(item.pdfPath, (counts.get(item.pdfPath) ?? 0) + 1);
	const pdfFiles: PdfFileSummary[] = app.vault
		.getFiles()
		.filter((file) => file.extension.toLowerCase() === "pdf")
		.sort((a, b) => b.stat.mtime - a.stat.mtime)
		.map((file) => ({
			path: file.path,
			name: file.basename,
			mtime: file.stat.mtime,
			size: file.stat.size,
			annotationCount: counts.get(file.path) ?? 0,
		}));

	const byPath = new Map<string, PdfAnnotationGroup>();
	for (const item of items) {
		let group = byPath.get(item.pdfPath);
		if (!group) {
			const dest = app.vault.getAbstractFileByPath(item.pdfPath);
			const missing = !(dest instanceof TFile && dest.extension.toLowerCase() === "pdf");
			group = {
				pdfPath: item.pdfPath,
				pdfName: item.pdfName,
				items: [],
				pages: [],
				colors: [],
				sourceCount: 0,
				latestMtime: 0,
				missing,
			};
			byPath.set(item.pdfPath, group);
		}
		group.items.push(item);
		if (item.page && !group.pages.includes(item.page)) group.pages.push(item.page);
		if (item.color && !group.colors.includes(item.color)) group.colors.push(item.color);
	}

	const groups = Array.from(byPath.values());
	for (const group of groups) {
		group.items.sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || a.sourcePath.localeCompare(b.sourcePath) || a.line - b.line);
		group.pages.sort((a, b) => a - b);
		const sources = new Set(group.items.map((item) => item.sourcePath));
		group.sourceCount = sources.size;
		const pdfFile = app.vault.getAbstractFileByPath(group.pdfPath);
		group.latestMtime = pdfFile instanceof TFile
			? pdfFile.stat.mtime
			: Math.max(
					0,
					...group.items.map((item) => {
						const sourceFile = app.vault.getAbstractFileByPath(item.sourcePath);
						return sourceFile instanceof TFile ? sourceFile.stat.mtime : 0;
					}),
				);
	}
	groups.sort((a, b) => b.latestMtime - a.latestMtime || b.items.length - a.items.length);

	return { items, groups, pdfFiles, scannedFiles, truncated };
}
