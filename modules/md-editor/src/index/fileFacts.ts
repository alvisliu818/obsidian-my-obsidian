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
/**
 * Markdown 链接/图片：`[note](sub/X.md)`、`![alt](assets/img.png)`、
 * `<...>` 包路径的写法。块索引早先只认 `[[wiki]]`，导致用 Markdown 相对
 * 路径嵌入的图片/笔记在 Linked references 面板里查不到反链（2026-11-30
 * 用户实报 ft-img01.png）。
 */
const MD_LINK_RE = /!?\[[^\]]*\]\(\s*(?:<([^>\n]*)>|([^)\s]+))(?:\s+["'][^"']*["'])?\s*\)/g;

function decodeLinkTarget(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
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
  // 标签不能来自链接目标：[[note#tag]] 与 [x](#tag) 里的 # 都不算标签。
  const bare = text.replace(LINK_RE, ' ').replace(MD_LINK_RE, ' ');
  return [...new Set([...bare.matchAll(TAG_RE)].map((m) => m[1].toLowerCase()))];
}

function collectLinks(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(LINK_RE)) out.push(normalizeLinkTarget(m[1]));
  for (const m of text.matchAll(MD_LINK_RE)) {
    const raw = decodeLinkTarget((m[1] ?? m[2] ?? '').trim());
    if (!raw || raw.startsWith('#')) continue; // 同页锚点不是文件引用
    // 外部 URL 跳过；file: 仍按路径处理（本地文件引用）
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^file:/i.test(raw)) continue;
    out.push(normalizeLinkTarget(raw));
  }
  return [...new Set(out)].filter(Boolean);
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

export function extractFile(path: string, content: string): FileFacts {
  const doc = parseDocument(content);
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
      links: collectLinks(b.text),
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
