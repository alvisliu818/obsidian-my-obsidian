import { describe, expect, it } from "vitest";
import { buildPdfTextMarkdown, textItemsToText, type PdfTextResult } from "../src/pdfText";
import { renderNativeAnnotationBlock, renderPdfReport } from "../src/pdfReport";
import type { PdfStudioIndex } from "../src/pdfIndex";

describe("pdfText", () => {
	it("joins Latin items with spaces and flushes EOL", () => {
		expect(
			textItemsToText([
				{ str: "Hello" },
				{ str: "world" },
				{ str: "!", hasEOL: true },
				{ str: "Next line" },
			]),
		).toBe("Hello world!\nNext line");
	});

	it("does not insert spaces between CJK fragments", () => {
		expect(
			textItemsToText([
				{ str: "你" },
				{ str: "好" },
				{ str: "世界", hasEOL: true },
			]),
		).toBe("你好世界");
	});

	it("keeps page headings in generated Markdown", () => {
		const result: PdfTextResult = {
			title: "Paper",
			pages: [
				{ pageNumber: 1, text: "First page" },
				{ pageNumber: 2, text: "Second page" },
			],
			pageCount: 2,
			extractor: "pdfjs",
		};
		const markdown = buildPdfTextMarkdown({
			pdfPath: "papers/paper.pdf",
			pdfName: "paper",
			result,
			includePageHeadings: true,
			generatedAt: "2026-12-13",
		});
		expect(markdown).toContain('source: "[[papers/paper.pdf]]"');
		expect(markdown).toContain("## 第 1 页");
		expect(markdown).toContain("## 第 2 页");
		expect(markdown).toContain("First page");
	});
});

describe("pdfReport", () => {
	const index = {
		items: [
			{
				id: "notes/a.md:10",
				sourcePath: "notes/a.md",
				sourceName: "A",
				line: 12,
				quote: "Important quote",
				comment: "My comment",
				kind: "highlight",
				color: "#ffd400",
				page: 3,
				pdfPath: "papers/paper.pdf",
				pdfName: "paper",
				raw: "[[paper.pdf#page=3&selection=10,20,80,40&color=yellow|Important quote]]",
				selection: [{ x1: 10, y1: 20, x2: 80, y2: 40 }],
				subpath: "page=3&selection=10,20,80,40&color=yellow",
			},
		],
		groups: [
			{
				pdfPath: "papers/paper.pdf",
				pdfName: "paper",
				items: [],
				pages: [3],
				colors: ["#ffd400"],
				sourceCount: 1,
				latestMtime: 1,
				missing: false,
			},
		],
		pdfFiles: [],
		scannedFiles: 1,
		truncated: false,
	} satisfies PdfStudioIndex;

	it("renders grouped report with quote, source line and PDF link", () => {
		index.groups[0]?.items.push(index.items[0]!);
		const report = renderPdfReport(index, { generatedAt: "2026-12-13" });
		expect(report).toContain("[[papers/paper.pdf|paper]]");
		expect(report).toContain("> [!quote] Important quote");
		expect(report).toContain("[[notes/a.md|A]] · 第 12 行");
		expect(report).toContain("My comment");
	});

	it("renders native annotation block with annot deep link", () => {
		const block = renderNativeAnnotationBlock("papers/paper.pdf", "paper", [
			{
				id: "annot-1",
				type: "highlight",
				pageIndex: 2,
				highlightedText: "Native quote",
				contents: "Native comment",
				author: "alvis",
			},
		]);
		expect(block).toContain("## PDF 批注 · paper");
		expect(block).toContain("### 第 3 页");
		expect(block).toContain("[[papers/paper.pdf#page=3&annot=annot-1|打开批注]]");
		expect(block).toContain("> Native comment");
	});
});
