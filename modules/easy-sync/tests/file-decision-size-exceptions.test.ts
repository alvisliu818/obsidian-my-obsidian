/**
 * 大文件例外的远端（下载侧）闸门测试。
 *
 * 本地扫描只把未命中的大文件放进 skippedLarge；云端已有的大文件由
 * generateFileDecisionPlanV2 的 maxFileSizeBytes 闸门单独拦下。这里验证
 * largeFileExceptions 对两侧采用同一套模式语义。
 */
import { describe, expect, it } from "vitest";

import { generateFileDecisionPlanV2 } from "../src/sync/file-decision-planner-v2";
import { SyncActionType, type RemoteFileEntry } from "../src/sync/types";

function remoteFile(path: string, size: number): RemoteFileEntry {
  return {
    path,
    driveId: "drive-id",
    size,
    mtime: 1,
    eTag: "etag",
    cTag: "ctag",
    sha256Hash: "hash",
  } as unknown as RemoteFileEntry;
}

function plan(
  path: string,
  exceptions?: readonly string[],
  scopeExceptions?: readonly string[],
) {
  const remote = remoteFile(path, 2048);
  return generateFileDecisionPlanV2({
    localEntries: [],
    remoteEntries: [remote],
    baseEntries: [],
    skippedLarge: [],
    configDir: ".obsidian",
    maxFileSizeBytes: 1024,
    largeFileExceptions: exceptions,
    pathScopeExceptions: scopeExceptions,
  });
}

describe("generateFileDecisionPlanV2 × 大文件例外", () => {
  it("无例外时云端大文件仍被跳过", () => {
    const items = plan("assets/big.zip");
    expect(items.items).toHaveLength(1);
    expect(items.items[0]).toMatchObject({
      type: SyncActionType.SkipLargeFile,
      path: "assets/big.zip",
    });
  });

  it("纯路径命中例外后放行下载", () => {
    const items = plan("assets/big.zip", ["assets/big.zip"]);
    expect(items.items).toHaveLength(1);
    expect(items.items[0]).toMatchObject({
      type: SyncActionType.Download,
      path: "assets/big.zip",
    });
  });

  it("/正则/flags 命中例外后放行下载", () => {
    const items = plan("assets/clip.MP4", ["/\\.(zip|mp4)$/i"]);
    expect(items.items).toHaveLength(1);
    expect(items.items[0]).toMatchObject({
      type: SyncActionType.Download,
      path: "assets/clip.MP4",
    });
  });

  it("未命中的文件不受影响", () => {
    const items = plan("notes/a.md", ["assets"]);
    expect(items.items).toHaveLength(1);
    expect(items.items[0].type).toBe(SyncActionType.SkipLargeFile);
  });

  it("范围白名单例外同样放行超大文件的下载", () => {
    const items = plan("assets/big.zip", undefined, ["assets"]);
    expect(items.items).toHaveLength(1);
    expect(items.items[0]).toMatchObject({
      type: SyncActionType.Download,
      path: "assets/big.zip",
    });
  });
});
