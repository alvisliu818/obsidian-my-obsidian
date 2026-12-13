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

  it('keeps only allowed file types, without filtering folders', () => {
    const filter = new FileFilter([], '260817', 0, [], ['md', '.PNG', 'docx', 'ts']);
    expect(filter.shouldIgnoreFile('260817/note.md', 10)).toBe(false);
    expect(filter.shouldIgnoreFile('260817/image.PNG', 10)).toBe(false);
    expect(filter.shouldIgnoreFile('260817/doc.docx', 10)).toBe(false);
    expect(filter.shouldIgnoreFile('260817/app.ts', 10)).toBe(false);
    expect(filter.shouldIgnoreFile('260817/video.mp4', 10)).toBe(true);
    expect(filter.shouldIgnoreFile('260817/archive.zip', 10)).toBe(true);
    // Folder scope rules stay independent from the extension allow-list.
    expect(filter.shouldIgnore('260817/subfolder')).toBe(false);
  });

  it('supports bare file names in the allow-list', () => {
    const filter = new FileFilter([], '', 0, [], ['dockerfile', 'makefile']);
    expect(filter.shouldIgnoreFile('Dockerfile', 10)).toBe(false);
    expect(filter.shouldIgnoreFile('Makefile', 10)).toBe(false);
    expect(filter.shouldIgnoreFile('README', 10)).toBe(true);
  });
});
