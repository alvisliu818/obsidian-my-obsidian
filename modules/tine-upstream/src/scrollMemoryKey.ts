/** The property that remembers where a view's reading position was:
 *  `tine.scroll`. On a block it is that block's zoom level; on the page's own
 *  header it is the page as read unfocused. `tine.*` is view state, so both the
 *  renderers (`is_render_hidden_prop`) and every editor hide it
 *  (editor/properties.ts `editorHidePolicy`); the page-properties chips filter
 *  it explicitly (Page.tsx), since page headers have their own hidden list.
 *  Markdown writes `tine.scroll:: 640`, Org a drawer/`#+tine.scroll:` line. */
export const SCROLL_MEMORY_KEY = "tine.scroll";

/** Normalized like every property key (propertyKeyNorm): case, spaces and
 *  underscores are the same key. */
export function isScrollMemoryProperty(key: string): boolean {
  return key.trim().toLowerCase().replace(/[\s_]+/g, "-") === SCROLL_MEMORY_KEY;
}
