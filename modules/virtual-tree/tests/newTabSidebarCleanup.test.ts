/** 侧栏残留「新标签页」清理：只清侧栏、且同组还有其他叶子的空标签。 */
import { describe, expect, it, vi } from 'vitest';
import { closeStrayEmptySidebarTabs } from '../src/panels/newTab';

function emptyLeaf(rootClasses: string[], siblings: number) {
  const detach = vi.fn();
  const classes = new Set(rootClasses);
  const leaf = {
    detach,
    getRoot: () => ({
      containerEl: { classList: { contains: (c: string) => classes.has(c) } },
    }),
    parent: { children: Array.from({ length: siblings }, () => ({})) },
  };
  return { leaf, detach };
}

function appWith(leaves: unknown[]) {
  return { workspace: { getLeavesOfType: () => leaves } } as never;
}

describe('closeStrayEmptySidebarTabs', () => {
  it('清理左/右抽屉里的空标签（同组还有别的叶子）', () => {
    const left = emptyLeaf(['workspace-drawer', 'mod-primary', 'mod-left'], 4);
    const right = emptyLeaf(['workspace-drawer', 'mod-secondary', 'mod-right'], 2);
    const n = closeStrayEmptySidebarTabs(appWith([left.leaf, right.leaf]));
    expect(n).toBe(2);
    expect(left.detach).toHaveBeenCalledOnce();
    expect(right.detach).toHaveBeenCalledOnce();
  });

  it('主区空标签不动', () => {
    const main = emptyLeaf(['workspace-split', 'mod-root'], 3);
    const n = closeStrayEmptySidebarTabs(appWith([main.leaf]));
    expect(n).toBe(0);
    expect(main.detach).not.toHaveBeenCalled();
  });

  it('侧栏组里只剩这一个叶子时不动，避免把整组拆没', () => {
    const only = emptyLeaf(['workspace-drawer', 'mod-left'], 1);
    const n = closeStrayEmptySidebarTabs(appWith([only.leaf]));
    expect(n).toBe(0);
    expect(only.detach).not.toHaveBeenCalled();
  });
});
