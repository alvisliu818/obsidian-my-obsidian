import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/module-groups.test.ts"],
	},
});
