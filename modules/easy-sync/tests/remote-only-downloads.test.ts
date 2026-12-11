import { describe, expect, it } from "vitest";

import {
  collectRemoteOnlyFileCandidates,
  projectRemoteOnlyFilesFromDelta,
  type RemoteOnlyRemoteFile,
} from "../src/sync/remote-only-downloads";
import {
  applyForcedRemoteDownloadPlan,
} from "../src/sync/sync-direction";
import { generateFileDecisionPlanV2 } from "../src/sync/file-decision-planner-v2";
import type { DriveItem } from "../src/onedrive/types";
import {
  PLAN_REASON,
} from "../src/sync/plan-reason";
import {
  SyncActionType,
  type SyncPlanItem,
} from "../src/sync/types";

function remote(path: string, size = 12): RemoteOnlyRemoteFile {
  return {
    path,
    driveId: `id:${path}`,
    eTag: `etag:${path}`,
    size,
    mtime: 1,
  };
}

describe("projectRemoteOnlyFilesFromDelta", () => {
  it("projects only files under the content root and ignores outside siblings", () => {
    const item = (
      id: string,
      name: string,
      parentId: string,
      extra: Partial<DriveItem>,
    ): DriveItem => ({
      id,
      name,
      parentReference: { id: parentId },
      ...extra,
    } as DriveItem);
    const delta = [
      item("root", "files", "vault", { folder: {}, eTag: "root" }),
      item("outside", "outside.md", "vault", {
        file: {},
        eTag: "outside",
        size: 1,
      }),
      item("folder", "Inbox", "root", { folder: {}, eTag: "folder" }),
      item("file", "a.md", "folder", {
        file: { mimeType: "text/markdown" },
        eTag: "file",
        size: 12,
        lastModifiedDateTime: "2026-01-01T00:00:00Z",
      }),
      item("deleted", "gone.md", "folder", {
        file: {},
        deleted: {},
        eTag: "gone",
      }),
    ];

    const projected = projectRemoteOnlyFilesFromDelta(delta, "root");
    expect(projected).toEqual([
      {
        path: "Inbox/a.md",
        driveId: "file",
        eTag: "file",
        size: 12,
        mtime: Date.parse("2026-01-01T00:00:00Z"),
      },
    ]);
  });
});

describe("collectRemoteOnlyFileCandidates", () => {
  it("keeps only files with no occupied local path and classifies them", () => {
    const candidates = collectRemoteOnlyFileCandidates({
      remoteFiles: [
        remote("Inbox/new.md"),
        remote("Inbox/restored.md"),
        remote("技术/large.bin", 2048),
        remote("attachments/out.md"),
        remote("Inbox/case.md"),
      ],
      localPaths: ["inbox/CASE.md", "Inbox/present.md"],
      basePaths: ["inbox/restored.md"],
      shouldSyncPath: (path) => !path.startsWith("attachments/"),
      isLargeFile: (_path, size) => size > 1024,
    });

    expect(new Set(candidates.map((candidate) => candidate.path))).toEqual(
      new Set([
        "Inbox/new.md",
        "Inbox/restored.md",
        "attachments/out.md",
        "技术/large.bin",
      ]),
    );
    const byPath = new Map(candidates.map((candidate) => [
      candidate.path,
      candidate,
    ]));
    expect(byPath.get("Inbox/new.md")?.availability).toBe("eligible");
    expect(byPath.get("Inbox/new.md")?.selectable).toBe(true);
    expect(byPath.get("Inbox/new.md")?.hadBaseline).toBe(false);
    expect(byPath.get("Inbox/restored.md")?.hadBaseline).toBe(true);
    expect(byPath.get("attachments/out.md")?.availability).toBe("out-of-scope");
    expect(byPath.get("attachments/out.md")?.selectable).toBe(false);
    expect(byPath.get("技术/large.bin")?.availability).toBe("too-large");
    expect(byPath.get("技术/large.bin")?.selectable).toBe(true);
  });

  it("marks a remote file without a version token unavailable", () => {
    const candidate = collectRemoteOnlyFileCandidates({
      remoteFiles: [{ ...remote("no-etag.md"), eTag: "" }],
      localPaths: [],
      basePaths: [],
      shouldSyncPath: () => true,
      isLargeFile: () => false,
    })[0];
    expect(candidate.availability).toBe("missing-version");
  });
});

