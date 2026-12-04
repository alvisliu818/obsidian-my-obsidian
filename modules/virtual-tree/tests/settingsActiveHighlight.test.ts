/**
 * 虚拟文档树「始终高亮当前文档」设置（用户 2026-12-04 需求）。
 * 缺省开启；只有显式 false 才关闭。
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIRTUAL_TREE_SETTINGS, virtualTreeSettingsFrom } from '../src/types';

describe('virtualTreeSettingsFrom: mountHighlightActiveFile', () => {
  it('缺省开启', () => {
    expect(DEFAULT_VIRTUAL_TREE_SETTINGS.mountHighlightActiveFile).toBe(true);
    expect(virtualTreeSettingsFrom({}).mountHighlightActiveFile).toBe(true);
  });

  it('显式 false 才关闭，其余值保持开启', () => {
    expect(virtualTreeSettingsFrom({ mountHighlightActiveFile: false }).mountHighlightActiveFile).toBe(false);
    expect(virtualTreeSettingsFrom({ mountHighlightActiveFile: true }).mountHighlightActiveFile).toBe(true);
    expect(virtualTreeSettingsFrom({ mountHighlightActiveFile: 'off' }).mountHighlightActiveFile).toBe(true);
  });
});
