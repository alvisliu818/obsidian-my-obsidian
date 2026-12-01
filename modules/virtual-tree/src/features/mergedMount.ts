/**
 * 合并挂载的纯叠加逻辑。
 *
 * 各来源（本地文件夹 / 百度网盘目录 / GitHub、Gitee 远程仓库目录）保持原样；
 * 虚拟树的一层 = 各来源根下同一相对目录的扫描结果并集。目录同名递归合并，
 * 文件同名按来源顺序先到先得（目录优先于同名文件），被遮盖的条目只做提示。
 *
 * 本模块不读目录、不 import obsidian：扫描由调用方完成（远端来源由面板
 * 异步拉取），测试只喂 ScanEntry。
 */
import type { ScanEntry, MountNode } from './mountFilter';
import { compareNames } from '../nameCompare';
import { exists, isDirectory, joinAbs } from './extFs';
import { isRemotePath, remoteChildVPath } from './remotePath';
import { isMergedMount, mergedSourcePaths, type ExternalMount } from '../types';

/** 合并层里的来源形态：本地目录或远端虚拟目录（百度网盘 / GitHub / Gitee）。 */
export type MergeSourceKind = 'local' | 'remote';

/** 一个来源目录的一层扫描结果。root = 该来源的实际物理目录或虚拟目录。 */
export interface MergeLayerGroup {
  root: string;
  entries: readonly ScanEntry[];
  /** 缺省 = local，兼容此前只处理本地目录的测试与调用方。 */
  kind?: MergeSourceKind;
}

export interface MergeLayerResult {
  nodes: MountNode[];
  /** 被遮盖的同名条目数量（同名文件 + 文件/目录撞名）。 */
  collisions: number;
}

/** 扁平搜索/索引用的叠加结果：同一逻辑 rel 只保留树上的可见条目。 */
export interface MergedFlatEntry {
  rel: string;
  name: string;
  abs: string;
  isDir: boolean;
  /** 该条目实际所在的来源根，供调用方做来源级过滤。 */
  root: string;
  /** 条目来自本地目录还是远端虚拟目录。 */
  sourceKind: MergeSourceKind;
  mtime?: number;
}

interface Candidate {
  entry: ScanEntry;
  groupIndex: number;
}

/**
 * 远端目录接口返回的 rel 可能带「挂载根 body」前缀（百度 bdListDir 在
 * `bdpan://sync` 下会返回 `sync/name`，而不是相对挂载根的 `name`）。
 * 合并挂载只认「相对整个来源根」的逻辑 rel，因此统一从 `abs` 反推；
 * 推不出来时才按当前层 rel + 条目名兜底。调用方必须在把结果挂进树之前
 * 做这一步，否则深层展开会重复祖先段或拼出 `sync/sync/...`。
 */
export function mergedRemoteRel(
  source: string,
  abs: string,
  name: string,
  layerRel = '',
): string {
  const root = source.replace(/\/+$/, '');
  const target = abs.replace(/\/+$/, '');
  if (target === root) return '';
  if (target.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
    return target.slice(root.length + 1).replace(/^\/+/, '');
  }
  return layerRel ? `${layerRel}/${name}` : name;
}

function addCandidate(buckets: Map<string, Candidate[]>, entry: ScanEntry, groupIndex: number): void {
  const key = entry.rel.toLowerCase();
  const list = buckets.get(key);
  if (list) list.push({ entry, groupIndex });
  else buckets.set(key, [{ entry, groupIndex }]);
}

/**
 * 合并同一层。目录优先：目录与文件同名时保留目录，文件算冲突；
 * 多个同名文件保留来源序第一个。
 */
