import { describe, expect, it } from 'vitest';
import {
	isQuoteBlockStart,
	quoteBlockEnd,
	quoteCodeBlockEnd,
	quoteTableEnd,
	scanQuoteHeadingLine,
	splitQuotePrefix,
	splitTableCells,
} from '../src/features/quoteBlockModel';

const lines = (text: string) => {
	const arr = text.split('\n');
	return (index: number): string | null => arr[index] ?? null;
};

describe('quote block model', () => {
	it('splits quote prefixes at multiple depths', () => {
		expect(splitQuotePrefix('> a')?.content).toBe('a');
		expect(splitQuotePrefix('>> a')?.depth).toBe(2);
		expect(splitQuotePrefix('  > a')?.prefix).toBe('  > ');
		expect(splitQuotePrefix('plain')).toBeNull();
	});

	it('finds ATX headings inside quote blocks', () => {
		expect(scanQuoteHeadingLine('> # 一级标题')).toEqual({
			level: 1,
			markerFrom: 2,
			markerTo: 3,
			markerEnd: 4,
			contentFrom: 4,
			contentTo: 8,
			closingFrom: -1,
			closingTo: -1,
		});
		expect(scanQuoteHeadingLine('>> ## 二级标题')).toMatchObject({
			level: 2,
			markerFrom: 3,
			contentFrom: 6,
		});
		expect(scanQuoteHeadingLine('> > ### 三级标题')).toMatchObject({
			level: 3,
			markerFrom: 4,
			contentFrom: 8,
		});
		expect(scanQuoteHeadingLine('>   #### 缩进后的四级标题')).toMatchObject({
			level: 4,
			markerFrom: 4,
			contentFrom: 9,
		});
	});

	it('separates a trailing closing hash sequence from the heading text', () => {
		expect(scanQuoteHeadingLine('> # 标题 #')).toMatchObject({
			contentFrom: 4,
			contentTo: 7,
			closingFrom: 7,
			closingTo: 8,
		});
		expect(scanQuoteHeadingLine('> ## 标题 ###  ')).toMatchObject({
			contentTo: 8,
			closingFrom: 8,
			closingTo: 11,
		});
		// 没有前置空白的井号是正文，不是闭合序列。
		expect(scanQuoteHeadingLine('> # 标题#')).toMatchObject({
			contentTo: 7,
			closingFrom: -1,
		});
	});

	it('rejects non-heading, too-deep and unquoted heading lines', () => {
		expect(scanQuoteHeadingLine('> 普通引述')).toBeNull();
		expect(scanQuoteHeadingLine('> #标题')).toBeNull();
		expect(scanQuoteHeadingLine('> ####### 七级标题')).toBeNull();
		expect(scanQuoteHeadingLine('# 普通标题')).toBeNull();
		expect(scanQuoteHeadingLine('> \\# 转义标题')).toBeNull();
		// `#` 后直接到行尾也是合法空标题。
		expect(scanQuoteHeadingLine('> ###')).toMatchObject({ level: 3, contentFrom: 5 });
	});

	it('splits pipe cells with optional outer pipes and escapes', () => {
		expect(splitTableCells('| 名称 | 数量 |')).toEqual(['名称', '数量']);
		expect(splitTableCells('a | b')).toEqual(['a', 'b']);
		expect(splitTableCells('| a \\| x | b |')).toEqual(['a \\| x', 'b']);
		expect(splitTableCells('| 单列 |')).toEqual(['单列']);
		expect(splitTableCells('no pipes')).toBeNull();
	});

	it('detects a quoted table and its last row', () => {
		const text = '> | 名称 | 数量 |\n> | --- | ---: |\n> | 苹果 | 3 |\n> | 香蕉 | 5 |\n普通段落';
		expect(quoteTableEnd(lines(text), 0)).toBe(3);
		expect(quoteTableEnd(lines('> | 单列 |\n> | --- |\n> | 唯一 |'), 0)).toBe(2);
	});

	it('stops at a body row whose pipe style differs from the header', () => {
		const text = '> | a | b |\n> | --- | --- |\n> 1 | 2';
		expect(quoteTableEnd(lines(text), 0)).toBe(1);
		expect(quoteTableEnd(lines('> | a | b |\n> --- | ---\n> 1 | 2'), 0)).toBe(-1);
	});

	it('rejects a delimiter outside a quote or with wrong columns', () => {
		expect(quoteTableEnd(lines('| a | b |\n| --- | --- |\n| 1 | 2 |'), 0)).toBe(-1);
		expect(quoteTableEnd(lines('> | a | b |\n> | --- |\n> | 1 | 2 |'), 0)).toBe(-1);
	});

	it('finds the whole contiguous quote block and its start', () => {
		const text = '前文\n> 一\n> 二\n>\n> 四\n普通段落\n> 另一个';
		const lineAt = lines(text);
		expect(quoteBlockEnd(lineAt, 1)).toBe(4);
		expect(quoteBlockEnd(lineAt, 6)).toBe(-1);
		expect(isQuoteBlockStart(lineAt, 1)).toBe(true);
		expect(isQuoteBlockStart(lineAt, 2)).toBe(false);
		expect(isQuoteBlockStart(lineAt, 6)).toBe(true);
	});

	it('finds a quoted fenced code block', () => {
		const text = '前文\n> ```ts\n> const a = 1;\n> ```\n后文';
		expect(quoteCodeBlockEnd(lines(text), 1)).toBe(3);
		expect(quoteCodeBlockEnd(lines('> ~~~python\n> print(1)\n> ~~~'), 0)).toBe(2);
		expect(quoteCodeBlockEnd(lines('>   ```css\n>   a {}\n>   ```'), 0)).toBe(2);
	});

	it('supports nested quote fences and longer closing fences', () => {
		expect(quoteCodeBlockEnd(lines('>> ```js\n>> let a = 1;\n>> ````'), 0)).toBe(2);
		// 闭栅栏必须与开栅栏同层。
		expect(quoteCodeBlockEnd(lines('>> ```js\n>> let a = 1;\n> ```'), 0)).toBe(-1);
		// 闭栅栏不能短于开栅栏。
		expect(quoteCodeBlockEnd(lines('> ````js\n> x\n> ```'), 0)).toBe(-1);
		// 字符不同不闭合。
		expect(quoteCodeBlockEnd(lines('> ```js\n> x\n> ~~~'), 0)).toBe(-1);
	});

	it('rejects top-level, unclosed and quote-ended fences', () => {
		expect(quoteCodeBlockEnd(lines('```js\nlet a = 1;\n```'), 0)).toBe(-1);
		expect(quoteCodeBlockEnd(lines('> ```js\n> let a = 1;'), 0)).toBe(-1);
		expect(quoteCodeBlockEnd(lines('> ```js\n普通段落\n> ```'), 0)).toBe(-1);
		// 闭合行不能带 info string。
		expect(quoteCodeBlockEnd(lines('> ```js\n> x\n> ```js'), 0)).toBe(-1);
	});
});
