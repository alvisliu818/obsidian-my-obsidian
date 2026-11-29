/**
 * 代码块运行结果的跨重启缓存。
 *
 * 存储位置跟着**产生结果的 markdown 文件**走：`笔记.md` →
 * `笔记.md.run-output.json`，与笔记同级。每个文件一个 JSON，只装该笔记里
 * 各代码块已完成的结果（文本 + matplotlib PNG data URI），**不设条数/大小
 * 上限**，也不做淘汰；用户明确要求保留全部历史结果。
 *
 * 文件是普通 vault 文件，会被 EasySync 等按普通文件处理；不写进笔记正文。
 * 运行中的进程不持久化，只在 onExit 落盘；重跑、清除、代码指纹变化会删条目。
 */

import { vaultBasePath } from '../settings/editorSettingsStore';

interface CachedRunOutput {
  output: string;
  exitCode: number;
  at: number;
  /** 写入时的代码指纹，用于发现「块被改过，旧输出不该再显示」。 */
  codeHash?: string;
}

interface CacheFile {
  version: 1;
  entries: Record<string, CachedRunOutput>;
}

const FILE_SUFFIX = '.run-output.json';
/** sourcePath → 该文件的条目表；一个 sourcePath 只读一次。 */
const loaded = new Map<string, Map<string, CachedRunOutput>>();

type Requirer = (id: string) => unknown;
function nodeRequire(id: string): unknown {
  const r = (globalThis as { require?: Requirer }).require;
  if (typeof r === 'function') return r(id);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return eval('require')(id);
}

function cachePathFor(sourcePath: string): string | null {
  if (!sourcePath.trim()) return null;
  const base = vaultBasePath();
  if (!base) return null;
  const path = nodeRequire('path') as { join(...parts: string[]): string };
  return path.join(base, `${sourcePath.replace(/\\/g, '/')}${FILE_SUFFIX}`);
}

function load(sourcePath: string): Map<string, CachedRunOutput> {
  const cached = loaded.get(sourcePath);
  if (cached) return cached;
  const map = new Map<string, CachedRunOutput>();
  loaded.set(sourcePath, map);
  const file = cachePathFor(sourcePath);
  if (!file) return map;
  try {
    const fs = nodeRequire('fs') as { readFileSync(p: string, enc: string): string };
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<CacheFile> | Record<string, unknown>;
    const entries =
      raw && typeof raw === 'object' && 'entries' in raw && raw.entries && typeof raw.entries === 'object'
        ? (raw.entries as Record<string, unknown>)
        : (raw as Record<string, unknown>);
    for (const [key, value] of Object.entries(entries)) {
      const o = (value ?? {}) as Partial<CachedRunOutput>;
      if (typeof o.output !== 'string' || typeof o.exitCode !== 'number') continue;
      map.set(key, {
        output: o.output,
        exitCode: o.exitCode,
        at: typeof o.at === 'number' ? o.at : 0,
        codeHash: typeof o.codeHash === 'string' ? o.codeHash : undefined,
      });
    }
  } catch {
    // 缺失/损坏都按空缓存处理；下一次保存会写出新文件。
  }
  return map;
}

function persist(sourcePath: string, map: Map<string, CachedRunOutput>): void {
  const file = cachePathFor(sourcePath);
  if (!file) return;
  try {
    const fs = nodeRequire('fs') as { writeFileSync(p: string, data: string, enc: string): void };
    const payload: CacheFile = { version: 1, entries: Object.fromEntries(map) };
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // 写失败不影响运行；下次退出再试。
  }
}

/** 读一条缓存；不存在返回 null。 */
export function getCachedRunOutput(sourcePath: string, key: string): CachedRunOutput | null {
  const hit = load(sourcePath).get(key);
  return hit ? { ...hit } : null;
}

/** 运行结束/被中断后保存。空输出不占文件。 */
export function saveCachedRunOutput(
  sourcePath: string,
  key: string,
  output: string,
  exitCode: number,
  codeHash?: string,
): void {
  if (!output.trim()) return;
  const map = load(sourcePath);
  map.set(key, { output, exitCode, at: Date.now(), codeHash });
  persist(sourcePath, map);
}

/** 删除一条（重跑、清除、代码改动后的旧结果）。 */
export function deleteCachedRunOutput(sourcePath: string, key: string): void {
  const map = load(sourcePath);
  if (!map.has(key)) return;
  map.delete(key);
  persist(sourcePath, map);
}

/** 代码指纹变了：旧输出立即失效，避免显示上一段代码的结果。 */
export function pruneCachedRunOutput(sourcePath: string, key: string, codeHash: string): boolean {
  const map = load(sourcePath);
  const hit = map.get(key);
  if (!hit || hit.codeHash === undefined || hit.codeHash === codeHash) return false;
  map.delete(key);
  persist(sourcePath, map);
  return true;
}

/** djb2 + 长度；与 nativeCodeBlockRun 的 shortHash 同算法，跨文件稳定。 */
export function textFingerprint(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + '-' + text.length.toString(36);
}

/** logseq 块侧没有文件/序号：按代码文本指纹做 key（同文件内同内容块共享结果）。 */
export function cacheKeyForText(text: string): string {
  return `legacy:${textFingerprint(text)}`;
}
