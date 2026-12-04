import { describe, expect, it } from "vitest";
import { isExpired, parseManifest, parseStamp, sourceLabel, summarizeManifest } from "../src/trashModel";

describe("回收站清单", () => {
	it("解析并统计 moves / created", () => {
		const m = parseManifest({
			at: "2026-12-04T07:30:12.000Z",
			moves: [{ from: "a.md", to: "_trash/x/files/a.md" }],
			created: ["b.md"],
		});
		expect(m).not.toBeNull();
		const s = summarizeManifest(m);
		expect(s.moves).toBe(1);
		expect(s.created).toBe(1);
		expect(s.at).toBe(Date.parse("2026-12-04T07:30:12.000Z"));
	});

	it("坏清单不会抛错，坏条目被过滤", () => {
		expect(parseManifest(null)).toBeNull();
		const m = parseManifest({ moves: [{ from: "a" }, { from: "b", to: "c" }], created: ["", 3, "d"] });
		expect(m?.moves).toEqual([{ from: "b", to: "c" }]);
		expect(m?.created).toEqual(["d"]);
	});
});

describe("目录名与过期", () => {
	it("解析毫秒时间戳目录名", () => {
		const at = parseStamp("2026-12-04T15-30-12-123");
		expect(at).not.toBeNull();
		expect(new Date(at as number).getMilliseconds()).toBe(123);
		expect(parseStamp("not-a-stamp")).toBeNull();
	});

	it("按保留天数判断过期", () => {
		const now = Date.parse("2026-12-04T12:00:00+08:00");
		expect(isExpired(now - 31 * 86400_000, 30, now)).toBe(true);
		expect(isExpired(now - 29 * 86400_000, 30, now)).toBe(false);
		expect(isExpired(0, 30, now)).toBe(false);
	});

	it("来源标签", () => {
		expect(sourceLabel("vault-lint")).toBe("巡检修复");
		expect(sourceLabel("time-machine")).toBe("冲突合并");
		expect(sourceLabel("plugin-data")).toBe("孤儿数据");
	});
});
