/** 新标签页设置的缺省值与 data.json 消毒规则。 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIRTUAL_TREE_SETTINGS, virtualTreeSettingsFrom } from '../src/types';

describe('virtualTreeSettingsFrom: new tab', () => {
  it('缺省接管「+」、三个分区全开、启动不自动打开', () => {
    const s = virtualTreeSettingsFrom({});
    expect(s.newTabReplacePlus).toBe(true);
    expect(s.newTabShowPinned).toBe(true);
    expect(s.newTabShowRecent).toBe(true);
    expect(s.newTabShowFavorites).toBe(true);
    expect(s.newTabOpenOnStartup).toBe(false);
    expect(s.newTabSectionOrder).toBe('pinned,recent,favorites');
    expect(s.newTabItemSort).toBe('time');
    expect(s.newTabWebSearchUrl).toBe('https://www.bing.com/search?q={q}');
    expect(s.newTabPinned).toEqual([]);
    expect(DEFAULT_VIRTUAL_TREE_SETTINGS.newTabReplacePlus).toBe(true);
    expect(DEFAULT_VIRTUAL_TREE_SETTINGS.newTabItemSort).toBe('time');
  });

  it('显式 false / 空顺序能关闭接管与全部分区', () => {
    const s = virtualTreeSettingsFrom({
      newTabReplacePlus: false,
      newTabShowPinned: false,
      newTabShowRecent: false,
      newTabShowFavorites: false,
      newTabOpenOnStartup: true,
      newTabSectionOrder: '',
    });
    expect(s.newTabReplacePlus).toBe(false);
    expect(s.newTabShowPinned).toBe(false);
    expect(s.newTabShowRecent).toBe(false);
    expect(s.newTabShowFavorites).toBe(false);
    expect(s.newTabOpenOnStartup).toBe(true);
    expect(s.newTabSectionOrder).toBe('pinned,recent,favorites');
  });

  it('固定条目按 favorites 规则消毒（非法丢弃、上限截断）', () => {
    const raw = [
      { mountId: 'root', rel: 'a.md', name: 'A', isDir: false, ts: 1 },
      { mountId: '', rel: 'bad.md', name: 'B' },
      null,
    ];
    const s = virtualTreeSettingsFrom({ newTabPinned: raw });
    expect(s.newTabPinned).toHaveLength(1);
    expect(s.newTabPinned?.[0].name).toBe('A');
  });

  it('自定义分区顺序原样保留（视图侧负责过滤未知 key）', () => {
    expect(virtualTreeSettingsFrom({ newTabSectionOrder: 'favorites,pinned' }).newTabSectionOrder).toBe(
      'favorites,pinned',
    );
  });

  it('条目排序只接受 time/name/type，非法值回落 time', () => {
    expect(virtualTreeSettingsFrom({ newTabItemSort: 'name' }).newTabItemSort).toBe('name');
    expect(virtualTreeSettingsFrom({ newTabItemSort: 'type' }).newTabItemSort).toBe('type');
    expect(virtualTreeSettingsFrom({ newTabItemSort: 'unknown' }).newTabItemSort).toBe('time');
  });

  it('网页搜索 URL 允许显式留空（关闭入口）', () => {
    expect(virtualTreeSettingsFrom({ newTabWebSearchUrl: '  ' }).newTabWebSearchUrl).toBe('');
    expect(
      virtualTreeSettingsFrom({ newTabWebSearchUrl: 'https://example.com/?q={q}' }).newTabWebSearchUrl,
    ).toBe('https://example.com/?q={q}');
  });
});
