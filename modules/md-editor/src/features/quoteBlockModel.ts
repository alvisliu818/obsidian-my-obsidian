/**
 * 原生编辑器引述块的纯逻辑：识别引述表格与引述块范围。
 *
 * 不 import obsidian / CodeMirror，便于 vitest 直接测；渲染与折叠服务在
 * quoteBlockRender.ts。
 */

export interface QuotePrefix {
	/** `>`、`>>` 及其后的空白，原样保留。 */
	prefix: string;
	/** 去掉引述前缀后的正文（未 trim）。 */
	content: string;
	/** 引述层数。 */
	depth: number;
}

/** 拆出 `> ` / `>> ` 前缀；不是引述行返回 null。 */
export function splitQuotePrefix(text: string): QuotePrefix | null {
	const m = /^([ \t]{0,3}(?:>[ \t]?)+)(.*)$/.exec(text);
	if (!m) return null;
	return {
		prefix: m[1],
		content: m[2],
		depth: (m[1].match(/>/g) ?? []).length,
	};
}

/** 引述块内 ATX 标题的识别结果（偏移相对整行行首）。 */
export interface QuoteHeadingHit {
	/** 1-6。 */
	level: number;
	/** `#` 标记的起止（不含前置缩进）。 */
	markerFrom: number;
	markerTo: number;
	/** `#` 及其后的空白；活动行显示原文时用它上 formatting 类。 */
	markerEnd: number;
	/** 标题正文起点（通常等于 markerEnd）。 */
	contentFrom: number;
	/** 标题正文终点；有结尾 `#` 序列时止于其前。 */
	contentTo: number;
	/** 结尾 `#` 序列的起止；没有则为 -1。 */
	closingFrom: number;
	closingTo: number;
}

/**
 * 识别引述块内的 ATX 标题：`> # 标题`、`> ## 标题`、`>> ### 标题`。
 * 引述前缀后的缩进最多 3 个空格；`#` 后必须有空白或到行尾（CommonMark）。
 * 结尾的 ` #` / ` ##` 闭合序列单独返回，渲染时按 formatting 标记隐藏。
 * 只在引述块内识别，普通标题由 Obsidian 自己处理。
 */
export function scanQuoteHeadingLine(text: string): QuoteHeadingHit | null {
	const quote = splitQuotePrefix(text);
	if (!quote) return null;
	const m = /^([ \t]{0,3})(#{1,6})([ \t]+|$)/.exec(quote.content);
	if (!m) return null;
	const offset = quote.prefix.length + m[1].length;
	const contentFrom = offset + m[2].length + m[3].length;
	let contentTo = text.length;
	let closingFrom = -1;
	let closingTo = -1;
	const closing = /[ \t]+(#+)[ \t]*$/.exec(text.slice(contentFrom));
	if (closing) {
		const closingStart = contentFrom + closing.index + closing[0].indexOf('#');
		contentTo = closingStart;
		closingFrom = closingStart;
		closingTo = closingStart + closing[1].length;
	}
	return {
		level: m[2].length,
		markerFrom: offset,
		markerTo: offset + m[2].length,
		markerEnd: contentFrom,
		contentFrom,
		contentTo,
		closingFrom,
		closingTo,
	};
}

/** 一行表格的首尾竖线形态；Obsidian 的表格解析要求各行列形态一致。 */
export function tablePipeStyle(content: string): 'both' | 'start' | 'end' | 'none' {
	const text = content.trim();
	const start = text.startsWith('|');
	const end = text.endsWith('|') && !text.endsWith('\\|');
	if (start && end) return 'both';
	if (start) return 'start';
	if (end) return 'end';
	return 'none';
}

/**
 * 把一行表格拆成单元格。支持有无首尾 `|`、`\|` 转义；没有单元格返回 null。
 * 只用于识别，不负责行内 Markdown。单列表格（`| a |` / `| --- |`）也合法。
 */
export function splitTableCells(content: string): string[] | null {
	const text = content.trim();
	if (!text.includes('|')) return null;
	const style = tablePipeStyle(text);
	let body = text;
	if (style === 'both' || style === 'start') body = body.slice(1);
	if (style === 'both' || style === 'end') body = body.slice(0, -1);
	const cells = body
		.split(/(?<!\\)\|/)
		.map((c) => c.trim())
		.filter((c, i, arr) => !(i === 0 && c === '' && arr.length === 1));
	if (cells.length === 0) return null;
	// 没有首尾竖线的单段文本（`a`）不是表格行；`| a` 这种单列写法保留。
	if (cells.length === 1 && style === 'none') return null;
	return cells;
}

/** GFM 分隔行：每格都是 `:?-{3,}:?`。 */
export function isTableDelimiter(cells: string[]): boolean {
	return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c.trim()));
}

