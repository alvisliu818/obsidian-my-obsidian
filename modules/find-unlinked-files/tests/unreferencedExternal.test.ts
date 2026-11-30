import { describe, expect, it } from 'vitest';
import { extractOrgLinkTargets } from '../src/unreferencedCore';
import { isAbsInside, normalizeAbsPath } from '../src/unreferencedExternal';

describe('normalizeAbsPath', () => {
  it('盘符、反斜杠、.. 与尾斜杠归一', () => {
    expect(normalizeAbsPath('E:\\HOME\\Notes\\..\\Other\\a.md')).toBe('E:/HOME/Other/a.md');
    expect(normalizeAbsPath('e:/home//n/./x/')).toBe('e:/home/n/x');
    expect(normalizeAbsPath('/home/alvis/./x/../y')).toBe('/home/alvis/y');
    expect(normalizeAbsPath('\\\\NAS\\share\\Notes\\a.md')).toBe('//NAS/share/Notes/a.md');
  });
});

describe('isAbsInside', () => {
  it('忽略大小写并按整段匹配', () => {
    expect(isAbsInside('E:/HOME/Notes/A.md', 'e:/home/notes')).toBe(true);
    expect(isAbsInside('E:/HOME/NotesX/A.md', 'E:/HOME/Notes')).toBe(false);
    expect(isAbsInside('E:/HOME/Notes', 'E:/HOME/Notes')).toBe(true);
  });
});

describe('extractOrgLinkTargets', () => {
  it('org 双括号链接只取目标，普通 wiki 链接不重复', () => {
    expect(extractOrgLinkTargets('[[Target][desc]] 与 [[Other][x]]')).toEqual([
      'Target',
      'Other',
    ]);
  });
});
