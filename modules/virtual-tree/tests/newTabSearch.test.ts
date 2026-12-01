/** 新标签页网页搜索 URL 模板：{q} 替换与无模板时的降级。 */
import { describe, expect, it } from 'vitest';
import { buildWebSearchUrl } from '../src/panels/newTabSearch';

describe('buildWebSearchUrl', () => {
  it('替换 {q}（含多次出现）并编码关键词', () => {
    expect(buildWebSearchUrl('https://www.bing.com/search?q={q}', 'hello world')).toBe(
      'https://www.bing.com/search?q=hello%20world',
    );
    expect(buildWebSearchUrl('https://example.com/?q={q}&source={q}', 'a&b')).toBe(
      'https://example.com/?q=a%26b&source=a%26b',
    );
  });

  it('模板没有 {q} 时把关键词追加到末尾', () => {
    expect(buildWebSearchUrl('https://example.com/search?q=', '中文')).toBe(
      'https://example.com/search?q=%E4%B8%AD%E6%96%87',
    );
  });

  it('空模板或纯空白返回 null，交由调用方提示', () => {
    expect(buildWebSearchUrl('', 'x')).toBeNull();
    expect(buildWebSearchUrl('   ', 'x')).toBeNull();
    expect(buildWebSearchUrl(undefined, 'x')).toBeNull();
  });

  it('空关键词仍可打开搜索首页', () => {
    expect(buildWebSearchUrl('https://www.bing.com/search?q={q}', '')).toBe(
      'https://www.bing.com/search?q=',
    );
  });
});
