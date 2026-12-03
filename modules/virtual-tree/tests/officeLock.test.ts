// Office/LibreOffice 临时锁文件识别：虚拟树与库记录共用同一套判定。
import { describe, expect, it } from 'vitest';
import { isOfficeLockFileName, isOfficeLockPath } from '../../shared/officeLock';
import { filterOfficeLocks } from '../src/features/mountFilter';

describe('isOfficeLockFileName', () => {
  it('识别 Word / Excel / PowerPoint 的 ~$ 锁文件', () => {
    expect(isOfficeLockFileName('~$谷大模型技术之大模型微调.docx')).toBe(true);
    expect(isOfficeLockFileName('~$预算.xlsx')).toBe(true);
    expect(isOfficeLockFileName('~$汇报.pptx')).toBe(true);
  });

  it('识别 LibreOffice 的 .~lock...# 锁文件', () => {
    expect(isOfficeLockFileName('.~lock.年度计划.odt#')).toBe(true);
    expect(isOfficeLockFileName('.~lock.表格.xlsx#')).toBe(true);
  });

  it('不误伤普通文件', () => {
    expect(isOfficeLockFileName('谷大模型技术之大模型微调.docx')).toBe(false);
    expect(isOfficeLockFileName('~备份.docx')).toBe(false);
    expect(isOfficeLockFileName('.~lock.没有结尾井号.odt')).toBe(false);
    expect(isOfficeLockFileName('笔记.md')).toBe(false);
  });
});

describe('isOfficeLockPath', () => {
  it('按路径最后一段判定', () => {
    expect(isOfficeLockPath('260817/1.笔记/~$谷大模型技术之大模型微调.docx')).toBe(true);
    expect(isOfficeLockPath('260817/1.笔记/谷大模型技术之大模型微调.docx')).toBe(false);
    expect(isOfficeLockPath('a/.~lock.计划.odt#')).toBe(true);
  });
});

describe('filterOfficeLocks(虚拟树在 diffLayer 前剔除锁文件)', () => {
  const entries = [
    { name: '笔记.md', isDir: false },
    { name: '~$稿.docx', isDir: false },
    { name: '.~lock.表.ods#', isDir: false },
    { name: '附件', isDir: true },
  ];

  it('开启时删掉锁文件，保留普通文件和目录', () => {
    expect(filterOfficeLocks(entries, true).map((e) => e.name)).toEqual(['笔记.md', '附件']);
  });

  it('关闭时原样返回，普通文件不受影响', () => {
    expect(filterOfficeLocks(entries, false)).toEqual(entries);
  });
});

