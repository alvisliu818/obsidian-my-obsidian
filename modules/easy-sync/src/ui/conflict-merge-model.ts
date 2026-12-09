/**
 * Conflict text merge model.
 *
 * The conflict detail view already renders a read-only line diff. This model
 * turns the same line-level evidence into selectable hunks so the user can
 * build one merged version without leaving Obsidian. It never writes or
 * uploads by itself; `conflict-merge-modal` owns the user action and the
 * executor owns the safe local/remote commit.
 */

import { computeDiff } from "./diff-engine";

export type ConflictMergeChoice = "local" | "remote";

export interface ConflictMergeHunk {
  /** `same` is context that both sides share and cannot be selected. */
  type: "same" | "change";
  /** Lines from the local side (equal lines for `same`). */
  left: string[];
  /** Lines from the cloud side (equal lines for `same`). */
  right: string[];
}

export interface ConflictMergeModel {
  hunks: ConflictMergeHunk[];
  /** True when the diff core could not prove a complete line alignment. */
  truncated: boolean;
  changeCount: number;
  localTotalLines: number;
  remoteTotalLines: number;
}

/**
 * Build merge hunks from local/cloud text. Consecutive added/removed lines
 * form one change hunk; equal runs stay as context. The diff engine's
 * truncation signal is preserved instead of pretending the visible sample is
 * the whole file.
 */
export function buildConflictMergeModel(
  localText: string,
  remoteText: string,
  maxTotalLines = 4000,
): ConflictMergeModel {
  const diff = computeDiff(localText, remoteText, maxTotalLines);
  const localLines = localText.split("\n");
  const remoteLines = remoteText.split("\n");
  if (diff.truncated) {
    return {
      hunks: [],
      truncated: true,
      changeCount: 0,
      localTotalLines: diff.localTotalLines ?? localLines.length,
      remoteTotalLines: diff.remoteTotalLines ?? remoteLines.length,
    };
  }

  const hunks: ConflictMergeHunk[] = [];
  let left: string[] = [];
  let right: string[] = [];
  const flushChange = (): void => {
    if (left.length === 0 && right.length === 0) return;
    hunks.push({ type: "change", left, right });
    left = [];
    right = [];
  };

  for (const line of diff.lines) {
    if (line.type === "equal") {
      flushChange();
      const last = hunks[hunks.length - 1];
      if (last?.type === "same") {
        last.left.push(line.text);
        last.right.push(line.text);
      } else {
        hunks.push({ type: "same", left: [line.text], right: [line.text] });
      }
    } else if (line.type === "removed") {
      left.push(line.text);
    } else {
      right.push(line.text);
    }
  }
  flushChange();

  let changeCount = 0;
  for (const hunk of hunks) {
    if (hunk.type === "change") changeCount++;
  }

  return {
    hunks,
    truncated: false,
    changeCount,
    localTotalLines: localLines.length,
    remoteTotalLines: remoteLines.length,
  };
}

/**
 * Materialize a merged text from one choice per hunk. Same runs always keep
 * shared lines; a change hunk takes the selected side. Missing choices fall
 * back to local, matching the modal's initial state.
 */
export function mergeConflictModel(
  model: ConflictMergeModel,
  choices: readonly ConflictMergeChoice[],
): string {
  const out: string[] = [];
  for (let i = 0; i < model.hunks.length; i++) {
    const hunk = model.hunks[i];
    if (hunk.type === "same" || choices[i] !== "remote") {
      out.push(...hunk.left);
    } else {
      out.push(...hunk.right);
    }
  }
  return out.join("\n");
}
