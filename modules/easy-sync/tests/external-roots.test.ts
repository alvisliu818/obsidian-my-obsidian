import { describe, expect, it } from "vitest";

import {
  EXTERNAL_ROOT_PREFIX,
  buildExternalSyncPath,
  defaultRemoteSubpath,
  isExternalPrefixPath,
  isPathInExternalRootScope,
  isPathProtectedByRetiredPrefix,
  isPathUnderSubpath,
  mirrorSubpathFromAbsPath,
  normalizeExternalIncludePaths,
  normalizeExternalMobileFolder,
  normalizeExternalRelativePath,
  normalizeExternalSubpath,
  normalizeExternalSyncRoots,
  normalizeRetiredExternalPrefixes,
  relativePathUnderExternalRoot,
  resolveExternalSyncPath,
  safeExternalSegment,
  validateExternalRoot,
  type ExternalSyncRoot,
} from "../src/sync/external-roots";

function root(overrides: Partial<ExternalSyncRoot> = {}): ExternalSyncRoot {
  return {
    id: "r1",
    absPath: "D:\\Data\\Notes",
    label: "Notes",
    remoteSubpath: "_external/Notes",
    includePaths: [],
    enabled: true,
    ...overrides,
  };
}

describe("external-roots 路径规范化", () => {
  it("只接受 _external/ 下的路径，拒绝空段与 . / ..", () => {
    expect(normalizeExternalSubpath("_external/Notes")).toBe("_external/Notes");
    expect(normalizeExternalSubpath("\\_external\\A\\B\\")).toBe("_external/A/B");
    expect(normalizeExternalSubpath("Notes")).toBeNull();
    expect(normalizeExternalSubpath("_external")).toBeNull();
    expect(normalizeExternalSubpath("_external/../etc")).toBeNull();
    expect(normalizeExternalSubpath("_external/./x")).toBeNull();
  });

  it("移动端挂载文件夹只接受库相对路径", () => {
    expect(normalizeExternalMobileFolder("external")).toBe("external");
    expect(normalizeExternalMobileFolder(" 外部\\OneDrive ")).toBe("外部/OneDrive");
    expect(normalizeExternalMobileFolder("")).toBeNull();
    expect(normalizeExternalMobileFolder("/external")).toBeNull();
    expect(normalizeExternalMobileFolder("C:\\external")).toBeNull();
    expect(normalizeExternalMobileFolder("_external")).toBeNull();
    expect(normalizeExternalMobileFolder("a/../b")).toBeNull();
  });

  it("非法字符被净化，空名回退", () => {
    expect(safeExternalSegment('a<b>c:"d/e')).toBe("a b c d e");
    expect(safeExternalSegment("  ...  ")).toBe("external");
    expect(safeExternalSegment("")).toBe("external");
  });

  it("默认位置按名字生成并在冲突时追加序号", () => {
    expect(defaultRemoteSubpath("Notes", [])).toBe("_external/Notes");
    expect(
      defaultRemoteSubpath("Notes", [root()]),
    ).toBe("_external/Notes-2");
  });

  it("镜像模式保留盘符层级并去掉冒号", () => {
    expect(mirrorSubpathFromAbsPath("D:\\Data\\Notes")).toBe(
      "_external/D/Data/Notes",
    );
    expect(mirrorSubpathFromAbsPath("\\\\server\\share\\x")).toBe(
      "_external/server/share/x",
    );
    expect(mirrorSubpathFromAbsPath("relative/path")).toBeNull();
  });
});

describe("external-roots 路径解析", () => {
  it("同步路径按最长前缀解析到根", () => {
    const roots = [root(), root({ id: "r2", remoteSubpath: "_external/Notes/Sub" })];
    expect(resolveExternalSyncPath("_external/Notes/a.md", roots)).toMatchObject({
      root: { id: "r1" },
      relativePath: "a.md",
      absPath: "D:\\Data\\Notes\\a.md",
    });
    expect(resolveExternalSyncPath("_external/Notes/Sub/b.md", roots)).toMatchObject({
      root: { id: "r2" },
      relativePath: "b.md",
    });
    expect(resolveExternalSyncPath("_external/Other/a.md", roots)).toBeNull();
  });

  it("路径边界匹配不吞掉同前缀的兄弟目录", () => {
    expect(isPathUnderSubpath("_external/Notes/a.md", "_external/Notes")).toBe(true);
    expect(isPathUnderSubpath("_external/Notes2/a.md", "_external/Notes")).toBe(false);
    expect(isPathUnderSubpath("_external/notes/A.MD", "_external/Notes")).toBe(true);
  });

  it("保留前缀判定大小写不敏感", () => {
    expect(isExternalPrefixPath("_EXTERNAL/Notes/a.md")).toBe(true);
    expect(isExternalPrefixPath("_externalx/a.md")).toBe(false);
    expect(buildExternalSyncPath({ remoteSubpath: "_external/Notes" }, "sub/a.md"))
      .toBe("_external/Notes/sub/a.md");
  });
});

