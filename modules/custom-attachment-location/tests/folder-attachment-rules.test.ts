import { describe, expect, it } from 'vitest';

import {
  findFolderAttachmentRule,
  normalizeFolderAttachmentRulePath
} from '../src/folder-attachment-rules.ts';

describe('normalizeFolderAttachmentRulePath', () => {
  it('normalizes separators and surrounding slashes', () => {
    expect(normalizeFolderAttachmentRulePath('  Projects\\\\2026\\\\ ')).toBe('Projects/2026');
    expect(normalizeFolderAttachmentRulePath('/Projects//2026/')).toBe('Projects/2026');
  });

  it('treats dot as the vault root', () => {
    expect(normalizeFolderAttachmentRulePath('.')).toBe('');
  });
});

describe('findFolderAttachmentRule', () => {
  const rules = [
    { attachmentFolderPath: './assets/{{noteFileName}}', folderPath: 'Projects' },
    { attachmentFolderPath: 'Attachments/{{noteFileName}}', folderPath: 'Projects/2026' }
  ];

  it('matches the note folder itself', () => {
    expect(findFolderAttachmentRule(rules, 'Projects')).toBe(rules[0]);
  });

  it('matches a subfolder', () => {
    expect(findFolderAttachmentRule(rules, 'Projects/Notes')).toBe(rules[0]);
  });

  it('prefers the longest matching folder', () => {
    expect(findFolderAttachmentRule(rules, 'Projects/2026/Notes')).toBe(rules[1]);
  });

  it('matches case-insensitively', () => {
    expect(findFolderAttachmentRule(rules, 'projects/2026')).toBe(rules[1]);
  });

  it('does not match a sibling with the same prefix', () => {
    expect(findFolderAttachmentRule(rules, 'Projects-old')).toBeUndefined();
  });

  it('ignores empty folders and empty templates', () => {
    expect(
      findFolderAttachmentRule(
        [
          { attachmentFolderPath: './assets', folderPath: '' },
          { attachmentFolderPath: '   ', folderPath: 'Notes' }
        ],
        'Notes'
      )
    ).toBeUndefined();
  });
});
