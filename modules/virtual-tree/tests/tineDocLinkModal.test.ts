import { describe, expect, it } from 'vitest';
import {
  listTineDocCandidates,
  nextTineLinkFileName,
  sanitizeTineDocName,
} from '../src/panels/tineDocLinkModal';

describe('Tine 文档链接文件命名', () => {
  it('非法字符替换为下划线并去掉 .md', () => {
    expect(sanitizeTineDocName('a/b:c*d?.md')).toBe('a_b_c_d_');
    expect(sanitizeTineDocName('  Tine/pages/sqlalchemy  ')).toBe('Tine_pages_sqlalchemy');
  });

  it('空名兜底、尾部点和空格裁掉、超长截断', () => {
    expect(sanitizeTineDocName('   ')).toBe('未命名文档');
    expect(sanitizeTineDocName('abc. . ')).toBe('abc');
    expect(sanitizeTineDocName('x'.repeat(120)).length).toBe(80);
  });

  it('重名自动加 (2)/(3)', () => {
    const taken = new Set(['笔记.tinelink', '笔记 (2).tinelink']);
    expect(nextTineLinkFileName('笔记', (name) => taken.has(name))).toBe('笔记 (3).tinelink');
    expect(nextTineLinkFileName('全新', (name) => taken.has(name))).toBe('全新.tinelink');
  });
});

describe('选择已有 Tine 文档', () => {
  const files = [
    { path: 'notes/pages/b.md', basename: 'b', stat: { mtime: 10 } },
    { path: 'notes/pages/a.md', basename: 'a', stat: { mtime: 20 } },
    { path: 'other/sqlalchemy.md', basename: 'sqlalchemy', stat: { mtime: 5 } },
  ] as never[];
  const app = { vault: { getMarkdownFiles: () => files } } as never;

  it('按修改时间倒序并支持标题/路径匹配', () => {
    expect(listTineDocCandidates(app, '').map((f) => (f as unknown as { basename: string }).basename))
      .toEqual(['a', 'b', 'sqlalchemy']);
    expect(listTineDocCandidates(app, 'notes/PAGES').map((f) => (f as unknown as { basename: string }).basename))
      .toEqual(['a', 'b']);
    expect(listTineDocCandidates(app, 'sqlalchemy').map((f) => (f as unknown as { basename: string }).basename))
      .toEqual(['sqlalchemy']);
  });
});