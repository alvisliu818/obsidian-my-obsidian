/**
 * 原生 Markdown 编辑器（Live Preview）的代码块折叠。
 *
 * 只提供 foldService：Obsidian 自带的折叠指示器、折叠态、`…` 占位与捷径
 * 都由核心的 `foldable()`/`codeFolding()` 统一处理，这里额外提供围栏范围即可；
 * 不重复注册 foldGutter，避免和核心/主题的折叠 UI 打架。
 *
 * 用 `editorLivePreviewField` 限定在实时预览：源码模式与 md-editor 的块编辑器
 * 不显示折叠指示器。桌面/移动端都注册；模块卸载时 Obsidian 会回收扩展。
 */
import { foldService } from '@codemirror/language';
import { editorLivePreviewField, type Plugin } from 'obsidian';
import { findFenceFoldRange } from '../modules/code-editor/src/exec/nativeFenceFold';

export const nativeCodeBlockFoldExtension = foldService.of((state, lineStart) => {
	if (!state.field(editorLivePreviewField, false)) return null;
	return findFenceFoldRange(state.doc, lineStart);
});

/** 挂到宿主插件；onload 里调用一次。 */
export function registerNativeCodeBlockFold(plugin: Plugin): void {
	plugin.registerEditorExtension(nativeCodeBlockFoldExtension);
}
