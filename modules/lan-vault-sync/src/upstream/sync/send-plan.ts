/**
 * What a right-click "send to device" action would carry.
 *
 * The realtime engine already knows which paths a connection may carry and
 * how large a peer accepts. This module keeps those rules pure so the context
 * menu can explain a disabled target without starting a transfer, and the
 * send path can use the exact same plan.
 */

import { inScope, type SyncScope } from "./sync-scope";

export type LanSendNode =
  | { kind: "file"; path: string; size: number }
  | { kind: "folder"; path: string; children: readonly LanSendNode[] };

export type LanSendSkipReason =
  | "internal"
  | "outside-scope"
  | "local-limit"
  | "peer-limit";

export interface LanSendSkip {
  path: string;
  reason: LanSendSkipReason;
}

export interface LanSendPlan {
  /** Set when the selected root itself cannot go to this peer. */
  blocked?: "internal" | "outside-scope";
  /** Parent-first, including the selected folder itself. */
  folders: string[];
  files: string[];
  skipped: LanSendSkip[];
}

export interface LanSendLimits {
  scope: SyncScope;
  /** 0 = no local limit. */
  localMaxBytes: number;
  /** 0 = the peer accepts any size. */
  peerMaxBytes: number;
  isInternal: (path: string) => boolean;
}

function fileSkipReason(
  node: Extract<LanSendNode, { kind: "file" }>,
  limits: LanSendLimits,
): LanSendSkipReason | null {
  if (limits.isInternal(node.path)) return "internal";
  if (!inScope(node.path, limits.scope)) return "outside-scope";
  if (limits.localMaxBytes > 0 && node.size > limits.localMaxBytes) {
    return "local-limit";
  }
  if (limits.peerMaxBytes > 0 && node.size > limits.peerMaxBytes) {
    return "peer-limit";
  }
  return null;
}

/**
 * Plan a send. A selected folder always contributes its own folder entry, so
 * an empty folder can still be created on the peer. Files that cannot cross
 * are reported instead of silently disappearing from the notice.
 */
export function buildLanSendPlan(
  root: LanSendNode,
  limits: LanSendLimits,
): LanSendPlan {
  const plan: LanSendPlan = { folders: [], files: [], skipped: [] };

  if (limits.isInternal(root.path)) {
    plan.blocked = "internal";
    return plan;
  }
  if (!inScope(root.path, limits.scope)) {
    plan.blocked = "outside-scope";
    return plan;
  }

  const visit = (node: LanSendNode): void => {
    if (node.kind === "folder") {
      plan.folders.push(node.path);
      for (const child of node.children) {
        if (child.kind === "folder" && limits.isInternal(child.path)) {
          plan.skipped.push({ path: child.path, reason: "internal" });
          continue;
        }
        visit(child);
      }
      return;
    }

    const reason = fileSkipReason(node, limits);
    if (reason) {
      plan.skipped.push({ path: node.path, reason });
      return;
    }
    plan.files.push(node.path);
  };

  visit(root);
  return plan;
}

/** Whether any file or folder in the plan would actually be sent. */
export function lanSendPlanHasPayload(plan: LanSendPlan): boolean {
  return plan.files.length > 0 || plan.folders.length > 0;
}
