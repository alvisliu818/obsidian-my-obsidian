import { describe, expect, it } from "vitest";
import {
	DEFAULT_BETTER_MANAGER_SETTINGS,
	countByGroup,
	countByTag,
	filterPlugins,
	sanitizeSettings,
	slugify,
	type BetterManagerPluginView,
} from "../src/store";

function plugin(patch: Partial<BetterManagerPluginView> = {}): BetterManagerPluginView {
	return {
		id: "demo",
		name: "Demo",
		alias: "",
		description: "",
		author: "",
		version: "1.0.0",
		isDesktopOnly: false,
		enabled: true,
		running: true,
		group: "",
		tags: [],
		note: "",
		...patch,
	};
}

describe("better-manager store", () => {
	it("sanitizes corrupt settings and drops empty records", () => {
		const settings = sanitizeSettings({
			groups: [{ id: "g1", name: "编辑" }, { id: "g1", name: "重复" }],
			tags: [{ id: "t1", name: "核心" }],
			records: {
				a: { group: "missing", tags: ["t1", "missing"], alias: "A" },
				b: {},
				c: { alias: "  C  " },
			},
			confirmBatch: false,
		});
		expect(settings.groups).toHaveLength(1);
		expect(settings.records.a.group).toBe("");
		expect(settings.records.a.tags).toEqual(["t1"]);
		expect(settings.records.b).toBeUndefined();
		expect(settings.records.c?.alias).toBe("C");
		expect(settings.confirmBatch).toBe(false);
		expect(settings.showDescriptions).toBe(true);
	});

	it("filters by status, group, tag and free text", () => {
		const rows = [
			plugin({ id: "a", name: "Alpha", group: "g1", tags: ["t1"] }),
			plugin({ id: "b", name: "Beta", enabled: false, note: "旧同步" }),
			plugin({ id: "c", alias: "中文名", group: "g2" }),
		];
		expect(filterPlugins(rows, { query: "", status: "all", group: null, tag: null })).toHaveLength(3);
		expect(filterPlugins(rows, { query: "", status: "enabled", group: null, tag: null })).toHaveLength(2);
		expect(filterPlugins(rows, { query: "", status: "all", group: "g1", tag: null })).toHaveLength(1);
		expect(filterPlugins(rows, { query: "", status: "all", group: null, tag: "t1" })).toHaveLength(1);
		expect(filterPlugins(rows, { query: "同步", status: "all", group: null, tag: null })).toHaveLength(1);
		expect(filterPlugins(rows, { query: "中文", status: "all", group: null, tag: null })).toHaveLength(1);
	});

	it("counts groups and tags", () => {
		const rows = [
			plugin({ group: "g1", tags: ["t1", "t2"] }),
			plugin({ group: "g1", tags: ["t1"] }),
			plugin({ group: "" }),
		];
		expect(countByGroup(rows).get("g1")).toBe(2);
		expect(countByGroup(rows).get("")).toBe(1);
		expect(countByTag(rows).get("t1")).toBe(2);
		expect(countByTag(rows).get("t2")).toBe(1);
	});

	it("slugifies names without dropping Chinese", () => {
		expect(slugify(" 核心 插件 ")).toBe("核心-插件");
		expect(slugify("A/B c")).toBe("a-b-c");
		expect(slugify("***")).toBe("");
	});

	it("has stable defaults", () => {
		expect(DEFAULT_BETTER_MANAGER_SETTINGS.confirmBatch).toBe(true);
		expect(DEFAULT_BETTER_MANAGER_SETTINGS.records).toEqual({});
	});
});
