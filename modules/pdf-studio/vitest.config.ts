import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: [{ find: /^obsidian$/, replacement: path.resolve(__dirname, "obsidian-stub.js") }],
	},
	test: {
		include: ["tests/**/*.test.ts"],
		environment: "node",
	},
});
