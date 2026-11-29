/**
 * LocalScanner × 黑/白名单模式集成测试（obsidian-my-obsidian 功能增强）。
 *
 * 直接验证 isExcluded / isExcludedDirectory 的挂接顺序：
 *   内部路径 > excludedFolders > 黑名单 > 插件目录逻辑 > includePaths
 *   > 白名单 > excludePaths > 默认文件名排除。
 * 不需要真实 Vault —— 构造器与 shouldSyncPath(Path) 只用 configDir 与纯函数。
 */
import { describe, expect, it } from "vitest";

import { LocalScanner } from "../src/sync/local-scanner";

function makeScanner(config: Partial<ConstructorParameters<typeof LocalScanner>[1]> = {}): LocalScanner {
  const fakeVault = { configDir: ".obsidian", adapter: {} };
  return new LocalScanner(
    fakeVault as unknown as ConstructorParameters<typeof LocalScanner>[0],
    config,
    "test-plugin",
  );
}

describe("LocalScanner.shouldSyncPath × 黑/白名单", () => {
  it("默认配置下普通路径参与同步", () => {
    const scanner = makeScanner();
    expect(scanner.shouldSyncPath("notes/a.md")).toBe(true);
  });

  it("黑名单普通条目剪掉子树，不影响相邻目录", () => {
    const scanner = makeScanner({ pathBlacklist: ["私人"] });
    expect(scanner.shouldSyncPath("私人")).toBe(false);
    expect(scanner.shouldSyncPath("私人/a.md")).toBe(false);
    expect(scanner.shouldSyncPath("私人日记/a.md")).toBe(true);
  });

  it("黑名单正则条目按整条路径匹配", () => {
    const scanner = makeScanner({ pathBlacklist: ["/\\.obsidian\\/.*\\.log$/i"] });
    expect(scanner.shouldSyncPath(".obsidian/plugins/x/run.log")).toBe(false);
    expect(scanner.shouldSyncPath("notes/a.md")).toBe(true);
  });

  it("白名单非空时未命中内容被排除", () => {
    const scanner = makeScanner({ pathWhitelist: ["项目"] });
    expect(scanner.shouldSyncPath("项目/a.md")).toBe(true);
    expect(scanner.shouldSyncPath("其他/a.md")).toBe(false);
  });

  it("黑名单压白名单（安全优先）", () => {
    const scanner = makeScanner({
      pathBlacklist: ["项目/机密.md"],
      pathWhitelist: ["项目"],
    });
    expect(scanner.shouldSyncPath("项目/机密.md")).toBe(false);
    expect(scanner.shouldSyncPath("项目/公开.md")).toBe(true);
  });

  it("白名单不影响同步范围开关纳管的配置文件（includePaths 先于白名单）", () => {
    const scanner = makeScanner({
      pathWhitelist: ["项目"],
      includePaths: [".obsidian/bookmarks.json"],
    });
    expect(scanner.shouldSyncPath(".obsidian/bookmarks.json")).toBe(true);
    expect(scanner.shouldSyncPath("其他/notes.md")).toBe(false);
  });

  it("excludedFolders 仍强于白名单（先于黑/白名单层判定）", () => {
    const scanner = makeScanner({
      excludedFolders: ["私人"],
      pathWhitelist: ["私人/公开"],
    });
    expect(scanner.shouldSyncPath("私人/公开/a.md")).toBe(false);
  });

  it("默认文件名排除照常生效（白名单也压不过）", () => {
    const scanner = makeScanner({ pathWhitelist: ["项目"] });
    expect(scanner.shouldSyncPath("项目/.DS_Store")).toBe(false);
    expect(scanner.shouldSyncPath("项目/~$report.docx")).toBe(false);
    expect(scanner.shouldSyncPath("项目/notes.md")).toBe(true);
  });

  it("EasySync 内部路径恒排除（黑名单也压不过）", () => {
    const scanner = makeScanner({
      pathBlacklist: [],
      includeOwnPluginCode: true,
    });
    expect(
      scanner.shouldSyncPath(".obsidian/plugins/test-plugin/data.json"),
    ).toBe(false);
  });
});

