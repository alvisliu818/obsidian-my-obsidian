import { describe, expect, it } from "vitest";
import {
	editorChoiceFromPageText,
	editorChoiceFromProps,
	editorChoiceOf,
	inFolders,
	normalizeFolders,
	shouldOpenInTine,
} from "../src/routing";

describe("editorChoiceOf", () => {
	it("normalizes known values", () => {
		expect(editorChoiceOf(" Tine ")).toBe("tine");
		expect(editorChoiceOf("LOGSEQ")).toBe("logseq");
		expect(editorChoiceOf("native")).toBe("native");
	});
	it("ignores everything else", () => {
		expect(editorChoiceOf("true")).toBeNull();
		expect(editorChoiceOf("")).toBeNull();
		expect(editorChoiceOf(undefined)).toBeNull();
		expect(editorChoiceOf(null)).toBeNull();
	});
	it("takes the first entry of a list value", () => {
		expect(editorChoiceOf(["tine", "native"])).toBe("tine");
		expect(editorChoiceOf([])).toBeNull();
	});
});

describe("editorChoiceFromProps", () => {
	it("matches the key case-insensitively", () => {
		expect(editorChoiceFromProps({ Editor: "tine" })).toBe("tine");
		expect(editorChoiceFromProps({ EDITOR: " Native " })).toBe("native");
	});
	it("is null for missing or unrelated properties", () => {
		expect(editorChoiceFromProps(undefined)).toBeNull();
		expect(editorChoiceFromProps({})).toBeNull();
		expect(editorChoiceFromProps({ type: "tine" })).toBeNull();
	});
});

describe("editorChoiceFromPageText", () => {
	it("reads the leading property block", () => {
		expect(editorChoiceFromPageText("editor:: tine\n\ntitle:: Note\n")).toBe("tine");
		expect(editorChoiceFromPageText("title:: Note\neditor:: LOGSEQ\n\nbody\n")).toBe("logseq");
	});
	it("stops at the first blank line or body line", () => {
		expect(editorChoiceFromPageText("\n\neditor:: tine\n\nbody")).toBe("tine");
		expect(editorChoiceFromPageText("\n\n# Heading\neditor:: tine\n")).toBeNull();
		expect(editorChoiceFromPageText("- bullet\neditor:: tine\n")).toBeNull();
	});
	it("ignores YAML frontmatter (the metadata cache owns that)", () => {
		expect(editorChoiceFromPageText("---\neditor: tine\n---\nbody\n")).toBeNull();
	});
	it("is null without the property", () => {
		expect(editorChoiceFromPageText("")).toBeNull();
		expect(editorChoiceFromPageText("title:: Note\n\nbody\n")).toBeNull();
	});
});

describe("folders", () => {
	it("normalizes lines, commas and slashes", () => {
		expect(normalizeFolders(" 20-Diary \n/40-Booknote/, 20-Diary\n\n")).toEqual([
			"20-Diary",
			"40-Booknote",
		]);
		expect(normalizeFolders(undefined)).toEqual([]);
	});
	it("matches nested paths only", () => {
		expect(inFolders("20-Diary/2026-12-07.md", ["20-Diary"])).toBe(true);
		expect(inFolders("20-Diary.md", ["20-Diary"])).toBe(false);
		expect(inFolders("00-Tips/20-Diary/a.md", ["20-Diary"])).toBe(false);
	});
});

describe("shouldOpenInTine", () => {
	it("lets the page property win in both directions", () => {
		expect(shouldOpenInTine("tine", [], "00-Tips/a.md")).toBe(true);
		expect(shouldOpenInTine("native", ["20-Diary"], "20-Diary/a.md")).toBe(false);
		expect(shouldOpenInTine("logseq", ["20-Diary"], "20-Diary/a.md")).toBe(false);
	});
	it("falls back to the folder list", () => {
		expect(shouldOpenInTine(null, ["20-Diary"], "20-Diary/a.md")).toBe(true);
		expect(shouldOpenInTine(null, [], "20-Diary/a.md")).toBe(false);
	});
});
