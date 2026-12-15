import { describe, expect, it } from "vitest";
import { cleanSummary, prepareSpeechText, sanitizeFileName, splitSegments, stripFrontmatter } from "../src/text";
import { sanitizeSettings } from "../src/settings";

describe("prepareSpeechText", () => {
	it("默认去掉 frontmatter、代码块、表格和 Markdown 标记", () => {
		const input = [
			"---",
			"tags: [demo]",
			"---",
			"# 标题",
			"",
			"这是**重点**，还有 `inline`。",
			"",
			"```ts",
			"const secret = 1;",
			"```",
			"",
			"| 项目 | 值 |",
			"| --- | --- |",
			"| A | 1 |",
		].join("\n");
		const result = prepareSpeechText(input);
		expect(result).not.toContain("tags:");
		expect(result).not.toContain("secret");
		expect(result).not.toContain("| ---");
		expect(result).toContain("标题");
		expect(result).toContain("这是重点，还有 inline。");
	});

	it("保留 wiki 链接别名和链接文字，去掉裸 URL", () => {
		const result = prepareSpeechText("看 [[笔记|这篇笔记]] 和 [官网](https://example.com)，地址 https://x.test/a。");
		expect(result).toContain("这篇笔记");
		expect(result).toContain("官网");
		expect(result).not.toContain("https://");
	});

	it("可以选择朗读代码和表格", () => {
		const result = prepareSpeechText("```js\nconsole.log(1)\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |", {
			includeCode: true,
			includeTables: true,
		});
		expect(result).toContain("console.log(1)");
		expect(result).toContain("A，B");
		expect(result).toContain("1，2");
	});
});

describe("stripFrontmatter", () => {
	it("没有 frontmatter 时原样返回", () => {
		expect(stripFrontmatter("# 标题\n正文")).toBe("# 标题\n正文");
	});
});

describe("splitSegments", () => {
	it("按段落和句子切分并遵守上限", () => {
		const text = Array.from({ length: 12 }, (_, index) => `第${index + 1}句，内容有一点长。`).join("");
		const segments = splitSegments(text, 80);
		expect(segments.length).toBeGreaterThan(1);
		for (const segment of segments) {
			expect(segment.length).toBeLessThanOrEqual(80);
			expect(segment.trim()).toBe(segment);
		}
	});

	it("超长单句硬切，不丢内容", () => {
		const text = "甲".repeat(210);
		const segments = splitSegments(text, 80);
		expect(segments.join("")).toHaveLength(210);
		expect(segments.every((segment) => segment.length <= 80)).toBe(true);
	});
});

describe("cleanSummary", () => {
	it("去掉摘要前缀、Markdown 列表和包裹引号", () => {
		const result = cleanSummary("好的，以下是摘要：\n- 第一点\n- 第二点");
		expect(result).toBe("第一点\n第二点");
	});

	it("保留正常正文", () => {
		expect(cleanSummary("市场增长了 15%，主要来自新客户。")).toBe("市场增长了 15%，主要来自新客户。");
	});
});

describe("sanitizeSettings", () => {
	it("把超出范围的值收回到合法区间", () => {
		const settings = sanitizeSettings({
			engine: "system",
			rate: 99,
			volume: -3,
			maxSegmentChars: 9999,
			summaryRatio: 77,
		});
		expect(settings.engine).toBe("system");
		expect(settings.rate).toBe(2);
		expect(settings.volume).toBe(0);
		expect(settings.maxSegmentChars).toBe(1200);
		expect(settings.summaryRatio).toBe(20);
	});

	it("默认使用 Edge 和中文音色", () => {
		const settings = sanitizeSettings(null);
		expect(settings.engine).toBe("edge");
		expect(settings.edgeVoice).toBe("zh-CN-XiaoxiaoNeural");
		expect(settings.autoNext).toBe(true);
	});
});

describe("sanitizeFileName", () => {
	it("去掉非法字符并限制长度", () => {
		expect(sanitizeFileName('a/b:c*?"<>|')).toBe("a_b_c______");
		expect(sanitizeFileName("x".repeat(200))).toHaveLength(80);
	});
});