/**
 * Logseq/Tine 风格大纲笔记的折叠模型（纯函数，零 Obsidian 依赖）。
 *
 * 目的：Obsidian 原生 Markdown 编辑器不认 `collapsed:: true`，大页面会把
 * 所有子块全部展开。这里把每个列表项视为一个块，算出「标题行行尾 → 子树
 * 末行行尾」的折叠范围；`collapsed:: true` 的块在打开时由原生 CM6
 * `foldEffect` 折叠，未展开的子树不会被 render/DOM 化。
 *
 * 语义对齐 Tine：
 *  - 一个块的范围包含自己的续行、属性行和全部后代，直到下一个同级/更浅的
 *    列表项之前；
 *  - `collapsed:: true` 只作用于它所属的块；嵌套折叠范围可以共存，父块展开
 *    后子块的折叠状态仍在；
 *  - 围栏代码块、frontmatter 里的 `- ` 不参与大纲解析。
 */

export interface OutlineDocLine {
	text: string;
	from: number;
	to: number;
}

/** CodeMirror `Text` 的结构子集；测试可传行数组适配器。 */
export interface OutlineDoc {
	lines: number;
	line(n: number): OutlineDocLine;
}

export interface OutlineFoldRange {
	from: number;
	to: number;
}

export interface OutlineIndex {
	lineCount: number;
	nodeCount: number;
	/** 列表项占非空正文行的比例达到阈值才视为大纲笔记（用于自动折叠门控）。 */
	isOutline: boolean;
	/** 仅 `collapsed:: true` 且确实有子内容的块。 */
	collapsedRanges: OutlineFoldRange[];
	/** line.from → 该行列表项的子树折叠范围（用于 foldService）。 */
	foldByLineStart: Map<number, OutlineFoldRange>;
}

interface MutableNode {
	startLine: number;
	endLine: number;
	indent: number;
	collapsed: boolean;
}

