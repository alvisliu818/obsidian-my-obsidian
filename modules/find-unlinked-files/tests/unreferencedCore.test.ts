import { describe, expect, it } from 'vitest';
import {
  cleanLinkTarget,
  extractCanvasLinkTexts,
  extractLinkTargets,
  folderDisplayName,
  formatBytes,
  isPathInFolder,
  normalizeFolderPath,
  previewKindOf,
} from '../src/unreferencedCore';

describe('normalizeFolderPath', () => {
  it('把反斜杠、重复斜杠与 . 段归一', () => {
    expect(normalizeFolderPath('  Notes\\Sub//./Deep/  ')).toBe('Notes/Sub/Deep');
  });

  it('库根的各种写法统一为 ""', () => {
    expect(normalizeFolderPath('')).toBe('');
    expect(normalizeFolderPath('/')).toBe('');
    expect(normalizeFolderPath('.')).toBe('');
    expect(normalizeFolderPath('  ')).toBe('');
  });
});

describe('isPathInFolder', () => {
  it('库根匹配所有文件', () => {
    expect(isPathInFolder('A/B.md', '')).toBe(true);
  });

  it('只匹配前缀整段，不做 A 与 AB 的误判', () => {
    expect(isPathInFolder('Notes/a.md', 'Notes')).toBe(true);
    expect(isPathInFolder('Notes/Deep/a.md', 'Notes')).toBe(true);
    expect(isPathInFolder('Notes2/a.md', 'Notes')).toBe(false);
    expect(isPathInFolder('Other/Notes/a.md', 'Notes')).toBe(false);
  });
});

describe('folderDisplayName', () => {
  it('取末段，库根显示「库根」', () => {
    expect(folderDisplayName('')).toBe('库根');
    expect(folderDisplayName('Notes/Deep')).toBe('Deep');
  });
});

describe('previewKindOf', () => {
  it('按扩展名分流预览方式', () => {
    expect(previewKindOf('md')).toBe('text');
    expect(previewKindOf('PNG')).toBe('image');
    expect(previewKindOf('mp3')).toBe('audio');
    expect(previewKindOf('mp4')).toBe('video');
    expect(previewKindOf('pdf')).toBe('unsupported');
    expect(previewKindOf('')).toBe('text');
  });
});

describe('formatBytes', () => {
  it('B/KB/MB 进位与小数位', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
    expect(formatBytes(-1)).toBe('—');
  });
});

describe('extractLinkTargets', () => {
  it('抓 wiki 链接与 Markdown 链接（含图片）', () => {
    const text = '看 [[笔记A]] 和 [外链](https://x.test/a)，图 ![img](Pics/a.png)';
    expect(extractLinkTargets(text)).toEqual(['笔记A', 'https://x.test/a', 'Pics/a.png']);
  });
});

describe('extractCanvasLinkTexts', () => {
  it('file 节点取 file，text 节点扫链接，group 节点忽略', () => {
    const json = JSON.stringify({
      nodes: [
        { id: '1', type: 'file', file: 'Notes/target.md' },
        { id: '2', type: 'text', text: '引用 [[另一篇]] 与 [x](Assets/a.png)' },
        { id: '3', type: 'group', label: 'g' },
        { id: '4', type: 'file' },
      ],
    });
    expect(extractCanvasLinkTexts(json)).toEqual([
      'Notes/target.md',
      '另一篇',
      'Assets/a.png',
    ]);
  });

  it('JSON 损坏或无 nodes 时返回空数组', () => {
    expect(extractCanvasLinkTexts('not json')).toEqual([]);
    expect(extractCanvasLinkTexts('{"nodes":1}')).toEqual([]);
    expect(extractCanvasLinkTexts('null')).toEqual([]);
  });
});

describe('cleanLinkTarget', () => {
  it('剥别名、锚点、尖括号与空白', () => {
    expect(cleanLinkTarget('Notes/a.md#H|别名')).toBe('Notes/a.md');
    expect(cleanLinkTarget('<Pics/a.png>')).toBe('Pics/a.png');
    expect(cleanLinkTarget('  b  ')).toBe('b');
  });
});
