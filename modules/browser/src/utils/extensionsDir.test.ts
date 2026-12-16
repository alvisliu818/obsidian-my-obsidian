import { describe, expect, it } from "vitest";
import { migrateExtensionsDirSetting, vaultExtensionsDir } from "./extensionsDir";

describe("extensionsDir migration", () => {
  it("按库名生成库外扩展目录", () => {
    expect(vaultExtensionsDir("E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk")).toBe(
      "E:/HOME/Runtime/BaiduSyncdisk/extensions",
    );
    expect(vaultExtensionsDir("", "x")).toBe("");
  });

  it("旧共享外部路径迁移到当前库目录（兼容斜杠/大小写）", () => {
    expect(
      migrateExtensionsDirSetting("E:\\HOME\\Runtime\\extensions\\", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk"),
    ).toBe("E:/HOME/Runtime/BaiduSyncdisk/extensions");
    expect(
      migrateExtensionsDirSetting("e:/home/runtime/extensions", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk"),
    ).toBe("E:/HOME/Runtime/BaiduSyncdisk/extensions");
  });

  it("留空但按库目录已有历史数据时自动接上", () => {
    const target = "E:/HOME/Runtime/BaiduSyncdisk/extensions";
    expect(
      migrateExtensionsDirSetting("", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk", {
        existsSync: (p) => p === target,
      }),
    ).toBe(target);
    expect(
      migrateExtensionsDirSetting("", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk", {
        existsSync: () => false,
      }),
    ).toBe("");
  });

  it("用户自定义目录保持不变", () => {
    expect(
      migrateExtensionsDirSetting("D:/MyExt", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk", {
        existsSync: () => true,
      }),
    ).toBe("D:/MyExt");
  });
});