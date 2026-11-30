import { describe, expect, it } from "vitest";

import { LocalIoRouter } from "../src/sync/local-io-router";
import { LocalScanner } from "../src/sync/local-scanner";
import type { ExternalSyncRoot } from "../src/sync/external-roots";
import { FakeExternalFs, makeFakeVault } from "./fake-local-io";

function makeScanner(
  config: Partial<ConstructorParameters<typeof LocalScanner>[1]> = {},
) {
  const fs = new FakeExternalFs();
  const vault = makeFakeVault();
  const holder: ExternalSyncRoot[] = [];
  const router = new LocalIoRouter(vault as never, () => holder, fs);
  const scanner = new LocalScanner(vault as never, config, "test-plugin", router);
  return { fs, holder, scanner };
}

function activate(
  holder: ExternalSyncRoot[],
  scanner: LocalScanner,
  roots: ExternalSyncRoot[],
  retired: string[] = [],
  enabled = true,
): void {
  holder.splice(0, holder.length, ...roots);
  scanner.setExternalRoots(holder, retired, enabled);
}

const notesRoot: ExternalSyncRoot = {
  id: "r1",
  absPath: "/ext/Notes",
  label: "Notes",
  remoteSubpath: "_external/Notes",
  enabled: true,
};

function seedNotes(fs: FakeExternalFs): void {
  fs.addFile("/ext/Notes/a.md", "hello");
  fs.addFile("/ext/Notes/sub/b.md", "world");
  fs.addFile("/ext/Notes/.easy-sync-tmp/downloads/x.part", "tmp");
  fs.addFile("/ext/Notes/bad?.md", "invalid");
  fs.addSymlink("/ext/Notes/link.md");
}

describe("LocalScanner 库外根扫描", () => {
  it("扫描文件与文件夹，并跳过临时目录、符号链接与非法名", async () => {
    const { fs, holder, scanner } = makeScanner();
    seedNotes(fs);
    activate(holder, scanner, [notesRoot]);

    const result = await scanner.scanAll();
    const paths = result.entries.map((entry) => entry.path).sort();
    expect(paths).toEqual([
      "_external/Notes/a.md",
      "_external/Notes/sub/b.md",
    ]);
    expect(result.folders.map((folder) => folder.path).sort()).toEqual([
      "_external/Notes",
      "_external/Notes/sub",
    ]);
    expect(result.failedPaths).toEqual([]);
    expect(result.complete).toBe(true);
  });

  it("根缺失或不是目录时 fail-closed（整轮中止）", async () => {
    const { holder, scanner } = makeScanner();
    activate(holder, scanner, [{ ...notesRoot, absPath: "/ext/Missing" }]);

    const result = await scanner.scanAll();
    expect(result.complete).toBe(false);
    expect(result.failedPaths).toContain("_external/Notes");
  });

  it("停用根不扫描，且其路径不参与同步", async () => {
    const { fs, holder, scanner } = makeScanner();
    seedNotes(fs);
    activate(holder, scanner, [{ ...notesRoot, enabled: false }]);

    const result = await scanner.scanAll();
    expect(result.entries).toEqual([]);
    expect(scanner.shouldSyncPath("_external/Notes/a.md")).toBe(false);
    expect(scanner.shouldSyncFolderPath("_external/Notes")).toBe(false);
  });

  it("退休前缀的文件与文件夹都不参与计划", async () => {
    const { holder, scanner } = makeScanner();
    activate(holder, scanner, [], ["_external/Old"]);
    expect(scanner.shouldSyncPath("_external/Old/a.md")).toBe(false);
    expect(scanner.shouldSyncFolderPath("_external/Old")).toBe(false);
    expect(scanner.shouldSyncPath("notes/a.md")).toBe(true);
  });

  it("库外根与库内文件一样受白名单/黑名单限制", async () => {
    const { holder, scanner } = makeScanner({
      pathWhitelist: ["_external", "项目"],
      pathBlacklist: ["_external/Notes/private"],
    });
    activate(holder, scanner, [notesRoot]);
    expect(scanner.shouldSyncPath("_external/Notes/a.md")).toBe(true);
    expect(scanner.shouldSyncPath("_external/Notes/private/a.md")).toBe(false);
    expect(scanner.shouldSyncPath("项目/a.md")).toBe(true);
    expect(scanner.shouldSyncPath("notes/a.md")).toBe(false);
  });

  it("白名单未覆盖库外根时库外文件不参与同步", async () => {
    const { fs, holder, scanner } = makeScanner({ pathWhitelist: ["项目"] });
    seedNotes(fs);
    activate(holder, scanner, [notesRoot]);

    const result = await scanner.scanAll();
    expect(result.entries).toEqual([]);
    expect(scanner.shouldSyncPath("_external/Notes/a.md")).toBe(false);
  });

  it("总开关关闭时库外根全部暂停，但无根配置时不干预库内 _external", async () => {
    const { fs, holder, scanner } = makeScanner();
    seedNotes(fs);
    activate(holder, scanner, [notesRoot], [], false);

    const result = await scanner.scanAll();
    expect(result.entries).toEqual([]);
    expect(scanner.shouldSyncPath("_external/Notes/a.md")).toBe(false);
    expect(scanner.shouldSyncFolderPath("_external/Notes")).toBe(false);

    const bare = makeScanner();
    bare.scanner.setExternalRoots([], [], false);
    expect(bare.scanner.shouldSyncPath("_external/a.md")).toBe(true);
  });

  it("没有库外根配置时不干预库内 _external 路径", () => {
    const { scanner } = makeScanner();
    expect(scanner.shouldSyncPath("_external/a.md")).toBe(true);
  });

  it("有库外根配置时，未知 _external 路径被排除", () => {
    const { holder, scanner } = makeScanner();
    activate(holder, scanner, [notesRoot]);
    expect(scanner.shouldSyncPath("_external/Unknown/a.md")).toBe(false);
  });
});
