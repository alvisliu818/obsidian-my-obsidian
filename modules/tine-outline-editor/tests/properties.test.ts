import { describe, expect, it } from "vitest";
import {
	headerToPreamble,
	mergeProperties,
	normalizePagePropertyFormat,
	pageTextForTine,
	splitFrontmatter,
	splitPreamble,
} from "../src/properties";

const header = (body: string) => `---\n${body}\n---\n`;

describe("headerToPreamble", () => {
	it("turns scalars into property lines", () => {
		const raw = header(
			["title: 属性探针", "status: draft", "rating: 5", "done: true", "created: 2026-12-07"].join("\n"),
		);
		expect(headerToPreamble(raw)).toBe(
			["title:: 属性探针", "status:: draft", "rating:: 5", "done:: true", "created:: 2026-12-07"].join("\n"),
		);
	});

	it("unquotes quoted scalars", () => {
		const raw = header(['title: "A: B"', "other: 'x y'"].join("\n"));
		expect(headerToPreamble(raw)).toBe(["title:: A: B", "other:: x y"].join("\n"));
	});

	it("joins flow sequences and block sequences the same way", () => {
		expect(headerToPreamble(header("tags: [alpha, beta]"))).toBe("tags:: alpha, beta");
		expect(headerToPreamble(header("tags:\n  - alpha\n  - beta"))).toBe("tags:: alpha, beta");
		expect(headerToPreamble(header("tags: []"))).toBe("tags::");
	});

	it("keeps empty values as bare properties", () => {
		expect(headerToPreamble(header("status:"))).toBe("status::");
	});

	it("hides what a property line cannot express", () => {
		const raw = header(
			[
				"cover:",
				"  image: photo.png",
				"body: |",
				"  two lines",
				"  of prose",
				"note: kept # comment",
				"tine.col-widths: 1,2",
				"title: visible",
			].join("\n"),
		);
		expect(headerToPreamble(raw)).toBe("title:: visible");
	});

	it("is empty for a note without frontmatter", () => {
		expect(headerToPreamble("")).toBe("");
	});
});

describe("pageTextForTine", () => {
	it("puts the preamble above a blank line", () => {
		const raw = header("title: 探针\nstatus: draft");
		expect(pageTextForTine(raw, "- 第一块\n")).toBe("title:: 探针\nstatus:: draft\n\n- 第一块\n");
	});

	it("leaves a note without representable properties alone", () => {
		const raw = header("cover:\n  image: photo.png");
		expect(pageTextForTine(raw, "- 块\n")).toBe("- 块\n");
		expect(pageTextForTine("", "- 块\n")).toBe("- 块\n");
	});
});

describe("splitPreamble", () => {
	it("separates property lines from the body", () => {
		expect(splitPreamble("a:: 1\nb:: 2\n\n- 块\n")).toEqual({
			entries: [
				["a", "1"],
				["b", "2"],
			],
			body: "- 块\n",
		});
	});

	it("stops at the first line that is not a property", () => {
		expect(splitPreamble("- 块\na:: 1\n")).toEqual({ entries: [], body: "- 块\na:: 1\n" });
	});
});

