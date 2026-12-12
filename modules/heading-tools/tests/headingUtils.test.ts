import { describe, expect, it } from "vitest";
import {
	buildSplitIndexContent,
	cleanHeadingText,
	expandHeadingLinks,
	extractSection,
	mergeFolderTree,
	mergeNotesByFile,
	mergeNotesByHeading,
	parseHeadings,
	sanitizeFilename,
	shiftHeadingLevels,
	splitMarkdownByHeadings,
} from "../src/headingUtils";

describe("heading parsing", () => {
	it("skips headings inside fenced code", () => {
		const content = "# A\n\n```md\n# not a heading\n```\n\n## B\n";
		expect(parseHeadings(content).map((h) => `${h.level}:${h.text}`)).toEqual(["1:A", "2:B"]);
	});

	it("cleans markup from names", () => {
		expect(cleanHeadingText("## [[Project|项目]] **Alpha**")).toBe("项目 Alpha");
		expect(cleanHeadingText("## [[Project]] **Alpha**")).toBe("Project Alpha");
		expect(sanitizeFilename('a/b:c*"d"')).toBe("a-b-c-d");
	});
});

describe("split by heading", () => {
	const content = [
		"---",
		"tags: [demo]",
		"aliases: [old]",
		"---",
		"# Root",
		"",
		"intro",
		"",
		"## Alpha",
		"alpha body",
		"",
		"### Alpha child",
		"nested",
		"",
		"## Beta",
		"beta body",
	].join("\n");

	it("splits at the requested level and keeps nested headings", () => {
		const result = splitMarkdownByHeadings(content, 2);
		expect(result.sections.map((s) => s.heading)).toEqual(["Alpha", "Beta"]);
		expect(result.sections[0].body).toContain("### Alpha child");
		expect(result.intro).toContain("intro");
	});

	it("shifts nested headings when the split heading becomes H1", () => {
		expect(shiftHeadingLevels("## A\n### B\n#### C", -1)).toBe("# A\n## B\n### C");
	});

	it("builds an index with links", () => {
		const index = buildSplitIndexContent(content, [{ heading: "Alpha", link: "Alpha" }], "Root");
		expect(index).toContain("- [[Alpha|Alpha]]");
		expect(index).toContain("## 拆分笔记");
	});
});

describe("merge", () => {
	const a = { path: "A.md", name: "A", content: "---\ntags: [x]\n---\n# A\n\nalpha" };
	const b = { path: "B.md", name: "B", content: "# B\n\nbeta\n\n## B2\n\nnested" };

	it("merges files in order with source links", () => {
		const merged = mergeNotesByFile([a, b], {
			headingLevel: 1,
			titleFromFilename: true,
			addSourceLink: true,
			demoteSourceHeadings: true,
		});
		expect(merged).toContain("# A");
		expect(merged).toContain("# B");
		expect(merged).toContain("## B2");
		expect(merged).toContain("> 来源：[[B]]");
		expect(merged).toContain("merged-from:");
	});

	it("does not repeat a source heading that is already the merge title", () => {
		const merged = mergeNotesByFile(
			[{ path: "01.md", name: "01 - 第一节", content: "## 第一节\n\n甲\n\n### 小节\n\n乙" }],
			{ headingLevel: 2, titleFromFilename: true, addSourceLink: false, demoteSourceHeadings: true },
		);
		expect(merged).toContain("## 01 - 第一节\n\n甲");
		expect(merged).not.toContain("### 第一节");
		expect(merged).toContain("### 小节");
	});

	it("merges same-name headings", () => {
		const merged = mergeNotesByHeading(
			[
				{ path: "a", name: "A", content: "## 进展\nA progress\n## 计划\nA plan" },
				{ path: "b", name: "B", content: "## 进展\nB progress" },
			],
			2,
			{ headingLevel: 1, titleFromFilename: true, addSourceLink: false, demoteSourceHeadings: false },
		);
		expect(merged.match(/## 进展/g)?.length).toBe(1);
		expect(merged).toContain("A progress");
		expect(merged).toContain("B progress");
	});

	it("merges a folder tree", () => {
		const tree = {
			name: "root",
			files: [{ name: "README", content: "hello" }],
			children: [{ name: "child", files: [{ name: "note", content: "world" }], children: [] }],
		};
		const merged = mergeFolderTree(tree, {
			headingLevel: 1,
			titleFromFilename: true,
			addSourceLink: false,
			demoteSourceHeadings: false,
		});
		expect(merged).toContain("# child");
		expect(merged).toContain("## note");
		expect(merged).toContain("world");
	});
});

describe("section extraction and expansion", () => {
	const source = "# Doc\n\nintro\n\n## One\none body\n\n### Child\nchild body\n\n## Two\ntwo body\n";

	it("extracts a section until the next same/higher heading", () => {
		expect(extractSection(source, "One")).toContain("### Child");
		expect(extractSection(source, "One")).not.toContain("two body");
	});

	it("expands heading links outside code fences", () => {
		const input = "- [[Doc#One]]\n\n```md\n[[Doc#Two]]\n```\n";
		const result = expandHeadingLinks(input, (file, heading) => {
			if (file === "Doc" && heading) return extractSection(source, heading);
			return null;
		});
		expect(result.expanded).toBe(1);
		expect(result.content).toContain("one body");
		expect(result.content).toContain("```md\n[[Doc#Two]]\n```");
	});
});
