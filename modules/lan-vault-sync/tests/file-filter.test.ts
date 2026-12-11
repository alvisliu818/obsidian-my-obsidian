import { beforeAll, describe, expect, it } from 'vitest';

let FileFilter: typeof import('../src/upstream/watcher/file-filter').FileFilter;

beforeAll(async () => {
  // types.ts checks window.require while picking a mobile receive default.
  (globalThis as unknown as { window: Record<string, unknown> }).window = {};
  ({ FileFilter } = await import('../src/upstream/watcher/file-filter'));
});

describe('FileFilter', () => {
  it('keeps the path and scope rules', () => {
    const filter = new FileFilter(['.obsidian/', 'notes/private/'], 'notes');
    expect(filter.shouldIgnore('notes/a.md')).toBe(false);
    expect(filter.shouldIgnore('notes/private/x.md')).toBe(true);
    expect(filter.shouldIgnore('other/a.md')).toBe(true);
  });

  it('drops files over the send limit and keeps the boundary', () => {
    const filter = new FileFilter([], '', 1);
    expect(filter.isWithinMaxFileSize(1024 * 1024)).toBe(true);
    expect(filter.isWithinMaxFileSize(1024 * 1024 + 1)).toBe(false);
    expect(filter.shouldIgnoreFile('a.bin', 1024 * 1024 + 1)).toBe(true);
    expect(filter.shouldIgnoreFile('a.bin', 10)).toBe(false);
  });

  it('treats 0 as no send limit', () => {
    const filter = new FileFilter([], '', 0);
    expect(filter.isWithinMaxFileSize(10 * 1024 * 1024 * 1024)).toBe(true);
  });
});
