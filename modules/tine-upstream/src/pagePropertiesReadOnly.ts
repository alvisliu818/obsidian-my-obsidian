import { createSignal } from "solid-js";

/** 页面属性在 Tine 里是否只读。
 *
 * 默认 false：独立运行 Tine 时保持它原本的可编辑行为。Obsidian 模块通过
 * `editor.prefs` 下发开关，插件默认值是 true。这里只拦 Tine 自己的属性
 * 编辑入口（属性行、完整 YAML、Tine 属性面板），Obsidian 原生属性面板
 * 不读这个信号。
 */
const [pagePropertiesReadOnly, setPagePropertiesReadOnly] = createSignal(false);

export { pagePropertiesReadOnly, setPagePropertiesReadOnly };
