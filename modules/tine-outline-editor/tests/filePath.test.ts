import { describe, expect, it } from "vitest";
import { vaultLinkFromFileUrl, vaultPathFromFileUrl } from "../src/filePath";

const BASE = "E:\\HOME\\BaiduSyncdisk";

describe("vaultPathFromFileUrl", () => {
	it("turns the spellings Obsidian stores in tab state into vault paths", () => {
		expect(vaultPathFromFileUrl("file:E:/HOME/BaiduSyncdisk/Tine/pages/python.md", BASE)).toBe(
			"Tine/pages/python.md",
		);
		expect(vaultPathFromFileUrl("file:///E:/HOME/BaiduSyncdisk/Tine/pages/python.md", BASE)).toBe(
			"Tine/pages/python.md",
		);
		expect(vaultPathFromFileUrl("file://E:/HOME/BaiduSyncdisk/Tine/pages/python.md", BASE)).toBe(
			"Tine/pages/python.md",
		);
		expect(vaultPathFromFileUrl("file://localhost/E:/HOME/BaiduSyncdisk/Tine/pages/python.md", BASE)).toBe(
			"Tine/pages/python.md",
		);
		expect(vaultPathFromFileUrl("file:///E%3A/HOME/BaiduSyncdisk/Tine/pages/python.md", BASE)).toBe(
			"Tine/pages/python.md",
		);
	});

	it("matches the base case-insensitively and decodes percent escapes", () => {
		expect(
			vaultPathFromFileUrl("file:E:/home/baidusyncdisk/260817/%E7%AC%AC12%E7%AB%A0.md", BASE),
		).toBe("260817/第12章.md");
		expect(
			vaultPathFromFileUrl("file:E:/HOME/BaiduSyncdisk/260817/第12章.md", "E:/HOME/BaiduSyncdisk/"),
		).toBe("260817/第12章.md");
	});

	it("leaves ordinary paths, relative-looking file URLs and outside paths alone", () => {
		expect(vaultPathFromFileUrl("Tine/pages/python.md", BASE)).toBe("Tine/pages/python.md");
		expect(vaultPathFromFileUrl("file:F:/Other/note.md", BASE)).toBe("file:F:/Other/note.md");
		expect(vaultPathFromFileUrl("file:Tine/pages/python.md", BASE)).toBe("file:Tine/pages/python.md");
	});
});

describe("vaultLinkFromFileUrl", () => {
	it("keeps heading and alias suffixes while converting the path", () => {
		expect(
			vaultLinkFromFileUrl("file:E:/HOME/BaiduSyncdisk/Tine/pages/python.md#Usage", BASE),
		).toBe("Tine/pages/python.md#Usage");
		expect(
			vaultLinkFromFileUrl("file:E:/HOME/BaiduSyncdisk/Tine/pages/python.md#^block|python", BASE),
		).toBe("Tine/pages/python.md#^block|python");
	});

	it("does not append a suffix when the path did not change", () => {
		expect(vaultLinkFromFileUrl("Tine/pages/python.md#Usage", BASE)).toBe(
			"Tine/pages/python.md#Usage",
		);
	});
});
