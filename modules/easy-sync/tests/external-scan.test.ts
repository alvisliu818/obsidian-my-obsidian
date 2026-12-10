import { describe, expect, it } from "vitest";
import { Platform } from "obsidian";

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
  includePaths: [],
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

describe("移动端库内挂载", () => {
  const mobileRoot: ExternalSyncRoot = {
    id: "mobile",
    absPath: "external",
    label: "external",
    remoteSubpath: "_external",
    includePaths: [],
    enabled: true,
    storage: "vault",
    vaultFolder: "external",
  };

  function setMobile(isMobile: boolean): void {
    const platform = Platform as unknown as {
      isDesktopApp: boolean;
      isMobileApp: boolean;
    };
    platform.isDesktopApp = !isMobile;
    platform.isMobileApp = isMobile;
  }

  function makeVaultAdapter() {
    const vault = makeFakeVault();
    const adapter = (vault as unknown as {
      adapter: {
        mkdir: (path: string) => Promise<void>;
        writeBinary: (path: string, content: ArrayBuffer) => Promise<void>;
        readBinary: (path: string) => Promise<ArrayBuffer>;
      };
    }).adapter;
    return { vault, adapter };
  }

  function bytes(text: string): ArrayBuffer {
    const encoded = new TextEncoder().encode(text);
    return encoded.buffer.slice(
      encoded.byteOffset,
      encoded.byteOffset + encoded.byteLength,
    ) as ArrayBuffer;
  }

  it("把 _external 路径映射到库内文件夹，并排除普通库路径", async () => {
    const originalDesktop = Platform.isDesktopApp;
    const originalMobile = Platform.isMobileApp;
    setMobile(true);
    try {
      const { vault, adapter } = makeVaultAdapter();
      await adapter.mkdir("external");
      await adapter.mkdir("external/Notes");
      await adapter.writeBinary("external/Notes/a.md", bytes("hello"));

      const holder: ExternalSyncRoot[] = [];
      const router = new LocalIoRouter(
        vault as never,
        () => holder,
        new FakeExternalFs(),
      );
      const scanner = new LocalScanner(vault as never, {}, "test-plugin", router);
      activate(holder, scanner, [mobileRoot]);

      const result = await scanner.scanAll();
      expect(result.entries.map((entry) => entry.path)).toEqual([
        "_external/Notes/a.md",
      ]);
      expect(result.folders.map((folder) => folder.path).sort()).toEqual([
        "_external",
        "_external/Notes",
      ]);
      expect(result.complete).toBe(true);
      expect(scanner.shouldSyncPath("_external/Notes/a.md")).toBe(true);
      expect(scanner.shouldSyncPath("external/Notes/a.md")).toBe(false);
      expect(await router.list("_external/Notes")).toEqual({
        files: ["_external/Notes/a.md"],
        folders: [],
      });

      await router.writeBinary("_external/Notes/b.md", bytes("world"));
      expect(new TextDecoder().decode(
        await adapter.readBinary("external/Notes/b.md"),
      )).toBe("world");
    } finally {
      Platform.isDesktopApp = originalDesktop;
      Platform.isMobileApp = originalMobile;
    }
  });

  it("停用移动端同步后，挂载文件夹仍不参与普通库扫描", () => {
    const originalDesktop = Platform.isDesktopApp;
    const originalMobile = Platform.isMobileApp;
    setMobile(true);
    try {
      const holder: ExternalSyncRoot[] = [];
      const vault = makeFakeVault();
      const scanner = new LocalScanner(
        vault as never,
        {},
        "test-plugin",
        new LocalIoRouter(vault as never, () => holder, new FakeExternalFs()),
      );
      activate(holder, scanner, [{ ...mobileRoot, enabled: false }]);
      expect(scanner.shouldSyncPath("_external/Notes/a.md")).toBe(false);
      expect(scanner.shouldSyncPath("external/Notes/a.md")).toBe(false);
    } finally {
      Platform.isDesktopApp = originalDesktop;
      Platform.isMobileApp = originalMobile;
    }
  });

  it("挂载文件夹缺失时 fail-closed，避免误删云端库外文件", async () => {
    const originalDesktop = Platform.isDesktopApp;
    const originalMobile = Platform.isMobileApp;
    setMobile(true);
    try {
      const holder: ExternalSyncRoot[] = [];
      const vault = makeFakeVault();
      const scanner = new LocalScanner(
        vault as never,
        {},
        "test-plugin",
        new LocalIoRouter(vault as never, () => holder, new FakeExternalFs()),
      );
      activate(holder, scanner, [mobileRoot]);

      const result = await scanner.scanAll();
      expect(result.entries).toEqual([]);
      expect(result.failedPaths).toContain("_external");
      expect(result.complete).toBe(false);
    } finally {
      Platform.isDesktopApp = originalDesktop;
      Platform.isMobileApp = originalMobile;
    }
  });
});

