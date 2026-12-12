import { describe, expect, it } from "vitest";
import {
	headerToPreamble,
	mergeProperties,
	normalizePagePropertyFormat,
	pageTextForTine,
	splitFrontmatter,
	splitPreamble,
	validateRawEntry,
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

	it("shows complex values as raw YAML fragments", () => {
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
		const shown = headerToPreamble(raw);
		expect(shown).toContain('cover:: {"yaml":');
		expect(shown).toContain('body:: {"yaml":');
		expect(shown).toContain('note:: {"yaml":');
		expect(shown).not.toContain("tine.col-widths");
		expect(shown).toContain("title:: visible");
		expect(mergeProperties(raw, pageTextForTine(raw, "- 块\n")).header).toBe(raw);
	});

	it("treats a block list of maps as a raw fragment, not a scalar list", () => {
		const raw = header(["authors:", "  - name: alvis", "    role: owner", "tags:", "  - alpha"].join("\n"));
		const shown = headerToPreamble(raw);
		expect(shown).toContain('authors:: {"yaml":');
		expect(shown).toContain("tags:: alpha");
		expect(mergeProperties(raw, pageTextForTine(raw, "- 块\n")).header).toBe(raw);
	});

	it("is empty for a note without frontmatter", () => {
		expect(headerToPreamble("")).toBe("");
	});

	it("gives colon and space keys a reversible alias", () => {
		const raw = header(['"a:b": colon-key', '"my key": spaced'].join("\n"));
		const shown = headerToPreamble(raw);
		expect(shown).toContain('__yaml_key__613a62:: {"yaml":"\\"a:b\\": colon-key"}');
		expect(shown).toContain('__yaml_key__6d79206b6579:: {"yaml":"\\"my key\\": spaced"}');
		expect(mergeProperties(raw, pageTextForTine(raw, "- 块\n")).header).toBe(raw);
	});

	it("edits an aliased key through its raw YAML fragment", () => {
		const raw = header(['"a:b": colon-key', '"my key": spaced'].join("\n"));
		const preamble = headerToPreamble(raw).replace("colon-key", "colon2");
		const merged = mergeProperties(raw, `${preamble}\n\n- 块\n`).header;
		expect(merged).toContain('"a:b": colon2');
		expect(merged).toContain('"my key": spaced');
	});

	it("aliases a real key that already looks like an alias", () => {
		const raw = header(['__yaml_key__613a62: literal', '"a:b": colon-key'].join("\n"));
		const shown = headerToPreamble(raw);
		expect(shown).toContain('__yaml_key__5f5f79616d6c5f6b65795f5f363133613632::');
		expect(mergeProperties(raw, pageTextForTine(raw, "- 块\n")).header).toBe(raw);
	});

	it("aliases plain colon and single-quoted keys without touching them", () => {
		const raw = header(["a:b: plain-colon", "'single key': quoted"].join("\n"));
		const shown = headerToPreamble(raw);
		expect(shown).toContain("__yaml_key__613a62::");
		expect(shown).toContain("__yaml_key__73696e676c65206b6579::");
		expect(mergeProperties(raw, pageTextForTine(raw, "- 块\n")).header).toBe(raw);
	});
});

