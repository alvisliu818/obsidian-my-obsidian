import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, sanitizeSettings } from "../src/settings";

describe("sanitizeSettings", () => {
	it("returns all defaults for null", () => {
		expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
	});

	it("restores summaryRatio when old settings omit it", () => {
		const settings = sanitizeSettings({ engine: "edge", edgeVoice: "zh-CN-YunxiNeural" });
		expect(settings.summaryRatio).toBe(20);
	});

	it("keeps supported summary ratios", () => {
		expect(sanitizeSettings({ summaryRatio: 30 }).summaryRatio).toBe(30);
	});

	it("falls back for unsupported summary ratios", () => {
		expect(sanitizeSettings({ summaryRatio: 33 }).summaryRatio).toBe(20);
	});

	it("clamps rate and volume", () => {
		const settings = sanitizeSettings({ rate: 9, volume: -1 });
		expect(settings.rate).toBe(2);
		expect(settings.volume).toBe(0);
	});
});