describe("LocalScanner 库外根选择性范围", () => {
  it("只扫描选中的文件，未选中兄弟路径不参与", async () => {
    const { fs, holder, scanner } = makeScanner();
    seedNotes(fs);
    activate(holder, scanner, [{ ...notesRoot, includePaths: ["a.md"] }]);

    const result = await scanner.scanAll();
    expect(result.entries.map((entry) => entry.path)).toEqual([
      "_external/Notes/a.md",
    ]);
    expect(result.folders.map((folder) => folder.path)).toEqual([
      "_external/Notes",
    ]);
    expect(scanner.shouldSyncPath("_external/Notes/a.md")).toBe(true);
    expect(scanner.shouldSyncPath("_external/Notes/sub/b.md")).toBe(false);
  });

  it("只扫描选中的子目录，并为空/非空子树保留父文件夹", async () => {
    const { fs, holder, scanner } = makeScanner();
    seedNotes(fs);
    fs.addDir("/ext/Notes/empty");
    activate(holder, scanner, [{ ...notesRoot, includePaths: ["sub", "empty"] }]);

    const result = await scanner.scanAll();
    expect(result.entries.map((entry) => entry.path).sort()).toEqual([
      "_external/Notes/sub/b.md",
    ]);
    expect(result.folders.map((folder) => folder.path).sort()).toEqual([
      "_external/Notes",
      "_external/Notes/empty",
      "_external/Notes/sub",
    ]);
    expect(scanner.shouldSyncFolderPath("_external/Notes/sub")).toBe(true);
    expect(scanner.shouldSyncFolderPath("_external/Notes/other")).toBe(false);
  });

  it("选中单个文件时补出父文件夹，未选中路径不参与计划", async () => {
    const { fs, holder, scanner } = makeScanner();
    seedNotes(fs);
    activate(holder, scanner, [{ ...notesRoot, includePaths: ["sub/b.md"] }]);

    const result = await scanner.scanAll();
    expect(result.entries.map((entry) => entry.path)).toEqual([
      "_external/Notes/sub/b.md",
    ]);
    expect(result.folders.map((folder) => folder.path).sort()).toEqual([
      "_external/Notes",
      "_external/Notes/sub",
    ]);
    expect(scanner.shouldSyncFolderPath("_external/Notes")).toBe(true);
    expect(scanner.shouldSyncFolderPath("_external/Notes/sub")).toBe(true);
  });

  it("选中的路径不存在时不算整轮失败，但仍允许计划处理远端删除", async () => {
    const { fs, holder, scanner } = makeScanner();
    seedNotes(fs);
    activate(holder, scanner, [{ ...notesRoot, includePaths: ["missing.md"] }]);

    const result = await scanner.scanAll();
    expect(result.entries).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.failedPaths).toEqual([]);
    expect(scanner.shouldSyncPath("_external/Notes/missing.md")).toBe(true);
    expect(scanner.shouldSyncPath("_external/Notes/a.md")).toBe(false);
  });

  it("选中的符号链接被跳过", async () => {
    const { fs, holder, scanner } = makeScanner();
    seedNotes(fs);
    activate(holder, scanner, [{ ...notesRoot, includePaths: ["link.md"] }]);

    const result = await scanner.scanAll();
    expect(result.entries).toEqual([]);
    expect(result.failedPaths).toEqual([]);
  });
});
