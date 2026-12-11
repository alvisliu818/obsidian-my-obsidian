/**
 * "云端独有文件" panel backend.
 *
 * The panel answers one question against fresh cloud truth: which remote files
 * have no local counterpart at all? It deliberately builds that list from a
 * full delta projection instead of the committed remote index, because the
 * whole point is to expose files that a previous round has never seen. Local
 * presence is read from the vault's loaded file tree (folders count as an
 * occupied path), and base entries only decorate the row ("restore" vs. "new").
 *
 * The selection is handed to an ordinary sync round through
 * `SyncRunOptions.forcedDownloadPaths`; the canonical finalizer rewrites those
 * exact absent-local rows to `Download` before tokens are bound. Downloads,
 * receipts, checkpoints and baseline commits therefore stay on the existing
 * execution path — this module never writes local files itself.
 */

import type { DriveItem } from "../onedrive/types";
import {
  buildRemoteIndexV2,
  selectFilesRootDescendantsV2,
} from "./remote-index-v2";

export type RemoteOnlyFileAvailability =
  | "eligible"
  | "out-of-scope"
  | "too-large"
  | "missing-version";

export interface RemoteOnlyRemoteFile {
  /** Vault-relative path, forward slashes. */
  path: string;
  /** Remote item identity (driveItem id under OneDrive). */
  driveId: string;
  /** Remote version token; a row without one cannot be baselined safely. */
  eTag: string;
  size: number;
  mtime: number;
}

export interface RemoteOnlyFileCandidate extends RemoteOnlyRemoteFile {
  availability: RemoteOnlyFileAvailability;
  /** Whether the panel may select this row. Out-of-scope and version-less
   *  rows stay visible but unselectable; over-limit rows are selectable
   *  because this is an explicit, one-file-at-a-time manual restore. */
  selectable: boolean;
  /** A committed base entry exists: the local file was synced before and is
   *  currently absent, so downloading is a restore rather than a first copy. */
  hadBaseline: boolean;
}

export interface CollectRemoteOnlyFileCandidatesInput {
  remoteFiles: readonly RemoteOnlyRemoteFile[];
  /** Every loaded vault path, files and folders. */
  localPaths: Iterable<string>;
  /** Committed baseline paths. */
  basePaths: Iterable<string>;
  shouldSyncPath: (path: string) => boolean;
  isLargeFile: (path: string, size: number) => boolean;
}

function pathKey(path: string): string {
  return path.normalize("NFC").toLocaleLowerCase("en-US");
}

/** Project a raw delta page set into current remote file facts. */
export function projectRemoteOnlyFilesFromDelta(
  deltaItems: readonly DriveItem[],
  filesRootId: string,
): RemoteOnlyRemoteFile[] {
  const latest = new Map<string, DriveItem>();
  for (const item of deltaItems) latest.set(item.id, item);
  const liveItems = [...latest.values()].filter((item) =>
    !item.deleted && Boolean(item.file || item.folder)
  );
  if (liveItems.length === 0) return [];
  const scoped = selectFilesRootDescendantsV2(liveItems, filesRootId);
  const { index, pathById } = buildRemoteIndexV2(
    scoped,
    filesRootId,
    null,
  );
  const files: RemoteOnlyRemoteFile[] = [];
  for (const node of Object.values(index.itemsById)) {
    if (node.kind !== "file") continue;
    const path = pathById.get(node.id);
    if (!path) continue;
    files.push({
      path,
      driveId: node.id,
      eTag: node.eTag ?? "",
      size: typeof node.size === "number" ? node.size : 0,
      mtime: typeof node.mtime === "number" ? node.mtime : 0,
    });
  }
  return files;
}

/**
 * Keep exactly the remote files with no occupied local path, then classify
 * each one for the panel. Out-of-scope and version-less rows stay visible but
 * unselectable: hiding them would make the OneDrive/local difference look
 * incomplete, while allowing a click would bypass the device's own scope and
 * version rules. Over-limit rows remain selectable on purpose: the ordinary
 * round gates them behind `maxFileSizeBytes`, but this panel is an explicit
 * per-file manual restore, and the forced download still commits a baseline so
 * the size gate cannot cause a re-download loop.
 */
export function collectRemoteOnlyFileCandidates(
  input: CollectRemoteOnlyFileCandidatesInput,
): RemoteOnlyFileCandidate[] {
  const local = new Set([...input.localPaths].map(pathKey));
  const base = new Set([...input.basePaths].map(pathKey));
  return input.remoteFiles
    .filter((file) => !local.has(pathKey(file.path)))
    .map((file): RemoteOnlyFileCandidate => {
      const availability: RemoteOnlyFileAvailability = file.eTag.length === 0
        ? "missing-version"
        : !input.shouldSyncPath(file.path)
          ? "out-of-scope"
          : input.isLargeFile(file.path, file.size)
            ? "too-large"
            : "eligible";
      return {
        ...file,
        availability,
        selectable: availability === "eligible" || availability === "too-large",
        hadBaseline: base.has(pathKey(file.path)),
      };
    })
    .sort((left, right) => {
      if (left.selectable !== right.selectable) {
        return left.selectable ? -1 : 1;
      }
      return left.path.localeCompare(right.path, "zh-Hans-CN", {
        sensitivity: "base",
      });
    });
}
