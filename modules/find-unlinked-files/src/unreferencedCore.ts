/**
 * 「未引用文件」面板的纯逻辑：路径归一、文件夹归属、Canvas 链接提取、
 * 扩展名分组与体积格式化。
 *
 * 本文件刻意不 import obsidian：单测可以脱离运行时直接跑；App 相关的
 * 读取集中在 unreferencedScan.ts，DOM 集中在 unreferencedView.ts。
 */

/* ------------------------------------------------------------------ */
/* 扩展名分组                                                          */
/* ------------------------------------------------------------------ */

/** 可当纯文本内联预览的扩展名（含代码/配置/日志）。 */
export const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  'md',
  'markdown',
  'mdx',
  'txt',
  'canvas',
  'json',
  'jsonl',
  'json5',
  'csv',
  'tsv',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'xml',
  'svg',
  'yaml',
  'yml',
  'toml',
  'ini',
  'conf',
  'log',
  'py',
  'rb',
  'php',
  'java',
  'kt',
  'kts',
  'go',
  'rs',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'cs',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'cmd',
  'sql',
  'r',
  'lua',
  'vue',
  'svelte',
  'tex',
  'bib',
  'org',
  'rst',
  'gitignore',
  'env',
  'properties',
]);

export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'avif',
  'ico',
]);

export const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  'mp3',
  'wav',
  'm4a',
  'ogg',
  'oga',
  'flac',
  'aac',
  'opus',
]);

export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  'mp4',
  'webm',
  'ogv',
  'mov',
  'm4v',
  'mkv',
]);

/** 预览方式：文本 / 图片 / 音频 / 视频 / 不支持。 */
export type PreviewKind = 'text' | 'image' | 'audio' | 'video' | 'unsupported';

export function previewKindOf(extension: string): PreviewKind {
  const ext = extension.toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  // 无扩展名的文件（Dockerfile、LICENSE…）按文本处理；是否真是文本在读取时
  // 兜底（读取失败会显示错误说明，不会渲染成图片/播放器）。
  if (TEXT_EXTENSIONS.has(ext) || ext === '') return 'text';
  return 'unsupported';
}

/** 行图标（Obsidian 内置 lucide 名）。 */
export function iconForExtension(extension: string): string {
  const ext = extension.toLowerCase();
  switch (previewKindOf(ext)) {
    case 'image':
      return 'image';
    case 'audio':
      return 'music';
    case 'video':
      return 'play';
    case 'text':
      if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'file-text';
      if (ext === 'canvas') return 'layout-dashboard';
      if (ext === 'json' || ext === 'jsonl' || ext === 'json5') return 'braces';
      return 'file-code';
    default:
      return 'file';
  }
}

/* ------------------------------------------------------------------ */
/* 路径与显示                                                          */
/* ------------------------------------------------------------------ */

/**
 * 库内相对文件夹路径归一：反斜杠转正斜杠、去掉多余的 / 与 . 段。
 * 库根（''、'/'、'.'）统一返回 ''。
 */
export function normalizeFolderPath(folder: string): string {
  const raw = (folder || '').trim().replace(/\\/g, '/');
  const parts = raw.split('/').filter((part) => part.length > 0 && part !== '.');
  return parts.join('/');
}

/** filePath 是否位于 folder 之下（folder 为 '' 时代表整个库）。 */
export function isPathInFolder(filePath: string, folder: string): boolean {
  const root = normalizeFolderPath(folder);
  if (!root) return true;
  return filePath === root || filePath.startsWith(`${root}/`);
}

/** 面板标题用的文件夹显示名。 */
export function folderDisplayName(folder: string): string {
  const root = normalizeFolderPath(folder);
  if (!root) return '库根';
  const parts = root.split('/');
  return parts[parts.length - 1] || root;
}

/** 人类可读体积。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/* ------------------------------------------------------------------ */
/* 链接提取（Canvas）                                                  */
/* ------------------------------------------------------------------ */

/** Canvas JSON 里的节点形状（只关心用到字段）。 */
interface CanvasNodeLike {
  type?: string;
  file?: string;
  text?: string;
}

const WIKI_LINK_RE = /\[\[([^\[\]]+?)\]\]/g;
const MARKDOWN_LINK_RE = /\[[^\]]*\]\(([^()]*)\)/g;
/** org 双括号链接：[[target][description]]（logseq org 文件同款）。 */
const ORG_LINK_RE = /\[\[([^\[\]]+?)\]\[[^\[\]]*?\]\]/g;

/** 从一段文本（Canvas 文本节点 / 普通 Markdown）提取原始链接目标。 */
export function extractLinkTargets(text: string): string[] {
  const out: string[] = [];
  if (!text) return out;
  for (const match of text.matchAll(WIKI_LINK_RE)) {
    const target = match[1];
    if (target) out.push(target);
  }
  for (const match of text.matchAll(MARKDOWN_LINK_RE)) {
    const target = match[1];
    if (target) out.push(target);
  }
  return out;
}

/** org 文件链接目标（[[target][desc]]；普通 wiki 链接仍由 extractLinkTargets 收）。 */
export function extractOrgLinkTargets(text: string): string[] {
  const out: string[] = [];
  if (!text) return out;
  for (const match of text.matchAll(ORG_LINK_RE)) {
    const target = match[1];
    if (target) out.push(target);
  }
  return out;
}

/**
 * Canvas 文档里的全部链接目标：file 节点直接给 file 路径；text 节点扫
 * [[wiki]] 与 [markdown](link)。group / 其它节点不产出链接。
 * JSON 损坏时返回空数组（扫描端按「这个 canvas 没有链接」处理）。
 */
export function extractCanvasLinkTexts(canvasJson: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(canvasJson);
  } catch {
    return [];
  }
  const nodes = (parsed as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return [];
  const out: string[] = [];
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object') continue;
    const node = raw as CanvasNodeLike;
    if (node.type === 'file' && typeof node.file === 'string') {
      out.push(node.file);
    } else if (node.type === 'text' && typeof node.text === 'string') {
      out.push(...extractLinkTargets(node.text));
    }
  }
  return out;
}

/**
 * 面板里的一行，库内与库外统一用这个形状渲染。库内条目由调用方额外挂上
 * TFile（预览/打开走 Obsidian）；库外条目只用绝对路径（走系统程序）。
 */
export interface UnreferencedEntry {
  /** 唯一键：库内为 file.path，库外为归一化绝对路径。 */
  key: string;
  /** 第二行展示的路径（库内是库内相对路径，库外是绝对路径）。 */
  displayPath: string;
  /** 不含扩展名的文件名（用于状态/确认框文案）。 */
  name: string;
  /** 小写扩展名，无扩展名为 ''。 */
  extension: string;
  size: number;
  mtime: number;
}

/**
 * 链接目标清洗：[[target#heading|alias]] / [x](target) → target。
 * 只剥别名、锚点与首尾空白；路径本身原样交给 getFirstLinkpathDest 解析
 * （它会按链接解析规则处理相对路径与扩展名省略）。
 */
export function cleanLinkTarget(target: string): string {
  let value = (target || '').trim();
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1).trim();
  const withoutAlias = value.split('|')[0] ?? value;
  const withoutSubpath = withoutAlias.split('#')[0] ?? withoutAlias;
  return withoutSubpath.trim();
}
