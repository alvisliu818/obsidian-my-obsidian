import { describe, expect, it } from 'vitest';
import { normalizeStatusBarLayout } from '../src/core/statusBarLayout';

describe('status bar layout setting', () => {
  it('defaults to the native layout', () => {
    expect(normalizeStatusBarLayout(undefined)).toBe('default');
    expect(normalizeStatusBarLayout('')).toBe('default');
    expect(normalizeStatusBarLayout('default')).toBe('default');
    expect(normalizeStatusBarLayout('garbage')).toBe('default');
  });

  it('keeps the explicit full-row mode', () => {
    expect(normalizeStatusBarLayout('full')).toBe('full');
  });
});
