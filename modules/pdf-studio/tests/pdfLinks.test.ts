import { describe, expect, it } from "vitest";
import {
	buildPdfLink,
	parsePdfLinks,
	parseSelectionRects,
	resolvePdfTarget,
	selectionRectsFromLines,
} from "../src/pdfLinks";

describe("pdfLinks", () => {
	it("parses PDF++ wikilink with page, selection, color and alias", () => {
		const text = "A [[papers/paper.pdf#page=3&selection=10,20,80,40&color=yellow|Selected quote]] B";
		const [link] = parsePdfLinks(text);
		expect(link).toBeDefined();
		expect(link?.target).toBe("papers/paper.pdf");
		expect(link?.page).toBe(3);
		expect(link?.selection).toEqual([{ x1: 10, y1: 20, x2: 80, y2: 40 }]);
		expect(link?.color).toBe("yellow");
		expect(link?.alias).toBe("Selected quote");
		expect(link?.line).toBe(1);
		expect(link?.column).toBe(3);
	});

	it("parses multi-line selection and scales 0..1 coordinates", () => {
		const text = "[[paper.pdf#page=2&selection=0.1,0.2,0.9,0.3;0.2,0.4,0.6,0.5&color=blue]]";
		const [link] = parsePdfLinks(text);
		expect(link?.page).toBe(2);
		expect(link?.selection).toEqual([
			{ x1: 10, y1: 20, x2: 90, y2: 30 },
			{ x1: 20, y1: 40, x2: 60, y2: 50 },
		]);
		expect(link?.color).toBe("blue");
	});

	it("parses markdown links and embedded PDFs", () => {
		const text = [
			"![[paper.pdf#page=4]]",
			"[PDF](papers/paper.pdf#page=5&selection=1,2,3,4)",
		].join("\n");
		const links = parsePdfLinks(text);
		expect(links).toHaveLength(2);
		expect(links[0]?.embed).toBe(true);
		expect(links[0]?.page).toBe(4);
		expect(links[1]?.format).toBe("markdown");
		expect(links[1]?.page).toBe(5);
		expect(links[1]?.selection[0]).toEqual({ x1: 1, y1: 2, x2: 3, y2: 4 });
		expect(links[1]?.line).toBe(2);
	});

	it("builds a link that can be parsed back", () => {
		const built = buildPdfLink({
			target: "papers/paper.pdf",
			page: 7,
			selection: [{ x1: 12.3, y1: 45.6, x2: 78.9, y2: 50.2 }],
			color: "yellow",
			alias: "A quote",
		});
		expect(built).toBe(
			"[[papers/paper.pdf#page=7&selection=12.3,45.6,78.9,50.2&color=yellow|A quote]]",
		);
		const [parsed] = parsePdfLinks(built);
		expect(parsed?.page).toBe(7);
		expect(parsed?.selection[0]).toEqual({ x1: 12.3, y1: 45.6, x2: 78.9, y2: 50.2 });
		expect(parsed?.alias).toBe("A quote");
	});

	it("formats page links without a synthetic selection", () => {
		expect(buildPdfLink({ target: "paper.pdf", page: 2 })).toBe("[[paper.pdf#page=2]]");
	});

	it("clamps malformed selection tokens", () => {
		expect(parseSelectionRects("10,20,80")).toEqual([]);
		expect(parseSelectionRects("120,-5,80,140")).toEqual([
			{ x1: 80, y1: 0, x2: 100, y2: 100 },
		]);
	});

	it("turns page-relative line boxes into percent rectangles", () => {
		const rects = selectionRectsFromLines(
			[
				{ left: 100, top: 50, right: 500, bottom: 70 },
				{ left: 120, top: 80, right: 400, bottom: 100 },
			],
			1000,
			500,
		);
		expect(rects).toEqual([
			{ x1: 10, y1: 10, x2: 50, y2: 14 },
			{ x1: 12, y1: 16, x2: 40, y2: 20 },
		]);
	});

	it("resolves dot-relative targets and keeps vault-relative targets", () => {
		expect(resolvePdfTarget("notes/a.md", "../pdfs/b.pdf")).toBe("pdfs/b.pdf");
		expect(resolvePdfTarget("notes/a.md", "./b.pdf")).toBe("notes/b.pdf");
		expect(resolvePdfTarget("notes/a.md", "pdfs/b.pdf")).toBe("pdfs/b.pdf");
	});
});
