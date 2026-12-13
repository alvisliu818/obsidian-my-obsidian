import { beforeAll, describe, expect, it } from 'vitest';

let deviceSuffixedPath: typeof import('../src/upstream/sync/sync-coordinator').deviceSuffixedPath;

beforeAll(async () => {
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  ({ deviceSuffixedPath } = await import('../src/upstream/sync/sync-coordinator'));
});

describe('deviceSuffixedPath', () => {
  it('puts the device before a normal extension', () => {
    expect(deviceSuffixedPath('260817/notes/plan.md', 'vivo-V2171A')).toBe(
      '260817/notes/plan_vivo-V2171A.md',
    );
  });

  it('keeps earlier dots inside the name', () => {
    expect(deviceSuffixedPath('260817/a.b.pdf', 'DESKTOP-ACER')).toBe(
      '260817/a.b_DESKTOP-ACER.pdf',
    );
  });

  it('treats a leading dot as part of the name', () => {
    expect(deviceSuffixedPath('260817/.gitignore', 'phone')).toBe(
      '260817/.gitignore_phone',
    );
    expect(deviceSuffixedPath('260817/noext', 'phone')).toBe('260817/noext_phone');
  });

  it('makes the device safe for a file name', () => {
    expect(deviceSuffixedPath('260817/plan.md', 'MacBook Pro/2')).toBe(
      '260817/plan_MacBook-Pro-2.md',
    );
  });

  it('numbers a second candidate', () => {
    expect(deviceSuffixedPath('260817/plan.md', 'phone', 2)).toBe(
      '260817/plan_phone-2.md',
    );
  });
});