/**
 * 从 startIndex（0 基）开始识别一个引述内的 pipe table；返回表格最后一行的
 * 索引。不是表格返回 -1。要求表头 + 分隔行；正文行可有零行或多行。
 */
export function quoteTableEnd(lineAt: (index: number) => string | null, startIndex: number): number {
	const first = lineAt(startIndex);
	const head = first == null ? null : splitQuotePrefix(first);
	const headerCells = head ? splitTableCells(head.content) : null;
	if (!head || !headerCells) return -1;
	const headerStyle = tablePipeStyle(head.content);
	const second = lineAt(startIndex + 1);
	const delim = second == null ? null : splitQuotePrefix(second);
	const delimCells = delim ? splitTableCells(delim.content) : null;
	if (
		!delim ||
		!delimCells ||
		delimCells.length !== headerCells.length ||
		tablePipeStyle(delim.content) !== headerStyle ||
		!isTableDelimiter(delimCells)
	) {
		return -1;
	}
	let last = startIndex + 1;
	for (let i = startIndex + 2; ; i++) {
		const text = lineAt(i);
		if (text == null) break;
		const quote = splitQuotePrefix(text);
		if (!quote) break;
		// Obsidian 的表格解析要求表头/分隔行/正文行的首尾竖线形态一致。
		if (tablePipeStyle(quote.content) !== headerStyle) break;
		const cells = splitTableCells(quote.content);
		if (!cells) break;
		last = i;
	}
	return last;
}

/** 引述内 fenced code block 的开栅栏信息。 */
export interface QuoteFence {
	char: '`' | '~';
	length: number;
	/** 引述层数；0 表示顶格围栏。 */
	depth: number;
}

/**
 * 识别一行是否开启 fenced code block。引述前缀后的缩进最多 3 个空格；
 * 返回的 depth 为引述层数，顶格围栏为 0。这里只认栅栏，不校验 info string。
 */
export function scanQuoteFenceOpen(text: string): QuoteFence | null {
	const quote = splitQuotePrefix(text);
	const content = quote ? quote.content : text;
	const m = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(content);
	if (!m) return null;
	return {
		char: m[1][0] as '`' | '~',
		length: m[1].length,
		depth: quote?.depth ?? 0,
	};
}

/**
 * 一行是否关闭给定围栏：字符相同、长度不短于开栅栏、其后只有空白。
 * 引述内的围栏要求引述层数一致；顶格围栏不接受引述前缀。
 */
export function isQuoteFenceClose(text: string, fence: QuoteFence): boolean {
	if (fence.depth === 0) {
		const top = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(text);
		return !!top && top[1][0] === fence.char && top[1].length >= fence.length;
	}
	const quote = splitQuotePrefix(text);
	if (!quote || quote.depth !== fence.depth) return false;
	const m = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(quote.content);
	return !!m && m[1][0] === fence.char && m[1].length >= fence.length;
}

/**
 * 从 startIndex（0 基）的引述围栏开始，返回闭栅栏所在行索引；不是引述围栏、
 * 未闭合、或引述在闭合前结束都返回 -1。只处理 depth>0 的围栏，顶格代码块
 * 由原生编辑器负责。
 */
export function quoteCodeBlockEnd(
	lineAt: (index: number) => string | null,
	startIndex: number,
): number {
	const first = lineAt(startIndex);
	const open = first == null ? null : scanQuoteFenceOpen(first);
	if (!open || open.depth === 0) return -1;
	for (let i = startIndex + 1; ; i++) {
		const text = lineAt(i);
		if (text == null) return -1;
		const quote = splitQuotePrefix(text);
		// 引述结束或降层：没有显式闭栅栏，不把半截代码块渲染成完整块。
		if (!quote || quote.depth < open.depth) return -1;
		if (isQuoteFenceClose(text, open)) return i;
	}
}

/**
 * 从 startIndex 的引述行开始，返回连续引述块的最后一行索引；单行或非引述
 * 返回 -1。空引述行 `>` 也算块内。
 */
export function quoteBlockEnd(lineAt: (index: number) => string | null, startIndex: number): number {
	const first = lineAt(startIndex);
	if (first == null || !splitQuotePrefix(first)) return -1;
	let last = startIndex;
	for (let i = startIndex + 1; ; i++) {
		const text = lineAt(i);
		if (text == null || !splitQuotePrefix(text)) break;
		last = i;
	}
	return last > startIndex ? last : -1;
}

/** 引述块第一行：上一行不是引述行。 */
export function isQuoteBlockStart(lineAt: (index: number) => string | null, index: number): boolean {
	if (index < 0) return false;
	const text = lineAt(index);
	if (text == null || !splitQuotePrefix(text)) return false;
	return index === 0 || !splitQuotePrefix(lineAt(index - 1) ?? '');
}
