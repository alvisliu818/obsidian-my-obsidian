/**
 * 两个工具栏自动隐藏开关（用户 2026-12-09 要求拆分）：
 * 挂载面板与最近使用面板互不影响，缺省都开启。
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_VIRTUAL_TREE_SETTINGS, virtualTreeSettingsFrom } from '../src/types';

describe('virtualTreeSettingsFrom: toolbar auto-hide switches', () => {
  it('缺省都开启', () => {
    expect(DEFAULT_VIRTUAL_TREE_SETTINGS.mountToolbarAutoHide).toBe(true);
    expect(DEFAULT_VIRTUAL_TREE_SETTINGS.recentToolbarAutoHide).toBe(true);
    expect(virtualTreeSettingsFrom({}).mountToolbarAutoHide).toBe(true);
    expect(virtualTreeSettingsFrom({}).recentToolbarAutoHide).toBe(true);
  });

  it('两个开关彼此独立，显式 false 才关闭', () => {
    const mountOff = virtualTreeSettingsFrom({ mountToolbarAutoHide: false });
    expect(mountOff.mountToolbarAutoHide).toBe(false);
    expect(mountOff.recentToolbarAutoHide).toBe(true);

    const recentOff = virtualTreeSettingsFrom({ recentToolbarAutoHide: false });
    expect(recentOff.mountToolbarAutoHide).toBe(true);
    expect(recentOff.recentToolbarAutoHide).toBe(false);
  });
});
