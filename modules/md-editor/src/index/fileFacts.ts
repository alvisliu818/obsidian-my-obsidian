/**
 * The ONE markdown -> facts extractor.
 *
 * Markdown is the source of truth. This module is the only place that decides
 * what a .md file MEANS: it turns file text into a flat, document-ordered list
 * of block facts plus the page's properties.
 *
 * Both index materializations are derived from it:
 *   - the in-memory `BlockIndex` (fast, per-session, rebuilt on vault events)
 *   - the SQLite secondary index (`sqliteIndex.ts`, rebuildable, persisted)
 *
 * Because they share one extractor they cannot disagree about a file, and
 * either can be dropped and rebuilt from the files on disk at any time —
 * nothing in the database is ever authoritative.
 *
 * Pure logic: no obsidian, no DOM, no wa-sqlite — unit-testable under vitest.
 */

import { parseDocument } from '../core/parser';
import { serializeBlock } from '../core/serializer';
import { docPageProps, type Block } from '../types';
import { normalizeLinkTarget } from '../features/query';

/**
 * Prefix for the synthetic key of a block that has no `id::`. A uuid never
 * starts with `~`, so synthetic keys can never collide with real ids.
 */
export const SYNTHETIC_PREFIX = '~';

const TAG_RE = /(?:^|[\s(])#([\p{L}\d][\p{L}\d_/-]*)/gu;
const LINK_RE = /\[\[([^\]]+)\]\]/g;
/** 引用式链接定义：`[ref]: path "title"`（行首最多 3 空格）。 */
const REF_DEF_RE = /^[ \t]{0,3}\[([^\]]+)\]:[ \t]*(?:<([^>\n]*)>|(\S+))(?:\s+["'(].*)?$/gm;
/** 引用式链接使用：`[label][ref]` / `![alt][ref]`（collapsed 时空 ref = label）。 */
const REF_USE_RE = /!?\[([^\]]*)\]\[([^\]]*)\]/g;
/** 原始 HTML 的常见文件引用：img/a/video/audio/source/iframe/embed。 */
const HTML_LINK_RE =
	/<\s*(?:img|a|video|audio|source|iframe|embed)\b[^>]*?\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

