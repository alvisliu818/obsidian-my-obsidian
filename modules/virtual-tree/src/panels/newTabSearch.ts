/**
 * 新标签页「网页搜索」URL 构造（纯函数，便于单测）。
 *
 * `{q}` 可以出现多次（例如 `https://example.com/?q={q}&from=start`）；
 * 没写 `{q}` 时退化为「模板 + 编码后的关键词」，兼容简单的搜索根地址。
 */
export function buildWebSearchUrl(template: string | undefined, query: string): string | null {
  const base = String(template ?? '').trim();
  if (!base) return null;
  const encoded = encodeURIComponent(query);
  return base.includes('{q}') ? base.split('{q}').join(encoded) : `${base}${encoded}`;
}
