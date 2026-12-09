import { describe, expect, it } from 'vitest';
import { normalizeStatusBarLayout } from '../src/core/statusBarLayout';

describe('status bar layout setting', () => {
  it('defaults to the native layout', () => {
    expect(normalizeStatusBarLayout(undefined)).toBe('default');
    expect(normalizeStatusBarLayout('')).toBe('default');
    expect(normalizeStatusBarLayout('default')).toBe('default');
    expect(normalizeStatusBarLayout('garbage')).toBe('default');
  });

  it('keeps the explicit max mode and migrates the old full mode', () => {
    expect(normalizeStatusBarLayout('max')).toBe('max');
    expect(normalizeStatusBarLayout('full')).toBe('max');
  });
});