describe("mergeProperties", () => {
	const raw = header("title: 探针\nstatus: draft\nrating: 5\ntags: [alpha, beta]");
	const body = "- 第一块\n";
	const saved = "title:: 探针\nstatus:: done\nrating:: 6\ntags:: alpha, gamma\n\n- 第一块 EDIT\n";

	it("writes edits back with their original types", () => {
		const merged = mergeProperties(raw, saved);
		expect(merged.header).toBe(
			header("title: 探针\nstatus: done\nrating: 6\ntags: [alpha, gamma]"),
		);
		expect(merged.body).toBe("- 第一块 EDIT\n");
	});

	it("round-trips an untouched page byte for byte", () => {
		const merged = mergeProperties(raw, pageTextForTine(raw, body));
		expect(merged.header).toBe(raw);
		expect(merged.body).toBe(body);
	});

	it("keeps block-list formatting when the value did not change", () => {
		const block = header("tags:\n  - alpha\n  - beta\ntitle: 探针");
		const merged = mergeProperties(block, pageTextForTine(block, body));
		expect(merged.header).toBe(block);
	});

	it("keeps a quoted string a string when the new value looks like a number", () => {
		const merged = mergeProperties(header('code: "007"'), 'code:: 008\n\n- x\n');
		expect(merged.header).toBe(header('code: "008"'));
	});

	it("removes a property deleted in Tine", () => {
		const merged = mergeProperties(raw, "title:: 探针\n\n- x\n");
		expect(merged.header).toBe(header("title: 探针"));
	});

	it("appends a property added in Tine", () => {
		const merged = mergeProperties(raw, `${pageTextForTine(raw, body).split("\n\n")[0]}\nowner:: alvis\n\n- x\n`);
		expect(merged.header).toContain("owner: alvis");
	});

	it("keeps every key Tine cannot show", () => {
		const withHidden = header(
			["cover:", "  image: photo.png", "note: kept # comment", "title: 探针"].join("\n"),
		);
		const merged = mergeProperties(withHidden, "title:: 改过\n\n- x\n");
		expect(merged.header).toBe(
			header(["cover:", "  image: photo.png", "note: kept # comment", "title: 改过"].join("\n")),
		);
	});

	it("persists the journal-sections marker despite the hidden tine. prefix", () => {
		const merged = mergeProperties("", "tine.journal-sections:: true\n\n- 块\n");
		expect(merged.header).toBe(header("tine.journal-sections: true"));
		expect(merged.body).toBe("- 块\n");
	});

	it("creates a header for a note that had none", () => {
		const merged = mergeProperties("", "title:: 新笔记\ntags:: a, b\n\n- 块\n");
		expect(merged.header).toBe(header("title: 新笔记\ntags: [a, b]"));
		expect(merged.body).toBe("- 块\n");
	});

	it("leaves a note without properties untouched", () => {
		const merged = mergeProperties("", "- 块\n");
		expect(merged.header).toBe("");
		expect(merged.body).toBe("- 块\n");
	});

	it("drops the header when every property is deleted", () => {
		const merged = mergeProperties(header("title: x"), "\n- 块\n");
		expect(merged.header).toBe("");
		expect(merged.body).toBe("- 块\n");
	});

	it("does not mistake a horizontal rule for frontmatter", () => {
		expect(splitFrontmatter("---\n\n- 块\n").raw).toBe("");
	});

	it("accepts a fenced header as the property source", () => {
		// Tine hands the page back fenced once the header was edited in place.
		const merged = mergeProperties(
			header("title: 探针\nstatus: draft\ntags: [alpha]"),
			"---\ntitle: 探针\nstatus: done\ntags: [alpha]\n---\n\n- 块\n",
		);
		expect(merged.header).toBe(header("title: 探针\nstatus: done\ntags: [alpha]"));
		expect(merged.body).toBe("- 块\n");
	});
});

describe("mergeProperties — Tine (preamble) format", () => {
	const raw = header("title: 探针\nstatus: draft\nrating: 5\ntags: [alpha, beta]");

	it("writes the properties as a key:: value block instead of YAML", () => {
		const merged = mergeProperties(raw, "title:: 探针\nstatus:: done\nrating:: 6\ntags:: alpha, gamma\n\n- 块\n", "tine");
		expect(merged.header).toBe("title:: 探针\nstatus:: done\nrating:: 6\ntags:: alpha, gamma\n");
		expect(merged.body).toBe("- 块\n");
	});

	it("keeps YAML list syntax out of the preamble", () => {
		const merged = mergeProperties("", "tags:: a, b\n\n- 块\n", "tine");
		expect(merged.header).toBe("tags:: a, b\n");
	});

	it("writes an empty value as a bare property line", () => {
		const merged = mergeProperties("", "status::\n\n- 块\n", "tine");
		expect(merged.header).toBe("status::\n");
	});

	it("keeps the journal-sections marker a preamble line", () => {
		const merged = mergeProperties("", "tine.journal-sections:: true\n\n- 块\n", "tine");
		expect(merged.header).toBe("tine.journal-sections:: true\n");
	});

	it("round-trips a page that is already a preamble", () => {
		const merged = mergeProperties("", "title:: 探针\nstatus:: draft\n\n- 块\n", "tine");
		expect(merged.header).toBe("title:: 探针\nstatus:: draft\n");
		expect(merged.body).toBe("- 块\n");
	});

	it("drops keys a preamble cannot express when converting a YAML header", () => {
		const withHidden = header(["cover:", "  image: photo.png", "note: kept # comment", "title: 探针"].join("\n"));
		const merged = mergeProperties(withHidden, "title:: 探针\n\n- 块\n", "tine");
		expect(merged.header).toBe("title:: 探针\n");
	});

	it("drops the block when every property is deleted", () => {
		const merged = mergeProperties(raw, "\n- 块\n", "tine");
		expect(merged.header).toBe("");
		expect(merged.body).toBe("- 块\n");
	});
});

describe("normalizePagePropertyFormat", () => {
	it("keeps the Obsidian format unless Tine is asked for explicitly", () => {
		expect(normalizePagePropertyFormat("tine")).toBe("tine");
		expect(normalizePagePropertyFormat("obsidian")).toBe("obsidian");
		expect(normalizePagePropertyFormat(undefined)).toBe("obsidian");
		expect(normalizePagePropertyFormat("yaml")).toBe("obsidian");
	});
});
