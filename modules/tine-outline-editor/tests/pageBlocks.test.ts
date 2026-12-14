import { describe, expect, it } from "vitest";
import { blockPreview, collectPageBlocks } from "../src/pageBlocks";

const SAMPLE = [
	"---",
	"title: 示例",
	"tags: [a]",
	"---",
	"# 标题一",
	"",
	"第一段正文 ^para-1",
	"继续这一段",
	"",
	"## 小标题",
	"- 列表项 A",
	"- 列表项 B",
	"1. 有序项",
	"> 引用一段",
	"",
	"```ts",
	"const 代码块里 = '不该出现';",
	"```",
	"",
	"结尾段落",
].join("\n");

describe("块清单", () => {
	const blocks = collectPageBlocks(SAMPLE);

	it("跳过 frontmatter 与代码块", () => {
		const texts = blocks.map((block) => block.text);
		expect(texts).not.toContain("title: 示例");
		expect(texts.some((text) => text.includes("代码块里"))).toBe(false);
	});

	it("标题、列表、引用、段落都算块", () => {
		const kinds = blocks.map((block) => block.kind);
		expect(kinds).toContain("标题1");
		expect(kinds).toContain("标题2");
		expect(kinds.filter((kind) => kind === "列表")).toHaveLength(3);
		expect(kinds).toContain("引用");
		expect(kinds.filter((kind) => kind === "段落")).toHaveLength(2);
	});

	it("行尾的 Obsidian 块 id 被取出来并去掉", () => {
		const para = blocks.find((block) => block.text.startsWith("第一段正文"));
		expect(para?.id).toBe("para-1");
		expect(para?.text).toBe("第一段正文");
	});

	it("没有块 id 的块生成稳定的 t-hash", () => {
		const first = blocks[0];
		expect(first.id).toMatch(/^t-[0-9a-f]{8}$/);
		const again = collectPageBlocks(SAMPLE);
		expect(again[0].id).toBe(first.id);
	});

	it("行号是原文行号", () => {
		const heading = blocks.find((block) => block.text === "标题一");
		expect(heading?.line).toBe(5);
	});

	it("空内容没有块", () => {
		expect(collectPageBlocks("")).toEqual([]);
		expect(collectPageBlocks("---\ntitle: x\n---\n")).toEqual([]);
	});
});

describe("块预览", () => {
	it("压平空白并截断", () => {
		expect(blockPreview("  a\n  b  ")).toBe("a b");
		expect(blockPreview("x".repeat(120), 10)).toBe(`${"x".repeat(10)}…`);
	});
});