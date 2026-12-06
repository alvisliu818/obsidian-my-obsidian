import { describe, expect, it } from "vitest";

import { firstNonEmptyString } from "../src/utils/displayName";

describe("firstNonEmptyString", () => {
	it("忽略空字符串与纯空白", () => {
		expect(firstNonEmptyString("")).toBeNull();
		expect(firstNonEmptyString("   ")).toBeNull();
		expect(firstNonEmptyString(null)).toBeNull();
		expect(firstNonEmptyString(undefined)).toBeNull();
	});

	it("返回去除首尾空白的字符串", () => {
		expect(firstNonEmptyString("  Booknote  ")).toBe("Booknote");
	});

	it("从 aliases 数组中跳过空值取第一个有效别名", () => {
		expect(firstNonEmptyString(["", "  ", "Booknote"])).toBe("Booknote");
		expect(firstNonEmptyString([null, 42, "Alias"])).toBe("Alias");
	});

	it("空数组与全是空值的数组返回 null", () => {
		expect(firstNonEmptyString([])).toBeNull();
		expect(firstNonEmptyString(["", "  "])).toBeNull();
	});
});
