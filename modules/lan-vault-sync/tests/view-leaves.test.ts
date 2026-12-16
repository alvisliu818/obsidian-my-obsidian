import { describe, expect, it } from "vitest";
import { findLeafOfType, findLeavesOfType } from "../src/view-leaves";

function leaf(type: string, viewType?: string) {
  return {
    getViewState: () => ({ type }),
    view: viewType ? { getViewType: () => viewType } : null,
  };
}

function workspace(leaves: unknown[], getLeavesOfType: () => unknown[] = () => []) {
  return {
    iterateAllLeaves: (cb: (l: unknown) => void) => leaves.forEach(cb),
    getLeavesOfType,
  } as never;
}

describe("findLeavesOfType", () => {
  it("finds saved tabs that getLeavesOfType misses (deferred leaves)", () => {
    const deferred = leaf("lan-vault-sync-view");
    const markdown = leaf("markdown", "markdown");
    const ws = workspace([deferred, markdown]);
    expect(findLeavesOfType(ws, "lan-vault-sync-view")).toEqual([deferred]);
    expect(findLeafOfType(ws, "lan-vault-sync-view")).toBe(deferred);
  });

  it("falls back to the live view type when no saved state is readable", () => {
    const live = { getViewState: () => { throw new Error("unloaded"); }, view: { getViewType: () => "lan-vault-sync-view" } };
    const ws = workspace([live]);
    expect(findLeavesOfType(ws, "lan-vault-sync-view")).toEqual([live]);
  });

  it("falls back to getLeavesOfType when iterateAllLeaves is unavailable", () => {
    const one = leaf("lan-vault-sync-view");
    const ws = { getLeavesOfType: () => [one] } as never;
    expect(findLeavesOfType(ws, "lan-vault-sync-view")).toEqual([one]);
  });
});