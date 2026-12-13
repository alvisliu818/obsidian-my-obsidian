import { describe, expect, it } from "vitest";
import { decodeYamlKeyAlias } from "./yamlKeyAlias";

describe("decodeYamlKeyAlias", () => {
	it("decodes UTF-8 YAML keys", () => {
		expect(decodeYamlKeyAlias("__yaml_key__613a62")).toBe("a:b");
		expect(decodeYamlKeyAlias("__yaml_key__6d79206b6579")).toBe("my key");
		expect(decodeYamlKeyAlias("__yaml_key__e4b8ade69687")).toBe("中文");
	});

	it("leaves ordinary keys alone", () => {
		expect(decodeYamlKeyAlias("tags")).toBeNull();
		expect(decodeYamlKeyAlias("__yaml_key__")).toBeNull();
		expect(decodeYamlKeyAlias("__yaml_key__zz")).toBeNull();
	});
});
