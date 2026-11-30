import { describe, expect, it } from 'vitest';

import { isNoteInRelativeAttachmentLinkFolder } from '../src/relative-attachment-link-folders.ts';

describe('isNoteInRelativeAttachmentLinkFolder', () => {
  it('matches the configured folder itself', () => {
    expect(isNoteInRelativeAttachmentLinkFolder(['Tine/pages'], 'Tine/pages')).toBe(true);
  });

  it('matches every folder below the configured folder', () => {
    expect(isNoteInRelativeAttachmentLinkFolder(['Tine/pages'], 'Tine/pages/2026/Q1')).toBe(true);
  });

  it('does not match a sibling with a common prefix', () => {
    expect(isNoteInRelativeAttachmentLinkFolder(['Tine/pages'], 'Tine/pages-old')).toBe(false);
  });

  it('normalizes case, slashes and a trailing slash', () => {
    expect(isNoteInRelativeAttachmentLinkFolder(['\\TINE\\Pages\\'], 'tine/pages/sub')).toBe(true);
  });

  it('ignores blank rows so an unfinished row has no effect', () => {
    expect(isNoteInRelativeAttachmentLinkFolder(['', '  '], 'Tine/pages')).toBe(false);
  });

  it('matches when any configured folder applies', () => {
    expect(isNoteInRelativeAttachmentLinkFolder(['Journal', 'Tine/pages'], 'Tine/pages/sub')).toBe(true);
  });

  it('does not match an unrelated folder', () => {
    expect(isNoteInRelativeAttachmentLinkFolder(['Tine/pages'], 'Projects')).toBe(false);
  });

  it('does not match a root-level note', () => {
    expect(isNoteInRelativeAttachmentLinkFolder(['Tine/pages'], '')).toBe(false);
  });
});
