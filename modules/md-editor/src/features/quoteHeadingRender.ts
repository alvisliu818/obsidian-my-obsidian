/**
 * 原生 Markdown 编辑器（Live Preview）：渲染引述块内的 ATX 标题。
 *
 * Obsidian 1.15 的 Live Preview 把 `> # 标题` 整行只当引述行
 * （`.HyperMD-quote`），不产出标题语义：`#` 原样显示，也没有标题字号。
 * 阅读视图与块编辑器静态渲染正常，只有原生实时预览缺这一层。
 *
 * 这里沿用 Obsidian 自己的标题类做纯视图装饰：
 *   - 行上补 `HyperMD-header` / `HyperMD-header-N`，字号/字重/颜色直接
 *     复用主题变量；
 *   - 正文补 `cm-header` / `cm-header-N`；
 *   - `#` 标记补原生 `cm-formatting-header` 类；非活动行由 CSS 把标记
 *     字号压到 0（与原生标题隐藏源码的行为一致），光标进入该行后恢复
 *     原始 `#`，可正常编辑；
 *   - 文档一个字都不改，保存/往返零影响。
 *
 * 只在 Live Preview 生效；MD 编辑器自家的 CM 实例经 `mdEmojiBypass` 让位
 * （那边是单块编辑器，不需要整篇的引述标题渲染）。
 */

import {
	Decoration,
	ViewPlugin,
	type DecorationSet,
	type EditorView,
	type PluginValue,
	type ViewUpdate,
} from '@codemirror/view';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import { editorLivePreviewField } from 'obsidian';
import { codeRangesInView, mdEmojiBypass } from './emojiShortcodes';
import { scanQuoteHeadingLine } from './quoteBlockModel';

/** 原生编辑器 Live Preview 的引述标题渲染扩展。 */
export const quoteHeadingEditorExtension: Extension = ViewPlugin.fromClass(
	class implements PluginValue {
		decorations: DecorationSet = Decoration.none;
		constructor(view: EditorView) {
			this.compute(view);
		}
		update(u: ViewUpdate): void {
			// 视口/文档/选区变化、live-preview ↔ 源码模式切换都要重算；只扫
			// 可视行，成本与文档大小解耦。
			this.compute(u.view);
		}
		private compute(view: EditorView): void {
			const livePreview = view.state.field(editorLivePreviewField, false);
			if (view.state.facet(mdEmojiBypass) || !livePreview) {
				this.decorations = Decoration.none;
				return;
			}
			const doc = view.state.doc;
			const codeRanges = codeRangesInView(view);
			const builder = new RangeSetBuilder<Decoration>();
			for (const vr of view.visibleRanges) {
				let pos = vr.from;
				while (pos <= vr.to) {
					const line = doc.lineAt(pos);
					const hit = scanQuoteHeadingLine(line.text);
					if (hit && !codeRanges.some((c) => line.from < c.to && line.to > c.from)) {
						builder.add(
							line.from,
							line.from,
							Decoration.line({
								class: `HyperMD-header HyperMD-header-${hit.level} vt-quote-heading`,
								attributes: { 'data-vt-qh-level': String(hit.level) },
							}),
						);
						// 标记与正文分开上类：标记在非活动行要被 CSS 隐藏，正文
						// 始终保留标题字号。RangeSetBuilder 要求按 from 升序添加。
						builder.add(
							line.from + hit.markerFrom,
							line.from + hit.markerEnd,
							Decoration.mark({
								class:
									`cm-formatting cm-formatting-header cm-formatting-header-${hit.level} ` +
									`cm-header cm-header-${hit.level} vt-quote-heading-mark`,
							}),
						);
						const contentTo = line.from + hit.contentTo;
						if (line.from + hit.contentFrom < contentTo) {
							builder.add(
								line.from + hit.contentFrom,
								contentTo,
								Decoration.mark({
									class: `cm-header cm-header-${hit.level} vt-quote-heading-text`,
								}),
							);
						}
						if (hit.closingTo > hit.closingFrom) {
							builder.add(
								line.from + hit.closingFrom,
								line.from + hit.closingTo,
								Decoration.mark({
									class:
										`cm-formatting cm-formatting-header cm-formatting-header-${hit.level} ` +
										`cm-header cm-header-${hit.level} vt-quote-heading-mark`,
								}),
							);
						}
					}
					if (line.to >= vr.to) break;
					pos = line.to + 1;
				}
			}
			this.decorations = builder.finish();
		}
	},
	{ decorations: (v) => v.decorations },
);
