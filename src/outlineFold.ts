/**
 * 原生 Markdown 编辑器（源码 / Live Preview）的大纲懒折叠。
 *
 * Obsidian 原生编辑器不认识 Logseq 的 `collapsed:: true`。大页面打开时全部
 * 子块都处于展开态，CM6 需要测量整页高度，滚动条/折叠线也会按全量文档计算。
 * 这里做两件事：
 *
 *  1. `foldService`：把每个列表项当作大纲块，返回「标题行行尾 → 子树末行」
 *     的折叠范围，交给 Obsidian 核心的折叠箭头/占位符渲染；
 *  2. ViewPlugin：页面首次进入时，把 `collapsed:: true` 的块一次性提交为
 *     `foldEffect`，折叠子树不进入 DOM。嵌套范围同时提交，父块展开后子块
 *     的折叠状态仍然保留（与 Tine 的块级 collapsed 语义一致）。
 *
 * 只在原生 Markdown 编辑器生效：md-editor 的块编辑器/代码块内嵌编辑器没有
 * `editorInfoField`，插件会直接跳过。
 */
import { foldEffect, foldService } from '@codemirror/language';
import { editorInfoField, type Plugin } from 'obsidian';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import {
	getOutlineIndex,
	initialCollapsedRanges,
	outlineFoldRangeAt,
} from '../modules/shared/outlineFold';

const outlineFoldService = foldService.of((state, lineStart) => {
	if (!state.field(editorInfoField, false)) return null;
	return outlineFoldRangeAt(getOutlineIndex(state.doc), lineStart);
});

const autoFoldCollapsedOutline = ViewPlugin.fromClass(
	class {
		private path: string | null = null;
		private applied = false;
		private timer: ReturnType<typeof setTimeout> | null = null;

		constructor(view: EditorView) {
			this.path = this.currentPath(view);
			this.schedule(view);
		}

		update(update: ViewUpdate): void {
			const path = this.currentPath(update.view);
			if (path && path !== this.path) {
				this.path = path;
				this.applied = false;
				this.schedule(update.view);
			}
		}

		destroy(): void {
			if (this.timer !== null) clearTimeout(this.timer);
			this.timer = null;
		}

		private currentPath(view: EditorView): string | null {
			const info = view.state.field(editorInfoField, false);
			return info?.file?.path ?? null;
		}

		private schedule(view: EditorView): void {
			if (this.applied || this.timer !== null) return;
			this.timer = setTimeout(() => {
				this.timer = null;
				if (this.applied || !view.dom.isConnected) return;
				// 只处理 Markdown 编辑器；代码文件/块编辑器没有 editorInfoField。
				if (!view.state.field(editorInfoField, false)) return;
				this.applied = true;
				const ranges = initialCollapsedRanges(getOutlineIndex(view.state.doc));
				if (ranges.length === 0) return;
				try {
					view.dispatch({ effects: ranges.map((range) => foldEffect.of(range)) });
				} catch {
					// 视图在调度与执行之间被销毁/重建时忽略；下一次打开会重新折叠。
				}
			}, 0);
		}
	},
);

const nativeOutlineFoldExtension = [outlineFoldService, autoFoldCollapsedOutline];

/** 挂到宿主插件；onload 里调用一次。 */
export function registerNativeOutlineFold(plugin: Plugin): void {
	plugin.registerEditorExtension(nativeOutlineFoldExtension);
	plugin.addCommand({
		id: 'fold-collapsed-outline',
		name: '按 collapsed:: 折叠当前大纲',
		editorCallback: (editor) => {
			const ranges = getOutlineIndex(editor.cm.state.doc).collapsedRanges;
			if (ranges.length === 0) return;
			editor.cm.dispatch({ effects: ranges.map((range) => foldEffect.of(range)) });
		},
	});
}
