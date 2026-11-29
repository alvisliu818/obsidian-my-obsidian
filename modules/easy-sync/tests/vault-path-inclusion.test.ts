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
    expect(isVaultPathInSyncScope("项目/a.md", {
      ...base,
      pathWhitelist: ["项目"],
    })).toBe(true);
  });
});

describe("buildVaultPathInclusionPatch", () => {
  it("移除命中路径的祖先排除文件夹，但保留无关条目", () => {
    const patch = buildVaultPathInclusionPatch("项目/子/a.md", {
      ...base,
      excludedFolders: ["项目", "私人"],
    });
    expect(patch.excludedFolders).toEqual(["私人"]);
    expect(patch.pathBlacklist).toEqual([]);
  });

  it("移除命中路径的纯文本与正则黑名单条目", () => {
    const patch = buildVaultPathInclusionPatch("项目/a.md", {
      ...base,
      pathBlacklist: ["项目/a.md", "/\\.md$/i", "其他"],
    });
    expect(patch.pathBlacklist).toEqual(["其他"]);
  });

  it("白名单非空且未命中时只补该路径，已命中则原样保留", () => {
    const added = buildVaultPathInclusionPatch("项目/a.md", {
      ...base,
      pathWhitelist: ["其他"],
    });
    expect(added.pathWhitelist).toEqual(["其他", "项目/a.md"]);

    const kept = buildVaultPathInclusionPatch("项目/a.md", {
      ...base,
      pathWhitelist: ["项目"],
    });
    expect(kept.pathWhitelist).toEqual(["项目"]);
  });

  it("空白名单不会被这一操作改成限制列表", () => {
    const patch = buildVaultPathInclusionPatch("项目/a.md", base);
    expect(patch.pathWhitelist).toEqual([]);
  });
});
