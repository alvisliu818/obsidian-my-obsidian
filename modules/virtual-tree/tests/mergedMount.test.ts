/**
 * 合并挂载的纯逻辑测试：目录叠加、同名文件先到先得、目录优先、冲突提示，
 * 以及 data.json 消毒时 merged 来源的最低要求。
 */
import { describe, expect, it } from 'vitest';
import { mergeOverlayLayers, mergedAbsForRel, mergedRemoteRel, pickMergedEntries } from '../src/features/mergedMount';
import type { ScanEntry } from '../src/features/mountFilter';
import { mountDisplayName, mountFrom, mergedSourcePaths } from '../src/types';

const entry = (rel: string, isDir: boolean, abs: string, size?: number): ScanEntry => ({
  rel,
  name: rel.slice(rel.lastIndexOf('/') + 1),
  isDir,
  abs,
  ...(size !== undefined ? { size } : {}),
});

describe('mergeOverlayLayers — 目录与文件叠加', () => {
  it('同名目录只出现一次，两个物理根都记录在 mergeRoots', () => {
    const { nodes, collisions } = mergeOverlayLayers([
      {
        root: 'D:\\A',
        entries: [entry('docs', true, 'D:\\A\\docs'), entry('readme.md', false, 'D:\\A\\readme.md')],
      },
      {
        root: 'E:\\B',
        entries: [entry('docs', true, 'E:\\B\\docs'), entry('notes.md', false, 'E:\\B\\notes.md')],
      },
    ]);

    const dir = nodes.find((n) => n.rel === 'docs');
    expect(dir?.isDir).toBe(true);
    expect(dir?.abs).toBe('D:\\A\\docs');
    expect(dir?.mergeRoots).toEqual(['D:\\A\\docs', 'E:\\B\\docs']);
    expect(dir?.children).toEqual([]);
    expect(nodes.map((n) => n.name)).toEqual(['docs', 'notes.md', 'readme.md']);
    expect(collisions).toBe(0);
  });

  it('同名文件按来源顺序保留第一个，另一个进入 shadowed', () => {
    const { nodes, collisions } = mergeOverlayLayers([
      { root: 'D:\\A', entries: [entry('same.md', false, 'D:\\A\\same.md', 11)] },
      { root: 'E:\\B', entries: [entry('same.md', false, 'E:\\B\\same.md', 22)] },
    ]);

    expect(nodes).toHaveLength(1);
    expect(nodes[0].abs).toBe('D:\\A\\same.md');
    expect(nodes[0].size).toBe(11);
    expect(nodes[0].shadowed).toEqual(['E:\\B\\same.md']);
    expect(collisions).toBe(1);
  });

  it('目录与同名文件冲突时目录优先，文件被标为 shadowed', () => {
    const { nodes, collisions } = mergeOverlayLayers([
      { root: 'D:\\A', entries: [entry('project', false, 'D:\\A\\project')] },
      { root: 'E:\\B', entries: [entry('project', true, 'E:\\B\\project')] },
    ]);

    expect(nodes).toHaveLength(1);
    expect(nodes[0].isDir).toBe(true);
    expect(nodes[0].abs).toBe('E:\\B\\project');
    expect(nodes[0].mergeRoots).toEqual(['E:\\B\\project']);
    expect(nodes[0].shadowed).toEqual(['D:\\A\\project']);
    expect(collisions).toBe(1);
  });

  it('单来源层保持原样，目录排在文件前', () => {
    const { nodes } = mergeOverlayLayers([
      {
        root: 'D:\\A',
        entries: [entry('z.md', false, 'D:\\A\\z.md'), entry('folder', true, 'D:\\A\\folder'), entry('a.md', false, 'D:\\A\\a.md')],
      },
    ]);

    expect(nodes.map((n) => n.name)).toEqual(['folder', 'a.md', 'z.md']);
    expect(nodes[0].mergeRoots).toEqual(['D:\\A\\folder']);
    expect(nodes[1].shadowed).toBeUndefined();
  });
});

