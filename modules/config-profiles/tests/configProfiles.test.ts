import { describe, expect, it } from "vitest";
import {
	CONFIG_PROFILE_KIND,
	emptyProfile,
	isConfigProfileFile,
	profileFileName,
	sanitizeProfileName,
	summarizeProfile,
} from "../../shared/configProfiles";

describe("config profile helpers", () => {
	it("sanitizes names for file names", () => {
		expect(sanitizeProfileName(" 写作/同步:*? ")).toBe("写作-同步---");
		expect(sanitizeProfileName("../..")).toBe("-..");
		expect(profileFileName("写作")).toBe("写作.json");
	});

	it("validates profile files", () => {
		const profile = emptyProfile("测试");
		expect(isConfigProfileFile(profile)).toBe(true);
		expect(isConfigProfileFile({ kind: CONFIG_PROFILE_KIND, host: {}, modules: {} })).toBe(true);
		expect(
			isConfigProfileFile({ kind: "other", host: {}, modules: {} }),
		).toBe(false);
		expect(
			isConfigProfileFile({ kind: CONFIG_PROFILE_KIND, host: [], modules: {} }),
		).toBe(false);
		expect(
			isConfigProfileFile({
				kind: CONFIG_PROFILE_KIND,
				host: {},
				modules: { a: { enabled: "yes" } },
			}),
		).toBe(false);
	});

	it("summarizes a profile", () => {
		const profile = emptyProfile("测试");
		profile.modules = {
			a: { enabled: true, data: {} },
			b: { enabled: false, data: {} },
		};
		const summary = summarizeProfile(profile, 1234, true, "fallback");
		expect(summary).toMatchObject({
			name: "测试",
			modules: 2,
			enabled: 1,
			bytes: 1234,
			active: true,
		});
		expect(summarizeProfile({ kind: "bad" }, 1, false, "x")).toBeNull();
	});
});