describe("pageTextForTine", () => {
	it("puts the preamble above a blank line", () => {
		const raw = header("title: 探针\nstatus: draft");
		expect(pageTextForTine(raw, "- 第一块\n")).toBe("title:: 探针\nstatus:: draft\n\n- 第一块\n");
	});

	it("still shows a complex header as a raw property row", () => {
		const raw = header("cover:\n  image: photo.png");
		expect(pageTextForTine(raw, "- 块\n")).toContain('cover:: {"yaml":');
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

	describe("with an open-page baseline", () => {
		const disk = header("title: 外部改过\nstatus: draft\nrating: 5\ntags: [alpha, beta]");
		const untouched = pageTextForTine(raw, body);

		it("keeps an external frontmatter change when Tine only edited the body", () => {
			const merged = mergeProperties(disk, `${untouched.split("\n\n")[0]}\n\n- 第一块 EDIT\n`, "obsidian", raw);
			expect(merged.header).toBe(disk);
			expect(merged.body).toBe("- 第一块 EDIT\n");
		});

		it("lets Tine win when both sides changed the same key", () => {
			const saved = pageTextForTine(raw, body).replace("title:: 探针", "title:: Tine 改");
			const merged = mergeProperties(disk, saved, "obsidian", raw);
			expect(merged.header).toContain("title: Tine 改");
		});

		it("keeps a property added externally after Tine opened the page", () => {
			const added = header("title: 探针\nstatus: draft\nrating: 5\ntags: [alpha, beta]\nowner: alvis");
			const merged = mergeProperties(added, untouched, "obsidian", raw);
			expect(merged.header).toContain("owner: alvis");
		});

		it("does not revive a property deleted externally", () => {
			const removed = header("title: 探针\nrating: 5\ntags: [alpha, beta]");
			const merged = mergeProperties(removed, untouched, "obsidian", raw);
			expect(merged.header).not.toContain("status:");
		});

		it("still applies a property deleted in Tine", () => {
			const saved = pageTextForTine(raw, body).replace("status:: draft\n", "");
			const merged = mergeProperties(disk, saved, "obsidian", raw);
			expect(merged.header).toContain("title: 外部改过");
			expect(merged.header).not.toContain("status:");
		});

		it("appends a property added in Tine while keeping external edits", () => {
			const saved = `${pageTextForTine(raw, body).split("\n\n")[0]}\nowner:: tine\n\n- 块\n`;
			const merged = mergeProperties(disk, saved, "obsidian", raw);
			expect(merged.header).toContain("title: 外部改过");
			expect(merged.header).toContain("owner: tine");
		});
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

	it("keeps complex keys visible, so deleting them in Tine deletes them on disk", () => {
		const withComplex = header(
			["cover:", "  image: photo.png", "note: kept # comment", "title: 探针"].join("\n"),
		);
		const merged = mergeProperties(withComplex, "title:: 改过\n\n- x\n");
		expect(merged.header).toBe(header("title: 改过"));
	});

	it("writes an edited raw fragment back as YAML", () => {
		const withComplex = header(["cover:", "  image: photo.png", "title: 探针"].join("\n"));
		const shown = headerToPreamble(withComplex).replace("photo.png", "new.png");
		const merged = mergeProperties(withComplex, `${shown}\n\n- x\n`);
		expect(merged.header).toBe(header(["cover:", "  image: new.png", "title: 探针"].join("\n")));
	});

	it("does not duplicate raw fragments on repeated saves", () => {
		const withComplex = header(
			["title: 探针", "cover:", "  image: photo.png", "note: kept # comment"].join("\n"),
		);
		const shown = pageTextForTine(withComplex, body);
		const once = mergeProperties(withComplex, shown);
		const twice = mergeProperties(once.header + once.body, shown);
		expect(twice.header).toBe(withComplex);
		expect(twice.header.match(/^cover:/gm)?.length).toBe(1);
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

describe("frontmatter edge cases", () => {
	it("recognizes an empty header and still writes keys into it", () => {
		const raw = "---\n---\n\nbody\n";
		expect(splitFrontmatter(raw).yaml).toBe("");
		const merged = mergeProperties(raw, "title:: T\n\nbody\n");
		expect(merged.header).toBe("---\ntitle: T\n---\n");
		expect(merged.body).toBe("body\n");
	});

	it("keeps an untouched empty header", () => {
		const raw = "---\n---\n\nbody\n";
		const merged = mergeProperties(raw, "\nbody\n");
		expect(merged.header).toBe(raw.slice(0, "---\n---\n".length));
	});

	it("accepts a BOM and a CRLF header", () => {
		expect(splitFrontmatter("\uFEFF---\ntitle: T\n---\nbody").yaml).toBe("title: T");
		const raw = "---\r\ntitle: old\r\n---\r\nbody\r\n";
		expect(splitFrontmatter(raw).newline).toBe("\r\n");
		expect(mergeProperties(raw, "title:: new\n\nbody\n").header).toBe("---\r\ntitle: new\r\n---\r\n");
	});
});

describe("list values with commas", () => {
	it("quotes a comma item in Tine and parses it back", () => {
		const raw = header('aliases: ["a,b", c]');
		const shown = headerToPreamble(raw);
		expect(shown).toBe('aliases:: "a,b", c');
		expect(mergeProperties(raw, `${shown}\n\nbody`).header).toBe(raw);
	});

	it("accepts a newly typed comma item", () => {
		const merged = mergeProperties(header("aliases: [a]"), 'aliases:: a, "b,c"\n\nbody');
		expect(merged.header).toBe(header('aliases: [a, "b,c"]'));
	});
});

describe("validateRawEntry", () => {
	it("accepts a nested fragment and a block list", () => {
		expect(validateRawEntry("cover", "cover:\n  image: photo.png")).toBeNull();
		expect(validateRawEntry("cover", "cover:\n- photo.png")).toBeNull();
		expect(validateRawEntry("cover", "cover: photo.png")).toBeNull();
	});

	it("rejects an empty draft, a changed key, tab indentation and lost indentation", () => {
		expect(validateRawEntry("cover", "")).toContain("第一行");
		expect(validateRawEntry("cover", "other: x")).toContain("cover");
		expect(validateRawEntry("cover", "cover:\n\timage: x")).toContain("Tab");
		expect(validateRawEntry("cover", "cover:\nimage: x")).toContain("缩进");
	});
});
