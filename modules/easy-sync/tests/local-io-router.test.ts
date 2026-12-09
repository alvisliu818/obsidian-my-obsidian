import { describe, expect, it } from "vitest";

import { LocalIoRouter } from "../src/sync/local-io-router";
import type { ExternalSyncRoot } from "../src/sync/external-roots";
import { FakeExternalFs, makeFakeVault } from "./fake-local-io";

function makeRig(): {
  fs: FakeExternalFs;
  vault: ReturnType<typeof makeFakeVault>;
  roots: ExternalSyncRoot[];
  router: LocalIoRouter;
} {
  const fs = new FakeExternalFs();
  const vault = makeFakeVault();
  const roots: ExternalSyncRoot[] = [{
    id: "r1",
    absPath: "/ext/Notes",
    label: "Notes",
    remoteSubpath: "_external/Notes",
    includePaths: [],
    enabled: true,
  }];
  const router = new LocalIoRouter(vault as never, () => roots, fs);
  return { fs, vault, roots, router };
}

describe("LocalIoRouter 分流", () => {
  it("外部路径读写落到 Node fs，库内路径落到 vault.adapter", async () => {
    const { fs, vault, router } = makeRig();
    fs.addFile("/ext/Notes/a.md", "hello");

    const bytes = await router.readBinary("_external/Notes/a.md");
    expect(new TextDecoder().decode(bytes)).toBe("hello");
    expect(await router.readText("_external/Notes/a.md")).toBe("hello");
    expect(await router.stat("_external/Notes/a.md")).toMatchObject({
      type: "file",
      size: 5,
    });

    await router.writeBinary(
      "_external/Notes/b.md",
      new TextEncoder().encode("world").buffer,
    );
    expect(await router.readText("_external/Notes/b.md")).toBe("world");

    const adapter = vault.adapter as { writeBinary: (p: string, c: ArrayBuffer) => Promise<void> };
    await adapter.writeBinary("notes/c.md", new TextEncoder().encode("vault").buffer);
    expect(await router.readText("notes/c.md")).toBe("vault");
  });

  it("stat/exists 对外部缺失返回 null/false", async () => {
    const { router } = makeRig();
    expect(await router.stat("_external/Notes/missing.md")).toBeNull();
    expect(await router.exists("_external/Notes/missing.md")).toBe(false);
  });

  it("目录列表返回完整同步路径并跳过符号链接", async () => {
    const { fs, router } = makeRig();
    fs.addFile("/ext/Notes/a.md", "a");
    fs.addDir("/ext/Notes/sub");
    fs.addFile("/ext/Notes/sub/b.md", "b");
    fs.addSymlink("/ext/Notes/link.md");

    const entries = await router.readDir("_external/Notes");
    expect(entries.map((entry) => entry.name).sort()).toEqual(["a.md", "link.md", "sub"]);
    expect(entries.find((entry) => entry.name === "link.md")?.isSymbolicLink).toBe(true);

    const listed = await router.list("_external/Notes");
    expect(listed.files).toEqual(["_external/Notes/a.md"]);
    expect(listed.folders).toEqual(["_external/Notes/sub"]);
  });

  it("跨库外根 rename 被拒绝，同根 rename 可用", async () => {
    const { fs, roots, router } = makeRig();
    fs.addFile("/ext/Notes/a.md", "a");
    roots.push({
      id: "r2",
      absPath: "/ext/Other",
      label: "Other",
      remoteSubpath: "_external/Other",
      includePaths: [],
      enabled: true,
    });
    await expect(router.rename(
      "_external/Notes/a.md",
      "_external/Other/a.md",
    )).rejects.toThrow();
    await router.rename("_external/Notes/a.md", "_external/Notes/b.md");
    expect(await router.readText("_external/Notes/b.md")).toBe("a");
  });

  it("mkdir/remove/removeDir 对库外路径走 fs", async () => {
    const { fs, router } = makeRig();
    await router.mkdir("_external/Notes/deep/nested");
    expect((await router.stat("_external/Notes/deep/nested"))?.type).toBe("folder");

    fs.addFile("/ext/Notes/deep/nested/x.md", "x");
    await router.remove("_external/Notes/deep/nested/x.md");
    expect(await router.exists("_external/Notes/deep/nested/x.md")).toBe(false);

    await router.removeDir("_external/Notes/deep");
    expect(await router.exists("_external/Notes/deep")).toBe(false);
  });
});
