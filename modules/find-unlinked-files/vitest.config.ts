import { defineConfig } from 'vitest/config';

// 本模块的单测只覆盖 unreferencedCore.ts（不 import obsidian），因此不需要
// virtual-tree 那套 obsidian/electron/monaco alias；扫描器与视图由 e2e 探针
// 在真实 Obsidian 里验证。
export default defineConfig({
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', 'tests/e2e/**'],
  },
});
