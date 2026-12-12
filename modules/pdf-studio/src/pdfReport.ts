/**
 * PDF Studio 报告与“原生 PDF 批注 → 笔记”格式化。
 *
 * 报告只由扫描结果生成，不写 PDF；原生批注块由当前 PDF 编辑器暴露的
 * pdfDoc.getAllAnnotations() 提供，输出成可回跳的 callout。
 */
import { buildPdfLink, cleanPdfAlias } from "./pdfLinks";
import type { PdfAnnotationGroup, PdfAnnotationItem, PdfStudioIndex } from "./pdfIndex";

export interface NativePdfAnnotationLike {
	id: string;
	type: string;
	pageIndex: number;
	contents?: string;
	highlightedText?: string;
	author?: string;
}

export interface PdfReportOptions {
	title?: string;
	generatedAt?: string;
	includeEmptyGroups?: boolean;
}

function yamlString(value: string): string {
	return JSON.stringify(value);
}

function quoteBlock(text: string): string {
	const lines = text.replace(/\r/g, "").split("\n");
	return lines.map((line) => `> ${line}`.trimEnd()).join("\n");
}

function pdfOpenLink(item: PdfAnnotationItem): string {
	const subpath = item.subpath ? `#${item.subpath}` : item.page ? `#page=${item.page}` : "";
	return `[[${item.pdfPath}${subpath}|打开 PDF]]`;
}

function sourceLink(item: PdfAnnotationItem): string {
	return `[[${item.sourcePath}|${item.sourceName}]] · 第 ${item.line} 行`;
}

function groupTitle(group: PdfAnnotationGroup): string {
	const missing = group.missing ? "（文件未找到）" : "";
	return `[[${group.pdfPath}|${group.pdfName}]]${missing}`;
}

export function renderPdfReport(index: PdfStudioIndex, options: PdfReportOptions = {}): string {
	const generatedAt = options.generatedAt ?? new Date().toISOString().slice(0, 10);
	const title = options.title?.trim() || "PDF 标注总览";
	const groups = index.groups.filter((group) => options.includeEmptyGroups || group.items.length > 0);
	const total = groups.reduce((sum, group) => sum + group.items.length, 0);
	const lines: string[] = [
		"---",
		"type: pdf-studio-report",
		`generated: ${yamlString(generatedAt)}`,
		`pdfs: ${groups.length}`,
		`annotations: ${total}`,
		"---",
		"",
		`# ${title}`,
		"",
		`> 由 PDF Studio 自动生成 · ${generatedAt} · ${groups.length} 个 PDF · ${total} 条标注`,
		"",
	];

	if (groups.length === 0) {
		lines.push("还没有在笔记里找到 PDF 链接或标注。", "");
		return `${lines.join("\n").trim()}\n`;
	}

	lines.push("## 目录", "");
	for (const group of groups) {
		lines.push(`- ${groupTitle(group)} · ${group.items.length} 条`);
	}
	lines.push("");

	for (const group of groups) {
		lines.push(`## ${groupTitle(group)}`, "");
		lines.push(
			`> ${group.items.length} 条标注 · ${group.pages.length} 页 · ${group.sourceCount} 篇来源笔记`,
			"",
		);
		let currentPage: number | null | undefined;
		for (const item of group.items) {
			if (item.page !== currentPage) {
				currentPage = item.page;
				lines.push(`### 第 ${item.page ?? "?"} 页`, "");
			}
			lines.push(`> [!quote] ${cleanPdfAlias(item.quote, 240) || "PDF 引用"}`);
			lines.push(`> — ${sourceLink(item)} · ${pdfOpenLink(item)}`);
			if (item.comment) lines.push(quoteBlock(item.comment));
			lines.push("");
		}
	}

	return `${lines.join("\n").replace(/\n{4,}/g, "\n\n\n").trim()}\n`;
}

export function renderNativeAnnotationBlock(
	pdfPath: string,
	pdfName: string,
	annotations: NativePdfAnnotationLike[],
): string {
	const usable = annotations
		.filter((annotation) => annotation.highlightedText || annotation.contents)
		.sort((a, b) => a.pageIndex - b.pageIndex || a.id.localeCompare(b.id));
	if (usable.length === 0) return "";

	const lines: string[] = [`## PDF 批注 · ${pdfName}`, ""];
	lines.push(`> 共 ${usable.length} 条原生批注。来源：[[${pdfPath}|${pdfName}]]`, "");
	let currentPage: number | null = null;
	for (const annotation of usable) {
		const page = annotation.pageIndex + 1;
		if (page !== currentPage) {
			currentPage = page;
			lines.push(`### 第 ${page} 页`, "");
		}
		const quote = cleanPdfAlias(annotation.highlightedText || annotation.type, 240) || "PDF 批注";
		lines.push(`> [!quote] ${quote}`);
		lines.push(
			`> ${buildPdfLink({
				target: pdfPath,
				page,
				annot: annotation.id,
				alias: "打开批注",
			})}`,
		);
		if (annotation.contents?.trim()) lines.push(quoteBlock(annotation.contents.trim()));
		if (annotation.author?.trim()) lines.push(`> — ${annotation.author.trim()}`);
		lines.push("");
	}
	return `${lines.join("\n").trim()}\n`;
}
