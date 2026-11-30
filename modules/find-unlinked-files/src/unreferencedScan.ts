/**
 * 「未引用文件」扫描：把 Obsidian 的链接索引折算成「被谁引用」的路径集合，
 * 再按文件夹筛出未被引用的文件。
 *
 * 引用来源覆盖三路（与 modules/find-unlinked-files 上游 `findOrphanedFiles`
 * 的判定口径一致）：
 *   1. metadataCache.resolvedLinks —— Markdown 链接/嵌入（含绝大多数
 *      frontmatter 链接）；
 *   2. frontmatterLinks 显式解析 —— 个别版本/写法不会进 resolvedLinks；
 *   3. Canvas 文档 —— Obsidian 的 metadata cache 不给 Canvas 建链接表，
 *      必须自己读 JSON（file 节点 + text 节点的 wiki/Markdown 链接）。
 *
 * Canvas 读取按 (path, mtime) 缓存，重扫时只重读改过的画布；面板反复开关
 * 不重复付磁盘 IO。纯函数部分见 unreferencedCore.ts。
 */
import { App, TFile } from 'obsidian';
import { cleanLinkTarget, extractCanvasLinkTexts, isPathInFolder } from './unreferencedCore';

interface CanvasCacheEntry {
  mtime: number;
  links: string[];
}

const canvasLinkCache = new Map<string, CanvasCacheEntry>();
/** Canvas 并发读取上限：一次拉太多会把渲染进程的 IO 队列打满。 */
const CANVAS_READ_BATCH = 8;

function addResolvedLinks(app: App, linked: Set<string>): void {
  const resolved = app.metadataCache.resolvedLinks;
  if (!resolved) return;
  for (const source in resolved) {
    if (!Object.prototype.hasOwnProperty.call(resolved, source)) continue;
    const targets = resolved[source];
    if (!targets) continue;
    for (const target in targets) {
      if (Object.prototype.hasOwnProperty.call(targets, target)) linked.add(target);
    }
  }
}

function addFrontmatterLinks(app: App, linked: Set<string>): void {
  for (const md of app.vault.getMarkdownFiles()) {
    const links = app.metadataCache.getFileCache(md)?.frontmatterLinks;
    if (!links || links.length === 0) continue;
    for (const ref of links) {
      const dest = app.metadataCache.getFirstLinkpathDest(cleanLinkTarget(ref.link), md.path);
      if (dest) linked.add(dest.path);
    }
  }
}

async function collectCanvasLinks(app: App, linked: Set<string>): Promise<void> {
  const canvases = app.vault.getFiles().filter((file) => file.extension === 'canvas');
  for (let start = 0; start < canvases.length; start += CANVAS_READ_BATCH) {
    const batch = canvases.slice(start, start + CANVAS_READ_BATCH);
    await Promise.all(
      batch.map(async (canvas) => {
        const mtime = canvas.stat.mtime;
        const cached = canvasLinkCache.get(canvas.path);
        let links: string[];
        if (cached && cached.mtime === mtime) {
          links = cached.links;
        } else {
          try {
            links = extractCanvasLinkTexts(await app.vault.cachedRead(canvas));
          } catch {
            links = [];
          }
          canvasLinkCache.set(canvas.path, { mtime, links });
        }
        for (const raw of links) {
          const dest = app.metadataCache.getFirstLinkpathDest(cleanLinkTarget(raw), canvas.path);
          if (dest) linked.add(dest.path);
        }
      }),
    );
  }
  // 画布被删/改名后缓存条目没有回收口；超过当前数量一倍时清一轮，避免长
  // 会话里残留路径把 Map 撑大（重建成本只在真的删过画布后出现）。
  if (canvasLinkCache.size > canvases.length * 2) {
    const alive = new Set(canvases.map((file) => file.path));
    for (const key of canvasLinkCache.keys()) {
      if (!alive.has(key)) canvasLinkCache.delete(key);
    }
  }
}

/** 全库「被任何文件引用」的路径集合。 */
export async function collectReferencedPaths(app: App): Promise<Set<string>> {
  const linked = new Set<string>();
  addResolvedLinks(app, linked);
  addFrontmatterLinks(app, linked);
  await collectCanvasLinks(app, linked);
  return linked;
}

/**
 * 文件夹内「未被引用、且未被模块忽略规则排除」的文件，按名称自然排序。
 *
 * isOrphan 由调用方注入（模块实例的 `isFileAnOrphan`，含扩展名/目录/
 * 标签/反链等设置）；true = 应列入面板。本函数只负责文件夹边界与排序，
 * 保持可单测。
 */
export function collectUnreferencedFiles(
  app: App,
  folder: string,
  linked: ReadonlySet<string>,
  isOrphan: (file: TFile) => boolean,
): TFile[] {
  const result: TFile[] = [];
  for (const file of app.vault.getFiles()) {
    if (!isPathInFolder(file.path, folder)) continue;
    if (linked.has(file.path)) continue;
    if (!isOrphan(file)) continue;
    result.push(file);
  }
  result.sort(
    (a, b) =>
      a.basename.localeCompare(b.basename, undefined, { numeric: true, sensitivity: 'base' }) ||
      a.path.localeCompare(b.path),
  );
  return result;
}

/** 文本预览：整文件读入后按 maxChars 截断，返回是否截断。 */
export async function readTextPreview(
  app: App,
  file: TFile,
  maxChars = 200_000,
): Promise<{ text: string; truncated: boolean }> {
  const text = await app.vault.cachedRead(file);
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}
