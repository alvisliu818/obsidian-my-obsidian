import { describe, expect, it } from "vitest";
import { activeItems, groupByKind, pruneIgnored, type TriageItem } from "../src/items";

const item = (key: string, kind: TriageItem["kind"]): TriageItem => ({
	key,
	kind,
	title: key,
	detail: "",
	module: "test",
});

describe("pruneIgnored", () => {
	it("保留未到期、丢掉过期与非数字", () => {
		const now = 1_000_000;
		const out = pruneIgnored({ a: now + 1, b: now - 1, c: Number.NaN }, now);
		expect(Object.keys(out)).toEqual(["a"]);
	});
});

describe("activeItems", () => {
	it("过滤忽略中的条目", () => {
		const now = 1_000_000;
		const items = [item("a", "lint"), item("b", "conflict")];
		expect(activeItems(items, { a: now + 10 }, now).map((i) => i.key)).toEqual(["b"]);
	});
	it("按 失败→慢→冲突→库问题 排序", () => {
		const now = 1_000_000;
		const items = [item("d", "lint"), item("c", "conflict"), item("b", "slow"), item("a", "module")];
		expect(activeItems(items, {}, now).map((i) => i.kind)).toEqual(["module", "slow", "conflict", "lint"]);
	});
});

describe("groupByKind", () => {
	it("空组不输出，顺序固定", () => {
		const groups = groupByKind([item("a", "lint"), item("b", "module")]);
		expect(groups.map((g) => g.kind)).toEqual(["module", "lint"]);
	});
});
