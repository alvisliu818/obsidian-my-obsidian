/**
 * 原生 Markdown Live Preview 的围栏代码块折叠范围。
 *
 * 纯函数、零 Obsidian 依赖：foldService 只调用 `doc.lineAt`/`doc.line`，测试
 * 直接喂行数组。范围从开栅栏行尾到闭栅栏行尾——与 Obsidian 折叠标题/列表时
 * 的 `{ from: line.to, to: last.to }` 口径一致，折叠后占位符留在开栅栏行。
 *
 * 支持 CommonMark 的 ``` / ~~~ 围栏、最多 3 个前导空格，以及块引用前缀
 * （`> ```js`；闭栅栏必须同引用深度）。未闭合的围栏不返回范围，避免一次折叠
 * 吞掉文档后半段。代码块内部的“栅栏行”会随块整体跳过，不会被误认为新块。
 */

export interface FenceFoldRange {
	from: number;
	to: number;
}

interface OpenFence {
	char: '`' | '~';
	length: number;
	quoteDepth: number;
}

const OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE_PREFIX_RE = /^[ \t]{0,3}>[ \t]?/;

/** 拆掉行首的块引用前缀，返回正文与引用深度。 */
function splitQuotePrefix(text: string): { body: string; depth: number } {
	let body = text;
	let depth = 0;
	for (;;) {
		const m = QUOTE_PREFIX_RE.exec(body);
		if (!m) break;
		depth++;
		body = body.slice(m[0].length);
	}
	return { body, depth };
}

function parseOpenFence(text: string): OpenFence | null {
	const { body, depth } = splitQuotePrefix(text);
	const m = OPEN_RE.exec(body);
	if (!m) return null;
	// CommonMark：反引号围栏的信息串里不能再出现反引号。
	if (m[1][0] === '`' && m[2].includes('`')) return null;
	return {
		char: m[1][0] as '`' | '~',
		length: m[1].length,
		quoteDepth: depth,
	};
}

function isClosingFence(text: string, open: OpenFence): boolean {
	const { body, depth } = splitQuotePrefix(text);
	if (depth !== open.quoteDepth) return false;
	return new RegExp(`^[ \\t]{0,3}[${open.char}]{${open.length},}[ \\t]*$`).test(body);
}

/** 当前行是开栅栏时返回折叠范围，否则 null。 */
export function findFenceFoldRange(
	doc: {
		lines: number;
		line(n: number): { text: string; from: number; to: number };
		lineAt(pos: number): { text: string; from: number; to: number; number: number };
	},
	lineStart: number,
): FenceFoldRange | null {
	const target = doc.lineAt(lineStart);
	let index = 1;
	while (index <= doc.lines) {
		const line = doc.line(index);
		const open = parseOpenFence(line.text);
		if (!open) {
			index++;
			continue;
		}
		let close = -1;
		for (let j = index + 1; j <= doc.lines; j++) {
			if (isClosingFence(doc.line(j).text, open)) {
				close = j;
				break;
			}
		}
		if (index === target.number) {
			if (close < 0) return null;
			const last = doc.line(close);
			return last.to > line.to ? { from: line.to, to: last.to } : null;
		}
		// 未闭合的围栏会一直吞到文档末尾，其后的行都不可能是新开栅栏。
		if (close < 0) return null;
		index = close + 1;
	}
	return null;
}