describe("applyForcedRemoteDownloadPlan", () => {
  const remoteEntry = {
    path: "Inbox/a.md",
    driveId: "id:a",
    eTag: "etag:a",
    cTag: "ctag:a",
    size: 12,
    mtime: 1,
  };

  it("rewrites absent-local delete and conflict rows into downloads", () => {
    const items = [
      {
        type: SyncActionType.DeleteRemote,
        path: "Inbox/a.md",
        remote: remoteEntry,
        reason: PLAN_REASON.fileDeletedLocally,
      },
      {
        type: SyncActionType.Conflict,
        path: "Inbox/b.md",
        remote: { ...remoteEntry, path: "Inbox/b.md" },
        reason: PLAN_REASON.localDeletedRemoteModified,
      },
      {
        type: SyncActionType.Download,
        path: "Inbox/c.md",
        remote: { ...remoteEntry, path: "Inbox/c.md" },
      },
      {
        type: SyncActionType.SkipLargeFile,
        path: "Inbox/large.bin",
        remote: { ...remoteEntry, path: "Inbox/large.bin" },
      },
    ] as unknown as SyncPlanItem[];

    const rewritten = applyForcedRemoteDownloadPlan(
      items,
      new Set([
        "Inbox/a.md",
        "Inbox/b.md",
        "Inbox/c.md",
        "Inbox/large.bin",
      ]),
    );

    expect(rewritten.map((item) => item.type)).toEqual([
      SyncActionType.Download,
      SyncActionType.Download,
      SyncActionType.Download,
      SyncActionType.Download,
    ]);
    expect(rewritten[0].remote).toBe(remoteEntry);
  });

  it("can force a remote-only over-limit skip when the planner kept its remote facts", () => {
    const remoteEntry = {
      path: "PDF/book.pdf",
      driveId: "id:pdf",
      eTag: "etag:pdf",
      cTag: "ctag:pdf",
      size: 4096,
      mtime: 1,
    };
    const generated = generateFileDecisionPlanV2({
      localEntries: [],
      remoteEntries: [remoteEntry] as never,
      baseEntries: [],
      skippedLarge: [],
      configDir: ".obsidian",
      maxFileSizeBytes: 1024,
    });
    expect(generated.items[0]).toMatchObject({
      type: SyncActionType.SkipLargeFile,
      path: "PDF/book.pdf",
      remote: remoteEntry,
    });

    const rewritten = applyForcedRemoteDownloadPlan(
      generated.items,
      new Set(["PDF/book.pdf"]),
    );
    expect(rewritten[0]).toMatchObject({
      type: SyncActionType.Download,
      path: "PDF/book.pdf",
      remote: remoteEntry,
    });
  });

  it("never overwrites a path that still has local content", () => {
    const item = {
      type: SyncActionType.Conflict,
      path: "Inbox/a.md",
      remote: remoteEntry,
      local: { path: "Inbox/a.md" },
      reason: PLAN_REASON.bothSidesModified,
    } as unknown as SyncPlanItem;

    const rewritten = applyForcedRemoteDownloadPlan(
      [item],
      new Set(["Inbox/a.md"]),
    );
    expect(rewritten[0]).toBe(item);
  });

  it("leaves unselected and non-downloadable rows untouched", () => {
    const selected = {
      type: SyncActionType.Upload,
      path: "Inbox/upload.md",
      local: { path: "Inbox/upload.md" },
    } as unknown as SyncPlanItem;
    const unselected = {
      type: SyncActionType.DeleteRemote,
      path: "Inbox/other.md",
      remote: remoteEntry,
    } as unknown as SyncPlanItem;

    const rewritten = applyForcedRemoteDownloadPlan(
      [selected, unselected],
      new Set(["Inbox/upload.md"]),
    );
    expect(rewritten[0]).toBe(selected);
    expect(rewritten[1]).toBe(unselected);
  });
});