const LIST_RE = /^([ \t]*)([-*+])([ \t]+)(.*)$/;
const FENCE_RE = /^[ \t]*(`{3,}|~{3,})/;
const COLLAPSED_RE = /^[ \t]*collapsed::[ \t]*(?:true|yes|1)[ \t]*$/i;
const FRONTMATTER_RE = /^---[ \t]*$/;
/** 超大文件不解析，避免 foldService 每次调用付出过高代价。 */
const MAX_PARSE_LINES = 50_000;
/** 自动折叠只对「足够大」的页面生效，避免小笔记打开时突然全部收起。 */
export const AUTO_FOLD_MIN_LINES = 400;
/** 大纲判定：列表项 ≥ 8 且占非空正文行 ≥ 30%。 */
const MIN_OUTLINE_NODES = 8;
const MIN_OUTLINE_RATIO = 0.3;

const EMPTY_INDEX: OutlineIndex = {
	lineCount: 0,
	nodeCount: 0,
	isOutline: false,
	collapsedRanges: [],
	foldByLineStart: new Map(),
};

const CACHE = new WeakMap<object, OutlineIndex>();

function indentWidth(whitespace: string): number {
	let width = 0;
	for (const ch of whitespace) {
		if (ch === '\t') width += 4 - (width % 4);
		else width += 1;
	}
	return width;
}

function isFrontmatterClose(text: string): boolean {
	const t = text.trim();
	return t === '---' || t === '...';
}

function emptyIndex(lineCount: number): OutlineIndex {
	return { ...EMPTY_INDEX, lineCount, foldByLineStart: new Map() };
}

/** 找到与起始围栏配对的闭围栏；找不到时返回 null，避免未闭合围栏吞掉后半篇。 */
function findFenceClose(
	doc: OutlineDoc,
	startLine: number,
	char: string,
	length: number,
	openerIndent: number,
): number | null {
	for (let lineNo = startLine + 1; lineNo <= doc.lines; lineNo++) {
		const text = doc.line(lineNo).text;
		if (text.trim() === '') continue;
		// 列表项里的围栏只对「缩进不小于开栅栏」的内容成立；遇到更浅的
		// 正文/列表行说明这是未闭合围栏，不能把后面的真实大纲吞掉。
		const leading = /^[ \t]*/.exec(text)?.[0] ?? '';
		if (indentWidth(leading) < openerIndent) return null;
		const match = FENCE_RE.exec(text);
		if (!match || match[1][0] !== char || match[1].length < length) continue;
		if (text.slice(match[0].length).trim() === '') return lineNo;
	}
	return null;
}

/** 解析一份文档；结果按 doc 对象缓存（CodeMirror Text 不可变，编辑后自然换 key）。 */
export function getOutlineIndex(doc: OutlineDoc): OutlineIndex {
	if (!doc || doc.lines <= 0 || doc.lines > MAX_PARSE_LINES) return emptyIndex(doc?.lines ?? 0);
	const cached = CACHE.get(doc as object);
	if (cached) return cached;
	const index = buildOutlineIndex(doc);
	CACHE.set(doc as object, index);
	return index;
}

export function buildOutlineIndex(doc: OutlineDoc): OutlineIndex {
	const nodes: MutableNode[] = [];
	const stack: number[] = [];
	let inFrontmatter = doc.lines > 0 && FRONTMATTER_RE.test(doc.line(1).text);
	let fenceEndLine = 0;
	let contentLines = 0;

	for (let lineNo = 1; lineNo <= doc.lines; lineNo++) {
		const text = doc.line(lineNo).text;

		if (inFrontmatter) {
			if (lineNo > 1 && isFrontmatterClose(text)) inFrontmatter = false;
			continue;
		}

		// 已确认闭合的围栏整段跳过；未闭合的 ` ``` ` 当普通正文处理。
		if (lineNo <= fenceEndLine) continue;
		const fenceMatch = FENCE_RE.exec(text);
		if (fenceMatch) {
			const fencePrefix = fenceMatch[0].slice(0, fenceMatch[0].length - fenceMatch[1].length);
			const close = findFenceClose(
				doc,
				lineNo,
				fenceMatch[1][0],
				fenceMatch[1].length,
				indentWidth(fencePrefix),
			);
			if (close !== null) {
				fenceEndLine = close;
				continue;
			}
		}

		if (text.trim() === '') continue;
		contentLines++;

		const listMatch = LIST_RE.exec(text);
		if (listMatch) {
			const indent = indentWidth(listMatch[1]);
			while (stack.length > 0 && nodes[stack[stack.length - 1]].indent >= indent) {
				nodes[stack.pop()!].endLine = lineNo - 1;
			}
			const node: MutableNode = { startLine: lineNo, endLine: lineNo, indent, collapsed: false };
			nodes.push(node);
			stack.push(nodes.length - 1);
			continue;
		}

		// 非列表行属于当前最深层块：可能是正文续行、公式或属性行。
		if (stack.length > 0 && COLLAPSED_RE.test(text)) {
			nodes[stack[stack.length - 1]].collapsed = true;
		}
	}

	while (stack.length > 0) {
		nodes[stack.pop()!].endLine = doc.lines;
	}

	const foldByLineStart = new Map<number, OutlineFoldRange>();
	const collapsedRanges: OutlineFoldRange[] = [];
	for (const node of nodes) {
		const header = doc.line(node.startLine);
		const last = doc.line(node.endLine);
		if (last.to <= header.to) continue;
		const range = { from: header.to, to: last.to };
		foldByLineStart.set(header.from, range);
		if (node.collapsed) collapsedRanges.push(range);
	}

	const nodeCount = nodes.length;
	const isOutline =
		nodeCount >= MIN_OUTLINE_NODES && nodeCount / Math.max(1, contentLines) >= MIN_OUTLINE_RATIO;

	return {
		lineCount: doc.lines,
		nodeCount,
		isOutline,
		collapsedRanges,
		foldByLineStart,
	};
}

/** 当前行是列表项时返回它的子树折叠范围；否则 null。 */
export function outlineFoldRangeAt(index: OutlineIndex, lineFrom: number): OutlineFoldRange | null {
	return index.foldByLineStart.get(lineFrom) ?? null;
}

/**
 * 打开时应当自动折叠的范围：只取 `collapsed:: true` 的块，且页面达到大文件
 * 门槛。嵌套范围可以同时提交，CM6 会保留内层折叠态。
 */
export function initialCollapsedRanges(index: OutlineIndex): OutlineFoldRange[] {
	if (!index.isOutline || index.lineCount < AUTO_FOLD_MIN_LINES) return [];
	return index.collapsedRanges;
}