describe("external-roots 根内范围", () => {
  it("相对路径规范化：拒绝空串、绝对路径和 . / .. 段", () => {
    expect(normalizeExternalRelativePath("notes\\a.md")).toBe("notes/a.md");
    expect(normalizeExternalRelativePath("./notes/a.md")).toBeNull();
    expect(normalizeExternalRelativePath("../notes/a.md")).toBeNull();
    expect(normalizeExternalRelativePath("D:\\Data\\Notes")).toBeNull();
    expect(normalizeExternalRelativePath("  ")).toBeNull();
  });

  it("includePaths 去重并折叠已被父目录覆盖的子路径", () => {
    expect(normalizeExternalIncludePaths([
      "sub/a.md",
      "sub",
      "Other\\x.md",
      "../bad",
      "sub/a.md",
    ])).toEqual(["sub", "Other/x.md"]);
    expect(normalizeExternalIncludePaths("not-an-array")).toEqual([]);
  });

  it("绝对路径换算为根内相对路径", () => {
    expect(relativePathUnderExternalRoot(
      "D:\\Data\\Notes",
      "D:\\Data\\Notes\\sub\\a.md",
    )).toBe("sub/a.md");
    expect(relativePathUnderExternalRoot(
      "D:\\Data\\Notes",
      "d:\\data\\notes",
    )).toBe("");
    expect(relativePathUnderExternalRoot(
      "D:\\Data\\Notes",
      "D:\\Data\\Notes2\\a.md",
    )).toBeNull();
    expect(relativePathUnderExternalRoot(
      "D:\\Data\\Notes",
      "D:\\Data\\Notes\\..\\Other\\a.md",
    )).toBeNull();
  });

  it("范围门禁包含选中项、其后代与祖先，不吞兄弟路径", () => {
    const full = root();
    expect(isPathInExternalRootScope(full, "_external/Notes/a.md")).toBe(true);
    expect(isPathInExternalRootScope(full, "_external/Notes/other/a.md")).toBe(true);

    const selective = root({ includePaths: ["sub/a.md"] });
    expect(isPathInExternalRootScope(selective, "_external/Notes")).toBe(true);
    expect(isPathInExternalRootScope(selective, "_external/Notes/sub")).toBe(true);
    expect(isPathInExternalRootScope(selective, "_external/Notes/sub/a.md")).toBe(true);
    expect(isPathInExternalRootScope(selective, "_external/Notes/sub/b.md")).toBe(false);
    expect(isPathInExternalRootScope(selective, "_external/Notes/sub2/a.md")).toBe(false);

    const folder = root({ includePaths: ["sub"] });
    expect(isPathInExternalRootScope(folder, "_external/Notes/sub/deep/a.md")).toBe(true);
    expect(isPathInExternalRootScope(folder, "_external/Notes/a.md")).toBe(false);
  });
});

describe("external-roots 配置校验", () => {  it("拒绝库内目录、重复根与重叠远端路径", () => {
    expect(validateExternalRoot({
      absPath: "D:\\Vault\\Notes",
      remoteSubpath: "_external/Notes",
      existingRoots: [],
      vaultBasePath: "D:\\Vault",
    })).toMatchObject({ ok: false });

    expect(validateExternalRoot({
      absPath: "d:\\data\\notes\\",
      remoteSubpath: "_external/Other",
      existingRoots: [root()],
    })).toMatchObject({ ok: false });

    expect(validateExternalRoot({
      absPath: "E:\\Other",
      remoteSubpath: "_external/Notes/Sub",
      existingRoots: [root()],
    })).toMatchObject({ ok: false });
  });

  it("库内已有 _external 目录时拒绝添加", () => {
    expect(validateExternalRoot({
      absPath: "D:\\Data\\Notes",
      remoteSubpath: "_external/Notes",
      existingRoots: [],
      vaultPrefixConflict: true,
    })).toMatchObject({ ok: false });
  });
});

describe("external-roots 持久化规范化", () => {
  it("过滤非法项、去重并补默认 enabled", () => {
    const roots = normalizeExternalSyncRoots([
      { id: "a", absPath: "D:\\A", remoteSubpath: "_external/A", includePaths: ["sub", "../bad"] },
      { id: "b", absPath: "D:\\A\\", remoteSubpath: "_external/B" },
      { id: "c", absPath: "relative", remoteSubpath: "_external/C" },
      { id: "d", absPath: "D:\\D", remoteSubpath: "bad/D" },
      { id: "e", absPath: "D:\\E", remoteSubpath: "_external/A" },
    ]);
    expect(roots).toHaveLength(1);
    expect(roots[0]).toMatchObject({
      absPath: "D:\\A",
      remoteSubpath: "_external/A",
      includePaths: ["sub"],
      enabled: true,
    });
  });

  it("退休前缀只保留合法 _external 路径", () => {
    expect(normalizeRetiredExternalPrefixes([
      "_external/Old",
      "_external/Old",
      "bad",
      "_external/../x",
    ])).toEqual(["_external/Old"]);
  });

  it("退休前缀按路径边界保护", () => {
    expect(isPathProtectedByRetiredPrefix("_external/Old/a.md", ["_external/Old"]))
      .toBe(true);
    expect(isPathProtectedByRetiredPrefix("_external/Older/a.md", ["_external/Old"]))
      .toBe(false);
  });
});

describe("external-roots 前缀常量", () => {
  it("保留前缀保持稳定（远端与状态键依赖它）", () => {
    expect(EXTERNAL_ROOT_PREFIX).toBe("_external");
  });
});
