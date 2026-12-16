import type { Workspace, WorkspaceLeaf } from "obsidian";

/**
 * Every leaf of a view type, deferred tabs included.
 *
 * `workspace.getLeavesOfType` only sees views that already exist; a tab
 * restored in the background is still a placeholder and is missed. Code that
 * asked it "is this panel open?" then opened another one on every launch,
 * which on the phone showed up as several "LAN Sync" tabs in the sidebar.
 * `getViewState()` reads the type the tab was saved as, which is there for
 * deferred leaves too.
 */
export function findLeavesOfType(workspace: Workspace, type: string): WorkspaceLeaf[] {
  const found: WorkspaceLeaf[] = [];
  const visit = (leaf: WorkspaceLeaf): void => {
    let kind: string | undefined;
    try {
      kind = leaf.getViewState?.()?.type;
    } catch {
      /* a leaf being torn down */
    }
    if (!kind) {
      try {
        kind = leaf.view?.getViewType?.();
      } catch {
        /* a leaf being torn down */
      }
    }
    if (kind === type) found.push(leaf);
  };
  const all = workspace as unknown as {
    iterateAllLeaves?: (cb: (leaf: WorkspaceLeaf) => void) => void;
  };
  if (typeof all.iterateAllLeaves === "function") all.iterateAllLeaves(visit);
  else for (const leaf of workspace.getLeavesOfType(type) ?? []) found.push(leaf);
  return found;
}

/** The first leaf of a view type, deferred ones included. */
export function findLeafOfType(workspace: Workspace, type: string): WorkspaceLeaf | undefined {
  return findLeavesOfType(workspace, type)[0];
}