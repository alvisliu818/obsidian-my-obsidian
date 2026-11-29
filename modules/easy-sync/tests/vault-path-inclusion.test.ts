/**
 * 「同步到 OneDrive」菜单背后配置补丁的纯逻辑测试。
 */
import { describe, expect, it } from "vitest";

import {
  buildVaultPathInclusionPatch,
  isVaultPathInSyncScope,
  normalizeVaultPathForSyncApi,
  type VaultPathScopeSettings,
} from "../src/sync/vault-path-inclusion";

const base: VaultPathScopeSettings = {
  excludedFolders: [],
  pathBlacklist: [],
  pathWhitelist: [],
  pathScopeExceptions: [],
};

describe("normalizeVaultPathForSyncApi", () => {
  it("反斜杠、重复斜杠与首尾斜杠都被归一化", () => {
    expect(normalizeVaultPathForSyncApi("  /项目\\子\\\\a.md/  "))
      .toBe("项目/子/a.md");
  });
});

describe("isVaultPathInSyncScope", () => {
  it("无范围规则时一律在范围内", () => {
    expect(isVaultPathInSyncScope("项目/a.md", base)).toBe(true);
  });

  it("排除文件夹、黑名单、非空白名单各自生效", () => {
    expect(isVaultPathInSyncScope("项目/a.md", {
      ...base,
      excludedFolders: ["项目"],
    })).toBe(false);
    expect(isVaultPathInSyncScope("项目/a.md", {
      ...base,
      pathBlacklist: ["/\\.md$/i"],
    })).toBe(false);
    expect(isVaultPathInSyncScope("项目/a.md", {
      ...base,
      pathWhitelist: ["其他"],
    })).toBe(false);
  });

  it("范围白名单例外命中即放行，压过上述所有范围规则", () => {
    const settings: VaultPathScopeSettings = {
      excludedFolders: ["项目"],
      pathBlacklist: ["项目/a.md", "/\\.md$/i"],
      pathWhitelist: ["其他"],
      pathScopeExceptions: ["项目/a.md"],
    };
    expect(isVaultPathInSyncScope("项目/a.md", settings)).toBe(true);
    expect(isVaultPathInSyncScope("项目/b.md", settings)).toBe(false);
  });
});

describe("buildVaultPathInclusionPatch", () => {
  it("只补一条精确路径到范围白名单例外，不改动原有排除规则", () => {
    const patch = buildVaultPathInclusionPatch("项目/a.md", {
      ...base,
      excludedFolders: ["项目"],
      pathBlacklist: ["/\\.md$/i"],
      pathWhitelist: ["其他"],
    });
    expect(patch).toEqual({ pathScopeExceptions: ["项目/a.md"] });
  });

  it("已命中例外时幂等，不重复添加", () => {
    const patch = buildVaultPathInclusionPatch("项目/a.md", {
      ...base,
      pathScopeExceptions: ["项目"],
    });
    expect(patch).toEqual({ pathScopeExceptions: ["项目"] });
  });

  it("正则例外也能命中并避免重复", () => {
    const patch = buildVaultPathInclusionPatch("项目/a.md", {
      ...base,
      pathScopeExceptions: ["/\\.md$/i"],
    });
    expect(patch).toEqual({ pathScopeExceptions: ["/\\.md$/i"] });
  });
});