describe('pickMergedEntries — 扁平搜索/索引的同一口径', () => {
  it('A 是目录、B 是文件：只留下 A 目录，B 文件被遮盖', () => {
    const entries = pickMergedEntries([
      { root: 'D:\\A', entries: [entry('conflict', true, 'D:\\A\\conflict'), entry('a.md', false, 'D:\\A\\a.md')] },
      { root: 'E:\\B', entries: [entry('conflict', false, 'E:\\B\\conflict'), entry('b.md', false, 'E:\\B\\b.md')] },
    ]);
    expect(entries.map((e) => `${e.rel}:${e.isDir}`)).toEqual(['conflict:true', 'a.md:false', 'b.md:false']);
    expect(entries[0].abs).toBe('D:\\A\\conflict');
  });

  it('A 是文件、B 是目录：目录在后面的来源仍然优先', () => {
    const entries = pickMergedEntries([
      { root: 'D:\\A', entries: [entry('conflict', false, 'D:\\A\\conflict')] },
      { root: 'E:\\B', entries: [entry('conflict', true, 'E:\\B\\conflict')] },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].isDir).toBe(true);
    expect(entries[0].abs).toBe('E:\\B\\conflict');
  });

  it('同名文件取来源序第一个；不同名文件都保留', () => {
    const entries = pickMergedEntries([
      { root: 'D:\\A', entries: [entry('same.md', false, 'D:\\A\\same.md'), entry('a.md', false, 'D:\\A\\a.md')] },
      { root: 'E:\\B', entries: [entry('same.md', false, 'E:\\B\\same.md'), entry('b.md', false, 'E:\\B\\b.md')] },
    ]);
    expect(entries.map((e) => `${e.rel}@${e.root}`)).toEqual([
      'same.md@D:\\A',
      'a.md@D:\\A',
      'b.md@E:\\B',
    ]);
    expect(entries[0].abs).toBe('D:\\A\\same.md');
  });
});

describe('mergeOverlayLayers — 本地与百度来源共存', () => {
  it('百度来源层参与同名目录合并，节点带上 remote 来源标记', () => {
    const { nodes } = mergeOverlayLayers([
      {
        root: 'D:\\A',
        kind: 'local',
        entries: [entry('docs', true, 'D:\\A\\docs'), entry('local.md', false, 'D:\\A\\local.md')],
      },
      {
        root: 'bdpan://sync',
        kind: 'remote',
        entries: [entry('docs', true, 'bdpan://sync/docs'), entry('cloud.md', false, 'bdpan://sync/cloud.md')],
      },
    ]);

    const dir = nodes.find((n) => n.rel === 'docs');
    expect(dir?.mergeRoots).toEqual(['D:\\A\\docs', 'bdpan://sync/docs']);
    expect(dir?.sourceKind).toBe('local');
    expect(nodes.find((n) => n.rel === 'cloud.md')?.sourceKind).toBe('remote');
    expect(nodes.find((n) => n.rel === 'cloud.md')?.sourceRoot).toBe('bdpan://sync');
  });

  it('扁平结果记录来源形态，便于搜索/索引区分本地与云端', () => {
    const entries = pickMergedEntries([
      { root: 'D:\\A', kind: 'local', entries: [entry('local.md', false, 'D:\\A\\local.md')] },
      { root: 'bdpan://sync', kind: 'remote', entries: [entry('cloud.md', false, 'bdpan://sync/cloud.md')] },
    ]);
    expect(entries.map((e) => `${e.rel}:${e.sourceKind}`)).toEqual(['local.md:local', 'cloud.md:remote']);
  });
});

describe('mergedRemoteRel — 百度 rel 必须相对来源根', () => {
  it('同步空间挂载：从 abs 反推出不含 sync 前缀的逻辑 rel', () => {
    expect(mergedRemoteRel('bdpan://sync', 'bdpan://sync/docs/a.md', 'a.md')).toBe('docs/a.md');
  });

  it('网盘根挂载：从 bdpan:/// 反推出相对来源根的路径', () => {
    expect(mergedRemoteRel('bdpan://', 'bdpan:///docs/a.md', 'a.md')).toBe('docs/a.md');
    expect(mergedRemoteRel('bdpan:///docs', 'bdpan:///docs/a.md', 'a.md')).toBe('a.md');
  });

  it('接口 rel 带挂载体前缀时也不重复祖先段', () => {
    expect(mergedRemoteRel('bdpan://sync', 'bdpan://sync/x/y.md', 'y.md', 'x')).toBe('x/y.md');
  });

  it('Git 来源同样从 abs 反推出相对仓库目录的逻辑 rel', () => {
    expect(
      mergedRemoteRel('github://octocat/Hello-World@main', 'github://octocat/Hello-World@main/docs/a.md', 'a.md'),
    ).toBe('docs/a.md');
    expect(
      mergedRemoteRel('gitee://owner/repo@dev', 'gitee://owner/repo@dev/a.md', 'a.md', ''),
    ).toBe('a.md');
  });
});