export function mergeOverlayLayers(groups: readonly MergeLayerGroup[]): MergeLayerResult {
  const buckets = new Map<string, Candidate[]>();
  groups.forEach((group, groupIndex) => {
    for (const entry of group.entries) addCandidate(buckets, entry, groupIndex);
  });

  let collisions = 0;
  const nodes: MountNode[] = [];
  for (const candidates of buckets.values()) {
    const dirs = candidates.filter((c) => c.entry.isDir);
    const files = candidates.filter((c) => !c.entry.isDir);

    if (dirs.length > 0) {
      const primary = dirs[0].entry;
      const mergeRoots = [...new Set(dirs.map((c) => c.entry.abs))];
      const shadowed = files.map((c) => c.entry.abs);
      const allRemote = dirs.every((c) => groups[c.groupIndex].kind === 'remote');
      collisions += shadowed.length;
      nodes.push({
        name: primary.name,
        rel: primary.rel,
        abs: primary.abs,
        isDir: true,
        children: [],
        mergeRoots,
        sourceKind: allRemote ? 'remote' : 'local',
        sourceRoot: groups[dirs[0].groupIndex].root,
        ...(shadowed.length ? { shadowed } : {}),
      });
      continue;
    }

    const primary = files[0].entry;
    const shadowed = files.slice(1).map((c) => c.entry.abs);
    collisions += shadowed.length;
    nodes.push({
      name: primary.name,
      rel: primary.rel,
      abs: primary.abs,
      isDir: false,
      size: primary.size,
      mtime: primary.mtime,
      children: [],
      sourceKind: groups[files[0].groupIndex].kind ?? 'local',
      sourceRoot: groups[files[0].groupIndex].root,
      ...(shadowed.length ? { shadowed } : {}),
    });
  }

  nodes.sort((a, b) => (a.isDir === b.isDir ? compareNames(a.name, b.name) : a.isDir ? -1 : 1));
  return { nodes, collisions };
}

/**
 * 把多层扫描结果拍平成「树上的可见条目」，供全局搜索/新标签页索引这类
 * 不做树渲染的消费方使用。规则必须与 mergeOverlayLayers 完全同口径：
 * 目录优先（即使目录在后面的来源），同名文件取来源序第一个。
 *
 * 直接按来源顺序边扫边去重是错的：A 是文件、B 是目录时，A 的文件会先占住
 * rel，导致真正可见的 B 目录被跳过；所以先收集所有目录，再收文件。
 */
export function pickMergedEntries(groups: readonly MergeLayerGroup[]): MergedFlatEntry[] {
  const picked = new Map<string, MergedFlatEntry>();

  // 目录先占位：同名目录保留来源序第一个；若先遇到的是文件，也被目录替换。
  for (const group of groups) {
    for (const entry of group.entries) {
      if (!entry.isDir) continue;
      const key = entry.rel.toLowerCase();
      const prev = picked.get(key);
      if (!prev || !prev.isDir) {
        picked.set(key, {
          rel: entry.rel,
          name: entry.name,
          abs: entry.abs,
          isDir: true,
          root: group.root,
          sourceKind: group.kind ?? 'local',
          ...(entry.mtime !== undefined ? { mtime: entry.mtime } : {}),
        });
      }
    }
  }

  // 文件只在逻辑 rel 还没被任何目录占住时补进来；同名文件先到先得。
  for (const group of groups) {
    for (const entry of group.entries) {
      if (entry.isDir) continue;
      const key = entry.rel.toLowerCase();
      if (picked.has(key)) continue;
      picked.set(key, {
        rel: entry.rel,
        name: entry.name,
        abs: entry.abs,
        isDir: false,
        root: group.root,
        sourceKind: group.kind ?? 'local',
        ...(entry.mtime !== undefined ? { mtime: entry.mtime } : {}),
      });
    }
  }

  return [...picked.values()];
}

/**
 * 合并挂载里某个逻辑 rel 的物理路径：按来源顺序找第一个存在的条目。
 * `kind` 用来区分同名文件/目录冲突；找不到返回 null。
 */
export function mergedAbsForRel(
  mount: ExternalMount,
  rel: string,
  kind?: 'file' | 'dir',
): string | null {
  if (!isMergedMount(mount)) return null;
  // 远端来源无法用本地 exists/isDirectory 同步判断；先按未验证候选记住，
  // 本地来源仍按实际磁盘结果优先。两者都没有时才回退到第一个远端候选，
  // 供「最近打开 / 收藏」这类只需一条可路由虚拟路径的场景使用。
  const remoteCandidates: string[] = [];
  for (const root of mergedSourcePaths(mount)) {
    if (isRemotePath(root)) {
      remoteCandidates.push(rel ? remoteChildVPath(root, rel) : root);
      continue;
    }
    const abs = rel ? joinAbs(root, rel) : root;
    if (!exists(abs)) continue;
    if (kind === 'dir' && !isDirectory(abs)) continue;
    if (kind === 'file' && isDirectory(abs)) continue;
    return abs;
  }
  return remoteCandidates[0] ?? null;
}
