import { describe, expect, it } from "vitest";
import {
	filterInsights,
	groupInsights,
	parseInsights,
	previewCode,
	stripInlineMarkdown,
} from "../src/insights";

describe("note insights parser", () => {
	const markdown = `---
tags: [project, alpha]
---
# Heading

普通文字 **加粗** 和 ==高亮==，还有 #项目/alpha 标签。

> 第一段引述
> 第二段引述

\`\`\`ts
const x = "**代码里的加粗**";
const y = "==代码里的高亮==";
\`\`\`

<span style="background: yellow">彩色高亮</span>
`;

	it("extracts highlights, bold, tags and quote blocks with source lines", () => {
		const result = parseInsights(markdown);
		const kinds = result.items.map((item) => item.kind);
		expect(kinds).toContain("highlight");
		expect(kinds).toContain("bold");
		expect(kinds).toContain("code");
		expect(kinds).toContain("quote");
		expect(kinds).toContain("tag");
		const bold = result.items.find((item) => item.kind === "bold" && item.text === "加粗");
		expect(bold?.line).toBe(5);
		const highlight = result.items.find((item) => item.kind === "highlight" && item.text === "高亮");
		expect(highlight?.line).toBe(5);
		const quote = result.items.find((item) => item.kind === "quote");
		expect(quote?.raw).toBe("第一段引述\n第二段引述");
		expect(quote?.line).toBe(7);
		expect(result.frontmatterTags).toEqual(["project", "alpha"]);
	});

	it("does not extract markup from fenced code", () => {
		const result = parseInsights(markdown);
		const code = result.items.find((item) => item.kind === "code");
		expect(code?.language).toBe("ts");
		expect(code?.raw).toContain("**代码里的加粗**");
		expect(result.items.some((item) => item.kind === "bold" && item.text.includes("代码里的加粗"))).toBe(false);
		expect(result.items.some((item) => item.kind === "highlight" && item.text.includes("代码里的高亮"))).toBe(false);
	});

	it("supports span backgrounds and filters", () => {
		const result = parseInsights(markdown);
		expect(result.items.some((item) => item.kind === "highlight" && item.text === "彩色高亮")).toBe(true);
		const filtered = filterInsights(result.items, "高亮");
		expect(filtered.length).toBeGreaterThan(0);
		expect(groupInsights(result.items).map((group) => group.kind)).toContain("quote");
	});

	it("strips inline markup for plain previews", () => {
		expect(stripInlineMarkdown("**A** ==B== `C` [[Path|显示]]")).toBe("A B C 显示");
	});

	it("previews long code blocks", () => {
		const preview = previewCode("a\nb\nc\nd", 2);
		expect(preview.text).toBe("a\nb\n…");
		expect(preview.truncated).toBe(true);
		expect(preview.lines).toBe(4);
	});
});
