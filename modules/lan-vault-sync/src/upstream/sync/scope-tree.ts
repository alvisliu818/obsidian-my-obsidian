/**
 * The tree of files and folders LAN Sync takes part with.
 *
 * It is built from the same rules as the sync engine: settings.syncFolder,
 * ignoredPaths, the send size limit, and the external roots. It never hashes
 * file contents, so opening it stays cheap on a large vault.
 */

import { TFolder, TFile, type Vault } from "obsidian";
import type { ExternalSyncService } from "../external/external-sync-service";
import type {
  LANSyncSettings,
  SyncScopeFileNode,
  SyncScopeFolderNode,
  SyncScopeNode,
  SyncScopeTree,
} from "../types";
import { FileFilter } from "../watcher/file-filter";
import { normalizeSyncFolder } from "../sync/sync-scope";

export interface SyncScopeDeps {
  vault: Vault;
  settings: LANSyncSettings;
  external?: ExternalSyncService | null;
}

export async function buildSyncScopeTree(deps: SyncScopeDeps): Promise<SyncScopeTree> {
  const { vault, settings, external } = deps;
  const scope = normalizeSyncFolder(settings.syncFolder ?? "");
  const filter = new FileFilter(
    settings.ignoredPaths,
    settings.syncFolder ?? "",
    settings.maxFileSizeMB ?? 0,
    [external?.getMobileMountPrefix() ?? ""].filter(Boolean),
    settings.allowedExtensions ?? [],
  );

  let roots: SyncScopeNode[] = [];
  let fileCount = 0;
  let folderCount = 0;

  if (scope !== null) {
    const start = scope === ""
      ? vault.getRoot()
      : vault.getAbstractFileByPath(scope);
    if (start instanceof TFolder) {
      if (scope === "") {
        // The whole vault: show its top-level folders and files, not a
        // synthetic "vault root" row.
        for (const child of start.children) {
          const node = _vaultNode(child, filter);
          if (!node) continue;
          roots.push(node);
          if (node.kind === "folder") {
            fileCount += node.fileCount;
            folderCount += node.folderCount;
          } else {
            fileCount++;
          }
        }
      } else {
        const node = _vaultNode(start, filter, true);
        if (node && node.kind === "folder") {
          roots.push(node);
          fileCount = node.fileCount;
          folderCount = node.folderCount;
        }
      }
    }
  }

  if (external) {
    const externalRoots = await external.listTree();
    for (const node of externalRoots) {
      roots.push(node);
      if (node.kind === "folder") {
        fileCount += node.fileCount;
        folderCount += node.folderCount;
      }
    }
  }

  roots.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    scope,
    scopeLabel: scope !== null && scope !== "" ? settings.syncFolder.trim() : undefined,
    roots,
    fileCount,
    folderCount,
    generatedAt: Date.now(),
  };
}

function _vaultNode(
  file: TFolder | TFile,
  filter: FileFilter,
  force = false,
): SyncScopeNode | null {
  if (file instanceof TFile) {
    if (!force && filter.shouldIgnoreFile(file.path, file.stat.size)) return null;
    return {
      kind: "file",
      name: file.name,
      path: file.path,
      size: file.stat.size,
    } satisfies SyncScopeFileNode;
  }

  if (!force && filter.shouldIgnore(file.path)) return null;
  const children: SyncScopeNode[] = [];
  for (const child of file.children) {
    const node = _vaultNode(child, filter);
    if (node) children.push(node);
  }
  children.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  let fileCount = 0;
  let folderCount = 1;
  for (const child of children) {
    if (child.kind === "folder") {
      fileCount += child.fileCount;
      folderCount += child.folderCount;
    } else {
      fileCount++;
    }
  }
  return {
    kind: "folder",
    name: file.name,
    path: file.path,
    children,
    fileCount,
    folderCount,
  } satisfies SyncScopeFolderNode;
}