function decodeLinkTarget(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

/**
 * 归一化任意链接目标；外部 URL / 同页锚点返回 ''。
 * 允许 file: 与 app://local（Obsidian 自己的本地资源 URL）——它们的
 * basename 仍能匹配库内文件；http(s)/mailto/data/obsidian 等跳过。
 */
function normalizeRawTarget(raw: string): string {
	let s = decodeLinkTarget(raw.trim());
	if (!s || s.startsWith('#')) return '';
	if (/^(?:https?|mailto|tel|obsidian|data|javascript):/i.test(s)) return '';
	if (/^file:\/\//i.test(s)) s = s.replace(/^file:\/\//i, '');
	return normalizeLinkTarget(s);
}

/**
 * 内联 Markdown 链接扫描（不用正则，处理 `file (1).png` 这种未编码空格/
 * 嵌套括号，以及 `<带空格 的路径>` 和尾部标题）。只认 `](` 起点。
 */
function scanInlineLinks(text: string, out: string[]): void {
	let i = 0;
	while (i < text.length) {
		const open = text.indexOf('](', i);
		if (open < 0) break;
		let j = open + 2;
		while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
		if (text[j] === '<') {
			const end = text.indexOf('>', j + 1);
			if (end < 0) {
				i = open + 2;
				continue;
			}
			out.push(text.slice(j + 1, end));
			i = end + 1;
			continue;
		}
		let depth = 0;
		let quote: string | null = null;
		let k = j;
		for (; k < text.length; k++) {
			const ch = text[k];
			if (ch === '\\') {
				k++;
				continue;
			}
			if (quote) {
				if (ch === quote) quote = null;
				continue;
			}
			if (ch === '"' || ch === "'") {
				quote = ch;
				continue;
			}
			if (ch === '(') depth++;
			else if (ch === ')') {
				if (depth === 0) break;
				depth--;
			}
			if (ch === '\n') break;
		}
		let raw = text.slice(j, k).trim();
		// 去掉尾部标题：`path "title"` / `path 'title'`
		raw = raw.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim();
		out.push(raw);
		i = k + 1;
	}
}

/** 文件内引用式链接定义表：label(lower) → raw target。 */
function parseReferenceDefs(content: string): Map<string, string> {
	const defs = new Map<string, string>();
	for (const m of content.matchAll(REF_DEF_RE)) {
		const label = (m[1] ?? '').trim().toLowerCase();
		const raw = (m[2] ?? m[3] ?? '').trim();
		if (label && raw) defs.set(label, raw);
	}
	return defs;
}

function scanReferenceLinks(text: string, defs: Map<string, string>, out: string[]): void {
	for (const m of text.matchAll(REF_USE_RE)) {
		const label = (m[2] || m[1] || '').trim().toLowerCase();
		const raw = defs.get(label);
		if (raw) out.push(raw);
	}
}

function scanHtmlLinks(text: string, out: string[]): void {
	for (const m of text.matchAll(HTML_LINK_RE)) {
		out.push(m[1] ?? m[2] ?? m[3] ?? '');
	}
}
/** Block reference scan: ((uuid)) occurrences in block text.
 *  正则本体在 core/refs.ts（三处消费方共享；本处用容忍尾随 } 的变体）。
 *  导出名保持 BLOCK_REF_RE（外部测试文件 import 它）。 */
import { BLOCK_REF_OPT_BRACE_RE as BLOCK_REF_RE } from '../core/refs';
export { BLOCK_REF_RE };

/** Properties the query engine reads — `props` stays narrow on purpose. */
const QUERY_PROPS = ['priority', 'scheduled', 'deadline'] as const;

export interface BlockFact {
  /** Always-unique key: the real uuid, or `~path#ord` when the block has none. */
  bkey: string;
  /** The real `id::` value ('' when the block has none). */
  id: string;
  /** Document order within the file (stable for identical content). */
  ord: number;
  /** Outline depth, 0 at the top level. */
  depth: number;
  /** `bkey` of the parent block ('' at the top level). */
  parentKey: string;
  /** `id` of the parent block ('' when the parent has no id). */
  parentId: string;
  /** First line of the block — what every list/table/query surface shows. */
  text: string;
  marker: string | null;
  /** Normalized page name of the owning file. */
  page: string;
  tags: string[];
  /** Normalized `[[link]]` targets. */
  links: string[];
  /** `((uuid))` targets found in this block's text (self-references excluded). */
  refs: string[];
  /** Query-relevant properties only (priority / scheduled / deadline). */
  props: Record<string, string>;
  /** EVERY block property — supertag collections read their columns here. */
  blockProps: Record<string, string>;
  /** Any block tagged #card is a flashcard; children are the answer side. */
  isCard: boolean;
  /** Serialized children (the answer side); '' for non-cards. */
  answer: string;
}

export interface FileFacts {
  path: string;
  /** Normalized page name (basename, lowercase, no .md). */
  page: string;
  /** Logseq-format page properties (`key:: value` at the top of the file). */
  pageProps: Record<string, string>;
  blocks: BlockFact[];
  /** Every tag appearing in the file, sorted. */
  tags: string[];
}

export function bkeyOf(path: string, ord: number, id: string): string {
  // 跨文件重复 id:: 会撞 blocks.bkey 主键——SQLite 模式下整个文件批次失败
  // 且每轮 sync 永久重试(内核日志实测 2863 次 UNIQUE 约束冲突)。id 并入
  // key 消除碰撞;((id)) 导航走 block_id 列(daemonClient.cacheById 按
  // blockId 建键),不受影响;重复 id 的「last one wins」池语义保留。
  return id ? `${SYNTHETIC_PREFIX}${id}@${path}#${ord}` : `${SYNTHETIC_PREFIX}${path}#${ord}`;
}

function collectTags(text: string): string[] {
  // 标签不能来自链接目标：[[note#tag]]、[x](#tag)、<a href="#tag"> 里的 #
  // 都不算标签。内联链接用保守正则剥掉（标签出现在目标里的情况极少）。
  const bare = text
    .replace(LINK_RE, ' ')
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(REF_USE_RE, ' ')
    .replace(HTML_LINK_RE, ' ');
  return [...new Set([...bare.matchAll(TAG_RE)].map((m) => m[1].toLowerCase()))];
}

function collectLinks(text: string, refs: Map<string, string>): string[] {
  const rawTargets: string[] = [];
  for (const m of text.matchAll(LINK_RE)) rawTargets.push(m[1]);
  scanInlineLinks(text, rawTargets);
  scanReferenceLinks(text, refs, rawTargets);
  scanHtmlLinks(text, rawTargets);
  return [...new Set(rawTargets.map(normalizeRawTarget))].filter(Boolean);
}

function collectRefs(text: string, selfId: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(BLOCK_REF_RE)) {
    const id = m[1];
    if (id === selfId) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** Prefix every line with `n` tabs. `serializeBlock(b, n)` == indent(serializeBlock(b, 0), n). */
export function indentLines(text: string, n: number): string {
  if (n <= 0 || !text) return text;
  const pad = '\t'.repeat(n);
  return text.split('\n').map((l) => pad + l).join('\n');
}

/**
 * Canvas (.canvas) → 块 facts。
 *
 * Canvas 是 JSON，不是 Markdown，但它的 file 节点和 text 节点本身就是引用/
 * 文本的宿主：把每个节点物化成一条 block，file 节点贡献指向目标文件的
 * link，text 节点按 Markdown 规则收集 links/tags/refs。这样反链、搜索、
 * 标签面板都能看到 Canvas 里的内容，而不是只靠 metadataCache 的兜底。
 * 解析失败按空内容处理（坏 Canvas 不该拖垮整个索引）。
 */
function extractCanvasFile(path: string, content: string): FileFacts {
  const page = normalizeLinkTarget(path);
  let nodes: unknown[] = [];
  try {
    const doc = JSON.parse(content) as { nodes?: unknown };
    if (Array.isArray(doc?.nodes)) nodes = doc.nodes;
  } catch {
    /* 损坏/半写入的 Canvas：当空文件，等下次修改再索引 */
  }
  const blocks: BlockFact[] = [];
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object') continue;
    const n = raw as { type?: unknown; text?: unknown; file?: unknown; url?: unknown; label?: unknown };
    const type = typeof n.type === 'string' ? n.type : '';
    let text = '';
    let links: string[] = [];
    let tags: string[] = [];
    let refs: string[] = [];
    if (type === 'text') {
      text = typeof n.text === 'string' ? n.text : '';
      links = collectLinks(text, new Map());
      tags = collectTags(text);
      refs = collectRefs(text, '');
    } else if (type === 'file') {
      text = typeof n.file === 'string' ? n.file : '';
      const target = normalizeRawTarget(text);
      if (target) links = [target];
    } else if (type === 'link') {
      text = typeof n.url === 'string' ? n.url : '';
    } else if (type === 'group') {
      text = typeof n.label === 'string' ? n.label : '';
    } else {
      text = type;
    }
    blocks.push({
      bkey: bkeyOf(path, blocks.length, ''),
      id: '',
      ord: blocks.length,
      depth: 0,
      parentKey: '',
      parentId: '',
      text,
      marker: null,
      page,
      tags,
      links,
      refs,
      props: {},
      blockProps: {},
      isCard: false,
      answer: '',
    });
  }
  const tags = [...new Set(blocks.flatMap((b) => b.tags))].sort((a, b) => a.localeCompare(b));
  return { path, page, pageProps: {}, blocks, tags };
}

export function extractFile(path: string, content: string): FileFacts {
  if (path.toLowerCase().endsWith('.canvas')) return extractCanvasFile(path, content);
  const doc = parseDocument(content);
  const refs = parseReferenceDefs(content);
  const pageProps = docPageProps(doc);
  const page = normalizeLinkTarget(path);
  const blocks: BlockFact[] = [];
  const tagSet = new Set<string>();
  let ord = 0;

  const walk = (b: Block, depth: number, parentKey: string, parentId: string): void => {
    // 空行物化块（编辑器里的可见空行）不是内容，不进索引——否则搜索/块计数
    // 里全是空记录，块序号也会被撑开。
    if (b.bare && b.text === '') return;
    const id = b.props['id'] ?? '';
    const bkey = bkeyOf(path, ord, id);
    const text = b.text.split('\n')[0] ?? '';
    const tags = collectTags(b.text);
    const props: Record<string, string> = {};
    for (const k of QUERY_PROPS) {
      if (b.props[k] !== undefined) props[k] = b.props[k];
    }
    const isCard = tags.includes('card');
    blocks.push({
      bkey,
      id,
      ord,
      depth,
      parentKey,
      parentId,
      text,
      marker: b.marker,
      page,
      tags,
      links: collectLinks(b.text, refs),
      refs: collectRefs(b.text, id),
      props,
      blockProps: { ...b.props },
      isCard,
      answer: isCard ? b.children.map((c) => indentLines(serializeBlock(c, 0), 1)).join('\n') : '',
    });
    ord++;
    for (const t of tags) tagSet.add(t);
    b.children.forEach((c) => walk(c, depth + 1, bkey, id));
  };
  doc.blocks.forEach((b) => walk(b, 0, '', ''));

  return { path, page, pageProps, blocks, tags: [...tagSet].sort() };
}