describe("LocalScanner.shouldSyncFolderPath × 黑/白名单", () => {
  it("黑名单命中目录直接剪枝", () => {
    const scanner = makeScanner({ pathBlacklist: ["私人", "/^tmp-/"] });
    expect(scanner.shouldSyncFolderPath("私人")).toBe(false);
    expect(scanner.shouldSyncFolderPath("私人/sub")).toBe(false);
    expect(scanner.shouldSyncFolderPath("tmp-build")).toBe(false);
    expect(scanner.shouldSyncFolderPath("notes")).toBe(true);
  });

  it("白名单剪掉不可能命中内容的目录，保留可能有后代的目录", () => {
    const scanner = makeScanner({ pathWhitelist: ["项目/alpha"] });
    expect(scanner.shouldSyncFolderPath("项目")).toBe(true);
    expect(scanner.shouldSyncFolderPath("项目/alpha")).toBe(true);
    expect(scanner.shouldSyncFolderPath("项目/alpha/sub")).toBe(true);
    expect(scanner.shouldSyncFolderPath("项目/beta")).toBe(false);
    expect(scanner.shouldSyncFolderPath("其他")).toBe(false);
  });

  it("正则白名单保守放行目录，交由文件级过滤裁决", () => {
    const scanner = makeScanner({ pathWhitelist: ["/^日记\\/2026-/"] });
    expect(scanner.shouldSyncFolderPath("日记")).toBe(true);
    expect(scanner.shouldSyncFolderPath("其他")).toBe(true);
    expect(scanner.shouldSyncPath("其他/a.md")).toBe(false);
    expect(scanner.shouldSyncPath("日记/2026-01-01.md")).toBe(true);
  });
});

describe("LocalScanner 范围白名单例外", () => {
  it("命中即越过排除文件夹、黑名单与非空白名单", () => {
    const scanner = makeScanner({
      excludedFolders: ["项目"],
      pathBlacklist: ["/\\.md$/i"],
      pathWhitelist: ["其他"],
      pathScopeExceptions: ["项目/a.md"],
    });
    expect(scanner.shouldSyncPath("项目/a.md")).toBe(true);
    expect(scanner.shouldSyncPath("项目/b.md")).toBe(false);
  });

  it("祖先目录保守放行，避免剪掉命中例外的后代", () => {
    const scanner = makeScanner({
      excludedFolders: ["项目"],
      pathScopeExceptions: ["项目/子/a.md"],
    });
    expect(scanner.shouldSyncFolderPath("项目")).toBe(true);
    expect(scanner.shouldSyncFolderPath("项目/子")).toBe(true);
    expect(scanner.shouldSyncPath("项目/子/a.md")).toBe(true);
  });

  it("命中例外的大文件同样越过大小闸门", () => {
    const scanner = makeScanner({
      maxFileSize: 1024,
      pathScopeExceptions: ["附件/大文件.zip"],
    });
    expect(scanner.isLargeFile("附件/大文件.zip", 4096)).toBe(false);
    expect(scanner.isLargeFile("附件/其它.zip", 4096)).toBe(true);
  });

  it("空例外列表不改变任何排除语义", () => {
    const scanner = makeScanner({
      excludedFolders: ["项目"],
      pathScopeExceptions: [],
    });
    expect(scanner.shouldSyncFolderPath("项目")).toBe(false);
    expect(scanner.shouldSyncPath("项目/a.md")).toBe(false);
  });

  it("内部路径与插件目录不被例外放行", () => {
    const scanner = makeScanner({
      pathScopeExceptions: ["/.*/"],
    });
    expect(
      scanner.shouldSyncPath(".obsidian/plugins/test-plugin/data.json"),
    ).toBe(false);
  });
});

describe("LocalScanner 大文件例外（大小闸门）", () => {
  it("默认无例外：超过阈值的文件仍是大文件", () => {
    const scanner = makeScanner({ maxFileSize: 1024 });
    expect(scanner.isLargeFile("assets/a.zip", 2048)).toBe(true);
    expect(scanner.isLargeFile("assets/a.zip", 512)).toBe(false);
    expect(scanner.getLargeFileExceptions()).toEqual([]);
  });

  it("纯路径与正则命中都豁免大小，且列表被归一化", () => {
    const scanner = makeScanner({
      maxFileSize: 1024,
      largeFileExceptions: [" 附件 ", "/\\.(zip|mp4)$/i"],
    });
    expect(scanner.getLargeFileExceptions()).toEqual([
      "附件",
      "/\\.(zip|mp4)$/i",
    ]);
    expect(scanner.isLargeFile("附件/a.iso", 10_000)).toBe(false);
    expect(scanner.isLargeFile("assets/A.ZIP", 10_000)).toBe(false);
    expect(scanner.isLargeFile("assets/note.md", 10_000)).toBe(true);
  });

  it("setConfig 更新例外后立刻生效", () => {
    const scanner = makeScanner({ maxFileSize: 1024 });
    expect(scanner.isLargeFile("assets/a.zip", 2048)).toBe(true);
    scanner.setConfig({ largeFileExceptions: ["/\\.zip$/i"] });
    expect(scanner.isLargeFile("assets/a.zip", 2048)).toBe(false);
  });

  it("豁免只抬大小闸门，黑名单仍压过例外", () => {
    const scanner = makeScanner({
      maxFileSize: 1024,
      pathBlacklist: ["附件/机密"],
      largeFileExceptions: ["附件"],
    });
    expect(scanner.isLargeFile("附件/机密/a.iso", 10_000)).toBe(false);
    expect(scanner.shouldSyncPath("附件/机密/a.iso")).toBe(false);
    expect(scanner.shouldSyncPath("附件/公开/a.iso")).toBe(true);
  });
});
