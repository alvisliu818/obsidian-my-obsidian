/**
 * 原生 Markdown 编辑器（Live Preview）的两项引述块增强：
 *   1. 整个引述块可折叠（复用 Obsidian 的 foldService 指示器/占位）；
 *   2. 引述内的 pipe table 在非编辑态渲染成真正的表格。
 *
 * 表格用 MarkdownRenderer 渲染整段「带 > 前缀」的源码，因此得到的是阅读
 * 视图同款 `<blockquote><table>`，主题、对齐、链接都一致。光标进入表格
 * 源码范围时自动让位，恢复原始管道行供编辑。
 */

import {
	Decoration,
	DecorationSet,
	EditorView,
	WidgetType,
} from '@codemirror/view';
import { foldService, syntaxTree } from '@codemirror/language';
import { EditorState, RangeSetBuilder, StateField, type Extension } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { MarkdownRenderer, editorInfoField, editorLivePreviewField, type Plugin } from 'obsidian';
import { mdEmojiBypass } from './emojiShortcodes';
import {
	isQuoteBlockStart,
	quoteBlockEnd,
	quoteTableEnd,
	splitQuotePrefix,
} from './quoteBlockModel';

function touchedBy(state: EditorState, from: number, to: number): boolean {
	return state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

/** 代码块/公式里的 `> |` 不能当引述表格。 */
function inCodeOrMath(state: EditorState, pos: number): boolean {
	let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1);
	for (; node; node = node.parent) {
		if (/codeblock|code-fence|math/i.test(node.name)) return true;
	}
	return false;
}

interface FenceState {
	char: '`' | '~';
	length: number;
	/** 0 = 顶格围栏；>0 = 引述内的围栏。 */
	depth: number;
}

/** 识别一行（含引述前缀）是否开启 fenced code block。 */
function fenceOpen(text: string): FenceState | null {
	const quote = splitQuotePrefix(text);
	const content = quote ? quote.content : text;
	const m = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(content);
	if (!m) return null;
	return { char: m[1][0] as '`' | '~', length: m[1].length, depth: quote?.depth ?? 0 };
}

function fenceClose(text: string, fence: FenceState): boolean {
	const quote = splitQuotePrefix(text);
	if (fence.depth === 0) {
		const top = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(text);
		return !!top && top[1][0] === fence.char && top[1].length >= fence.length;
	}
	if (!quote) return true;
	const content = quote.content;
	const m = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(content);
	return !!m && m[1][0] === fence.char && m[1].length >= fence.length;
}

class QuoteTableWidget extends WidgetType {
	constructor(
		readonly source: string,
		readonly path: string,
		readonly plugin: Plugin,
	) {
		super();
	}

	eq(other: WidgetType): boolean {
		return (
			other instanceof QuoteTableWidget &&
			other.source === this.source &&
			other.path === this.path
		);
	}

	ignoreEvent(): boolean {
		return false;
	}

	toDOM(): HTMLElement {
		const el = document.createElement('div');
		el.className = 'markdown-rendered vt-quote-table-widget';
		// 与 nativeEmbed 相同：渲染失败不能把宿主编辑器一起打挂。
		queueMicrotask(() => {
			try {
				MarkdownRenderer.render(this.plugin.app, this.source, el, this.path, this.plugin).catch(
					() => {
						el.textContent = this.source;
					},
				);
			} catch (err) {
				el.textContent = this.source;
				console.error('[vt-quote-table] render failed:', err);
			}
		});
		return el;
	}
}

function buildTableDecorations(state: EditorState, plugin: Plugin): DecorationSet {
	if (!state.field(editorLivePreviewField, false) || state.facet(mdEmojiBypass)) {
		return Decoration.none;
	}
	const doc = state.doc;
	const builder = new RangeSetBuilder<Decoration>();
	const thisPath =
		(state.field(editorInfoField, false) as { file?: { path?: string } } | null)?.file?.path ?? '';
	let i = 1;
	let fence: FenceState | null = null;
	while (i <= doc.lines) {
		const line = doc.line(i);
		if (fence) {
			// 引述内的围栏随引述结束/降层；当前行可能已经是新的引述块，继续往下识别。
			const quote = splitQuotePrefix(line.text);
			if (fence.depth > 0 && (!quote || quote.depth < fence.depth)) {
				fence = null;
			} else {
				if (fenceClose(line.text, fence)) fence = null;
				i++;
				continue;
			}
		}
		const opened = fenceOpen(line.text);
		if (opened) {
			fence = opened;
			i++;
			continue;
		}
		const endIndex = quoteTableEnd(
			(index) => (index < doc.lines ? doc.line(index + 1).text : null),
			i - 1,
		);
		if (endIndex < 0) {
			i++;
			continue;
		}
		const last = doc.line(endIndex + 1);
		const from = line.from;
		const to = last.to;
		if (!inCodeOrMath(state, from) && !touchedBy(state, from, to)) {
			const source = state.sliceDoc(from, to);
			builder.add(
				from,
				to,
				Decoration.replace({
					widget: new QuoteTableWidget(source, thisPath, plugin),
					block: true,
				}),
			);
		}
		i = endIndex + 2;
	}
	return builder.finish();
}

/**
 * StateField 而非 ViewPlugin：表格替换跨行，CM6 只允许 StateField 提供
 * 替换换行的 decoration。
 */
export function quoteTableExtension(plugin: Plugin): Extension {
	const field = StateField.define<DecorationSet>({
		create: (state) => {
			try {
				return buildTableDecorations(state, plugin);
			} catch (err) {
				console.error('[vt-quote-table] decorate failed:', err);
				return Decoration.none;
			}
		},
		update: (value, tr) => {
			const wasLive = tr.startState.field(editorLivePreviewField, false);
			const nowLive = tr.state.field(editorLivePreviewField, false);
			if (!tr.docChanged && !tr.selection && wasLive === nowLive) return value;
			try {
				return buildTableDecorations(tr.state, plugin);
			} catch (err) {
				console.error('[vt-quote-table] decorate failed:', err);
				return Decoration.none;
			}
		},
		provide: (f) => EditorView.decorations.from(f),
	});
	return field;
}

/**
 * 整个引述块的折叠服务。只在连续引述块的第一行给指示器；折叠范围从首行
 * 行尾到块末行行尾，和 Obsidian 普通块折叠一致。
 */
export const quoteBlockFoldService: Extension = foldService.of((state, lineStart) => {
	const line = state.doc.lineAt(lineStart);
	const lineAt = (index: number): string | null =>
		index >= 0 && index < state.doc.lines ? state.doc.line(index + 1).text : null;
	const index = line.number - 1;
	if (!splitQuotePrefix(line.text) || !isQuoteBlockStart(lineAt, index)) return null;
	const endIndex = quoteBlockEnd(lineAt, index);
	if (endIndex < 0) return null;
	const last = state.doc.line(endIndex + 1);
	return last.to > line.to ? { from: line.to, to: last.to } : null;
});
