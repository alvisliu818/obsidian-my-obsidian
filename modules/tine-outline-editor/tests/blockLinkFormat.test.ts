import { describe, expect, it } from "vitest";
import {
	MAX_BLOCK_LINKS,
	blockLinkFileName,
	blockLinkFileNameForBlock,
	blockLinkPathForBlock,
	buildBlockLinkContent,
	buildBlockLinkTemplateContent,
	ensureTineEditorProperty,
	formatLinkStamp,
	isBlockLinkPath,
	linkBaseName,
	linkDirName,
	mergeLinkLocations,
	parseBlockLinkContent,
	sanitizeBlockId,
	siblingBlockLinkPath,
	splitLinkLocations,
} from "../src/blockLinkFormat";

describe("块链接文件内容", () => {
	it("生成的 INI 能被自己解析回来", () => {
		const text = buildBlockLinkContent({ page: "260817/00/索引.md", title: "索引", block: "b7" }, 1_765_000_000_000);
		expect(text.startsWith("[TineBlockLink]\r\n")).toBe(true);
		expect(text.startsWith("[TineBlockLink]\r\npage=")).toBe(true);
		expect(text).not.toContain("editor=");
		expect(text).toContain("page=260817/00/索引.md");
		expect(text).toContain("url=obsidian://tine-block?file=");
		const parsed = parseBlockLinkContent(text);
		expect(parsed.page).toBe("260817/00/索引.md");
		expect(parsed.block).toBe("b7");
		expect(parsed.title).toBe("索引");
		expect(parsed.created).toBe(1_765_000_000_000);
	});

	it("page 缺失时退回 url 里的 file 参数", () => {
		const parsed = parseBlockLinkContent(
			"[TineBlockLink]\nurl=obsidian://tine-block?file=10-Help%2F%E6%8C%87%E5%8D%97.md&block=abc\n",
		);
		expect(parsed.page).toBe("10-Help/指南.md");
		expect(parsed.block).toBe("abc");
	});

	it("手写的 [[笔记#^块]] 也认", () => {
		const parsed = parseBlockLinkContent("[[30-Reading/书单#^blk-1|书单]]");
		expect(parsed.page).toBe("30-Reading/书单");
		expect(parsed.block).toBe("blk-1");
		expect(parsed.title).toBe("书单");
	});

	it("反斜杠路径按库内正斜杠归一", () => {
		const parsed = parseBlockLinkContent("page=260817\\00\\索引.md");
		expect(parsed.page).toBe("260817/00/索引.md");
	});

	it("空内容不炸，page 为空串", () => {
		expect(parseBlockLinkContent("").page).toBe("");
		expect(parseBlockLinkContent("[TineBlockLink]\r\n").page).toBe("");
	});

	it("空白模板只留坐标字段，不带 editor", () => {
		const text = buildBlockLinkTemplateContent();
		expect(text).toBe(
			"[TineBlockLink]\r\npage=\r\nblock=\r\nblocktext=\r\ntitle=\r\nurl=\r\ncreated=0\r\n",
		);
		expect(text).not.toContain("editor");
	});

	it("目标页的 editor 属性写成 tine，已有键名不改", () => {
		const empty: Record<string, unknown> = {};
		expect(ensureTineEditorProperty(empty)).toBe(true);
		expect(empty.editor).toBe("tine");

		const native: Record<string, unknown> = { editor: "native", title: "x" };
		expect(ensureTineEditorProperty(native)).toBe(true);
		expect(native.editor).toBe("tine");
		expect(native.title).toBe("x");

		const already: Record<string, unknown> = { Editor: "Tine" };
		expect(ensureTineEditorProperty(already)).toBe(false);
		expect(already).toEqual({ Editor: "Tine" });
	});

	it("块摘要 blocktext 能写能读", () => {
		const text = buildBlockLinkContent(
			{ page: "a/索引.md", block: "t-1a2b3c4d", blockText: "第一段正文" },
			1_765_000_000_000,
		);
		expect(text).toContain("blocktext=第一段正文");
		const parsed = parseBlockLinkContent(text);
		expect(parsed.block).toBe("t-1a2b3c4d");
		expect(parsed.blockText).toBe("第一段正文");
	});

	it("块文件名带块 id 后缀", () => {
		expect(blockLinkFileNameForBlock("260817/00/索引.md", "t-1a2b3c4d")).toBe(
			"索引--t-1a2b3c4d.tinelink",
		);
		expect(blockLinkFileNameForBlock("索引.md", "^blk-1")).toBe("索引--blk-1.tinelink");
		expect(sanitizeBlockId("^a b/c")).toBe("a-b-c");
		expect(blockLinkPathForBlock("260817/00/索引.md", "blk-1")).toBe(
			"260817/00/索引--blk-1.tinelink",
		);
		expect(blockLinkFileNameForBlock("索引.md", "")).toBe("索引--block.tinelink");
	});
});

describe("链接文件落点", () => {
	it("默认落在目标页旁边的同名文件", () => {
		expect(blockLinkFileName("260817/00/索引.md")).toBe("索引.tinelink");
		expect(siblingBlockLinkPath("260817/00/索引.md")).toBe("260817/00/索引.tinelink");
		expect(siblingBlockLinkPath("索引.md")).toBe("索引.tinelink");
	});

	it("只认 .tinelink 扩展名", () => {
		expect(isBlockLinkPath("a/b.tinelink")).toBe(true);
		expect(isBlockLinkPath("a/b.TineLink")).toBe(true);
		expect(isBlockLinkPath("a/b.md")).toBe(false);
	});

	it("短名与目录", () => {
		expect(linkBaseName("260817/00/索引.tinelink")).toBe("索引.tinelink");
		expect(linkDirName("260817/00/索引.tinelink")).toBe("260817/00");
		expect(linkDirName("索引.tinelink")).toBe("");
	});
});

describe("属性里的位置表", () => {
	it("列表与多行文本都能读", () => {
		expect(splitLinkLocations(["a.tinelink", "b.tinelink"])).toEqual(["a.tinelink", "b.tinelink"]);
		expect(splitLinkLocations("a.tinelink\n\n b.tinelink \n")).toEqual(["a.tinelink", "b.tinelink"]);
		expect(splitLinkLocations(undefined)).toEqual([]);
	});

	it("新位置排前面、同值去重、超上限丢最旧", () => {
		expect(mergeLinkLocations(["old.tinelink"], ["new.tinelink"])).toEqual([
			"new.tinelink",
			"old.tinelink",
		]);
		expect(mergeLinkLocations(["a.tinelink"], ["a.tinelink"])).toEqual(["a.tinelink"]);
		const many = Array.from({ length: MAX_BLOCK_LINKS + 5 }, (_, index) => `f${index}.tinelink`);
		const merged = mergeLinkLocations(many, ["newest.tinelink"]);
		expect(merged).toHaveLength(MAX_BLOCK_LINKS);
		expect(merged[0]).toBe("newest.tinelink");
	});

	it("时间戳是可读的本地格式", () => {
		const stamp = formatLinkStamp(new Date(2026, 11, 14, 0, 41, 7).getTime());
		expect(stamp).toBe("2026-12-14 00:41:07");
	});
});