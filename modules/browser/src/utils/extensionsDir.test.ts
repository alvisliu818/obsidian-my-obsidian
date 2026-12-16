import { afterEach, describe, expect, it } from "vitest";
import { setExternalStorageRoot } from "../../../shared/vaultRuntime";
import { migrateExtensionsDirSetting, resolveExtensionsDir, vaultExtensionsDir } from "./extensionsDir";

afterEach(() => setExternalStorageRoot(""));

describe("extensionsDir migration", () => {
  it("按库名生成库外扩展目录", () => {
    expect(vaultExtensionsDir("E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk")).toBe(
      "E:/HOME/Runtime/BaiduSyncdisk/extensions",
    );
    expect(vaultExtensionsDir("", "x")).toBe("");
  });

  it("旧共享外部路径/旧按库默认路径清空为跟随总设置根", () => {
    expect(
      migrateExtensionsDirSetting("E:\\HOME\\Runtime\\extensions\\", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk"),
    ).toBe("");
    expect(
      migrateExtensionsDirSetting("e:/home/runtime/extensions", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk"),
    ).toBe("");
    expect(
      migrateExtensionsDirSetting("E:/HOME/Runtime/BaiduSyncdisk/extensions", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk"),
    ).toBe("");
  });

  it("留空跟随全局库外根，改根后自动落到新根/库名/extensions", () => {
    expect(resolveExtensionsDir("", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk")).toBe(
      "E:/HOME/Runtime/BaiduSyncdisk/extensions",
    );
    setExternalStorageRoot("D:\\RuntimeRoot\\");
    expect(resolveExtensionsDir("", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk")).toBe(
      "D:/RuntimeRoot/BaiduSyncdisk/extensions",
    );
    expect(
      resolveExtensionsDir("D:/MyExt/BaiduSyncdisk/extensions", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk"),
    ).toBe("D:/MyExt/BaiduSyncdisk/extensions");
    expect(
      resolveExtensionsDir("E:/HOME/Runtime/BaiduSyncdisk/extensions", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk"),
    ).toBe("D:/RuntimeRoot/BaiduSyncdisk/extensions");
  });

  it("自定义库外根按库追加库名/extensions，用户设置保持不变", () => {
    expect(resolveExtensionsDir("D:/MyExt", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk")).toBe(
      "D:/MyExt/BaiduSyncdisk/extensions",
    );
    expect(
      migrateExtensionsDirSetting("D:/MyExt", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk", {
        existsSync: () => true,
      }),
    ).toBe("D:/MyExt");
  });

  it("相对路径相对库根解析", () => {
    expect(resolveExtensionsDir("custom/ext", "E:\\HOME\\BaiduSyncdisk", "BaiduSyncdisk")).toBe(
      "E:/HOME/BaiduSyncdisk/custom/ext",
    );
  });
});