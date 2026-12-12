import { describe, expect, it } from "vitest";
import {
	addArrayItem,
	addObjectChild,
	deleteAtPath,
	formatValueSummary,
	getAtPath,
	moveArrayItem,
	parseLiteral,
	parseNestedProperty,
	parseScalarInput,
	serializeNestedProperty,
	setAtPath,
} from "../src";

const cover = "cover:\n  image: photo.png\n  tags:\n    - a\n    - b\n  meta:\n    width: 1200\n    height: 800";

describe("parseNestedProperty", () => {
	it("parses nested objects and arrays", () => {
		const parsed = parseNestedProperty(cover, "cover");
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.value).toEqual({
			image: "photo.png",
			tags: ["a", "b"],
			meta: { width: 1200, height: 800 },
		});
		expect(parsed.root.children.map((node) => node.key)).toEqual(["image", "tags", "meta"]);
		expect(parsed.root.children[2]?.children[0]?.path).toEqual(["meta", "width"]);
	});

	it("finds a key case-insensitively", () => {
		const parsed = parseNestedProperty("Cover:\n  image: a.png", "cover");
		expect(parsed.ok).toBe(true);
		if (parsed.ok) expect(parsed.key).toBe("Cover");
	});

	it("reports invalid YAML and scalar values", () => {
		expect(parseNestedProperty("cover: [", "cover").ok).toBe(false);
		expect(parseNestedProperty("cover: plain", "cover").ok).toBe(false);
		expect(parseNestedProperty("other:\n  a: 1", "cover").ok).toBe(false);
	});
});

describe("serializeNestedProperty", () => {
	it("round-trips objects, arrays and nested objects", () => {
		const parsed = parseNestedProperty(cover, "cover");
		if (!parsed.ok) throw new Error(parsed.error);
		const again = parseNestedProperty(serializeNestedProperty("cover", parsed.value), "cover");
		expect(again.ok).toBe(true);
		if (again.ok) expect(again.value).toEqual(parsed.value);
	});

	it("quotes keys and strings that would otherwise change meaning", () => {
		const text = serializeNestedProperty("my key", {
			"a:b": true,
			plain: "true",
			date: "2026-12-12",
			empty: "",
			multiline: "a\nb",
		});
		expect(text).toContain('"my key":');
		expect(text).toContain('"a:b": true');
		expect(text).toContain('plain: "true"');
		expect(text).toContain('date: "2026-12-12"');
		expect(text).toContain('empty: ""');
		const parsed = parseNestedProperty(text, "my key");
		expect(parsed.ok).toBe(true);
		if (parsed.ok) expect(parsed.value).toEqual({
			"a:b": true,
			plain: "true",
			date: "2026-12-12",
			empty: "",
			multiline: "a\nb",
		});
	});

	it("writes empty containers", () => {
		expect(serializeNestedProperty("a", {})).toBe("a: {}");
		expect(serializeNestedProperty("a", [])).toBe("a: []");
	});

	it("keeps YAML dates as dates instead of empty objects", () => {
		const parsed = parseNestedProperty("cover:\n  published: 2026-12-12", "cover");
		if (!parsed.ok) throw new Error(parsed.error);
		expect((parsed.value as Record<string, unknown>).published).toBeInstanceOf(Date);
		const text = serializeNestedProperty("cover", parsed.value);
		expect(text).toContain("published: 2026-12-12");
		expect(text).not.toContain("published: {}");
	});
});

describe("path edits", () => {
	const value = { meta: { width: 1200 }, tags: ["a", "b"] };

	it("reads and replaces a nested leaf without mutating the source", () => {
		expect(getAtPath(value, ["meta", "width"])).toBe(1200);
		const next = setAtPath(value, ["meta", "width"], 1600);
		expect(getAtPath(next, ["meta", "width"])).toBe(1600);
		expect(getAtPath(value, ["meta", "width"])).toBe(1200);
	});

	it("deletes object keys and array items", () => {
		const withoutWidth = deleteAtPath(value, ["meta", "width"]) as typeof value;
		expect(withoutWidth.meta).toEqual({});
		const withoutFirst = deleteAtPath(value, ["tags", 0]) as typeof value;
		expect(withoutFirst.tags).toEqual(["b"]);
	});

	it("adds object children and array items", () => {
		const withAuthor = addObjectChild(value, ["meta"], "author", "alice") as typeof value;
		expect(withAuthor.meta).toEqual({ width: 1200, author: "alice" });
		const withTag = addArrayItem(value, ["tags"], "c") as typeof value;
		expect(withTag.tags).toEqual(["a", "b", "c"]);
	});

	it("moves array items and refuses out-of-range moves", () => {
		const moved = moveArrayItem(value, ["tags"], 0, 1) as typeof value;
		expect(moved.tags).toEqual(["b", "a"]);
		expect(moveArrayItem(value, ["tags"], 0, -1)).toBe(value);
	});
});

describe("scalar helpers", () => {
	it("keeps a leaf's type while editing", () => {
		expect(parseScalarInput("12.5", "number")).toBe(12.5);
		expect(parseScalarInput("true", "string")).toBe("true");
		expect(parseScalarInput("false", "boolean")).toBe(false);
		expect(parseScalarInput("", "null")).toBe(null);
	});

	it("parses literals for newly added values", () => {
		expect(parseLiteral("42")).toBe(42);
		expect(parseLiteral("true")).toBe(true);
		expect(parseLiteral("null")).toBe(null);
		expect(parseLiteral("{}")).toEqual({});
		expect(parseLiteral("[]")).toEqual([]);
		expect(parseLiteral('"quoted"')).toBe("quoted");
		expect(parseLiteral("hello")).toBe("hello");
	});

	it("summarizes one line", () => {
		expect(formatValueSummary({ a: 1, b: "x" })).toBe("{ a: 1, b: x }");
		expect(formatValueSummary([{ a: 1 }, "x"])).toBe("[ { ... }, x ]");
	});
});