describe('mountFrom — 本地与百度混合来源', () => {
  it('接受本地 + bdpan:// 来源，并保留来源顺序', () => {
    const m = mountFrom({
      id: 'mix',
      kind: 'merged',
      path: '',
      sources: ['D:\\资料\\A', 'bdpan://sync'],
      label: '',
    });
    expect(m?.kind).toBe('merged');
    expect(m?.path).toBe('D:\\资料\\A');
    expect(mergedSourcePaths(m!)).toEqual(['D:\\资料\\A', 'bdpan://sync']);
    expect(mountDisplayName(m!)).toBe('A + 同步空间');
  });

  it('来源顺序反过来时 path 仍取第一个来源', () => {
    const m = mountFrom({
      id: 'mix',
      kind: 'merged',
      path: '',
      sources: ['bdpan:///docs', 'D:\\资料\\A'],
      label: '',
    });
    expect(m?.path).toBe('bdpan:///docs');
    expect(mountDisplayName(m!)).toBe('docs + A');
  });

  it('本地来源不存在时，物理路径回退到远端来源', () => {
    const m = mountFrom({
      id: 'mix',
      kind: 'merged',
      path: '',
      sources: ['E:\\不存在的目录', 'bdpan:///docs'],
      label: '',
    });
    expect(mergedAbsForRel(m!, 'a.md', 'file')).toBe('bdpan:///docs/a.md');
  });

  it('接受本地 + GitHub/Gitee 来源', () => {
    const m = mountFrom({
      id: 'mix',
      kind: 'merged',
      path: '',
      sources: ['D:\\资料\\A', 'github://octocat/Hello-World@main/docs'],
      label: '',
    });
    expect(m?.kind).toBe('merged');
    expect(mergedSourcePaths(m!)).toEqual(['D:\\资料\\A', 'github://octocat/Hello-World@main/docs']);
    expect(mountDisplayName(m!)).toContain('A +');
    expect(mountDisplayName(m!)).toContain('octocat/Hello-World@main');
    expect(mergedAbsForRel(m!, 'a.md', 'file')).toBe('github://octocat/Hello-World@main/docs/a.md');
  });

  it('接受百度网盘 + Gitee 来源', () => {
    const m = mountFrom({
      id: 'mix',
      kind: 'merged',
      path: '',
      sources: ['bdpan:///sync', 'gitee://owner/repo@dev'],
      label: '',
    });
    expect(m?.kind).toBe('merged');
    expect(m?.path).toBe('bdpan:///sync');
    expect(mergedSourcePaths(m!)).toEqual(['bdpan:///sync', 'gitee://owner/repo@dev']);
  });

  it('百度网盘根 bdpan:// 作为来源时保留 scheme', () => {
    const m = mountFrom({
      id: 'mix',
      kind: 'merged',
      path: '',
      sources: ['D:\\资料\\A', 'bdpan:///'],
      label: '',
    });
    expect(m).not.toBeNull();
    expect(mergedSourcePaths(m!)[1]).toBe('bdpan://');
  });
});

describe('mountFrom — merged 挂载', () => {
  it('接受两个来源并让 path 落到第一个来源', () => {
    const m = mountFrom({
      id: 'both',
      kind: 'merged',
      path: '',
      sources: ['D:\\资料\\A', 'D:\\资料\\B'],
      label: '',
    });
    expect(m?.kind).toBe('merged');
    expect(m?.path).toBe('D:\\资料\\A');
    expect(mergedSourcePaths(m!)).toEqual(['D:\\资料\\A', 'D:\\资料\\B']);
    expect(mountDisplayName(m!)).toBe('A + B');
  });

  it('少于两个来源、去重后不足两个都不放行', () => {
    expect(mountFrom({ id: 'x', kind: 'merged', path: '', sources: ['D:\\A'] })).toBeNull();
    expect(
      mountFrom({ id: 'x', kind: 'merged', path: '', sources: ['D:\\A', 'd:/a'] }),
    ).toBeNull();
  });

  it('合并挂载也可以带显示名', () => {
    const m = mountFrom({
      id: 'both',
      kind: 'merged',
      path: 'D:\\A',
      sources: ['D:\\A', 'E:\\B'],
      label: '课程合集',
    });
    expect(mountDisplayName(m!)).toBe('课程合集');
  });
});
