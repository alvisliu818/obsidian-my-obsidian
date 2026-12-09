import { describe, expect, it } from "vitest";
import {
	formatShortcutInput,
	normalizeShortcutBinding,
	normalizeShortcutCatalog,
	normalizeShortcutOverrides,
	parseShortcutInput,
} from "../src/shortcutCatalog";

describe("normalizeShortcutOverrides", () => {
	it("keeps string and alternative-array values", () => {
		expect(normalizeShortcutOverrides({
			"ui/toggle-wide-mode": "mod+shift+w",
			"editor/undo": ["mod+z", " t w "],
			empty: "",
			blank: [],
			bad: 42,
		})).toEqual({
			"ui/toggle-wide-mode": "mod+shift+w",
			"editor/undo": ["mod+z", "t w"],
		});
	});

	it("preserves the explicit unbound sentinel", () => {
		expect(normalizeShortcutOverrides({ a: "false" })).toEqual({ a: "false" });
	});

	it("returns an empty object for junk", () => {
		expect(normalizeShortcutOverrides(null)).toEqual({});
		expect(normalizeShortcutOverrides([])).toEqual({});
		expect(normalizeShortcutOverrides("x")).toEqual({});
	});
});

describe("shortcut input", () => {
	it("splits alternatives on commas but keeps sequence spaces", () => {
		expect(parseShortcutInput("t w, mod+shift+p")).toEqual(["t w", "mod+shift+p"]);
		expect(parseShortcutInput(" t w ")).toBe("t w");
		expect(parseShortcutInput("")).toBe("false");
		expect(parseShortcutInput(" , ")).toBe("false");
	});

	it("round-trips the editable form", () => {
		expect(formatShortcutInput("false")).toBe("");
		expect(formatShortcutInput(undefined)).toBe("");
		expect(formatShortcutInput(["t w", "mod+k"])).toBe("t w, mod+k");
	});
});

describe("normalizeShortcutCatalog", () => {
	it("drops rows without an id, label or usable binding", () => {
		expect(normalizeShortcutCatalog([
			{ id: "a", label: "A", binding: "k", effective: "k", scope: "global" },
			{ id: "", label: "B", binding: "k", effective: "k" },
			{ id: "c", label: "C", binding: "k", effective: [] },
		])).toEqual([{
			id: "a", label: "A", english: undefined, binding: "k",
			alias: undefined, effective: "k", overridden: false, scope: "global",
		}]);
	});

	it("falls back to global for an unknown scope", () => {
		const [row] = normalizeShortcutCatalog([
			{ id: "a", label: "A", binding: "", effective: "false", scope: "wat", overridden: true },
		]);
		expect(row.scope).toBe("global");
		expect(row.overridden).toBe(true);
	});
});

describe("normalizeShortcutBinding", () => {
	it("collapses one-element arrays and rejects blanks", () => {
		expect(normalizeShortcutBinding([" k "])).toBe("k");
		expect(normalizeShortcutBinding(["", " "])).toBeNull();
		expect(normalizeShortcutBinding(null)).toBeNull();
	});
});
