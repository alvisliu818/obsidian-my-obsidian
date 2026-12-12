import { beforeAll, describe, expect, it } from 'vitest';

let buildLanSendPlan: typeof import('../src/upstream/sync/send-plan').buildLanSendPlan;
let lanSendPlanHasPayload: typeof import('../src/upstream/sync/send-plan').lanSendPlanHasPayload;
type LanSendNode = import('../src/upstream/sync/send-plan').LanSendNode;

beforeAll(async () => {
  // types.ts checks window.require while picking a mobile receive default.
  (globalThis as unknown as { window: Record<string, unknown> }).window = {};
  ({ buildLanSendPlan, lanSendPlanHasPayload } = await import(
    '../src/upstream/sync/send-plan'
  ));
});

const MB = 1024 * 1024;

function folder(path: string, children: LanSendNode[]): LanSendNode {
  return { kind: 'folder', path, children };
}

function file(path: string, size = 10): LanSendNode {
  return { kind: 'file', path, size };
}

const limits = {
  scope: '' as const,
  localMaxBytes: 0,
  peerMaxBytes: 0,
  isInternal: (path: string) =>
    path === '.obsidian' || path.startsWith('.obsidian/'),
};

describe('buildLanSendPlan', () => {
  it('keeps the selected folder and walks nested folders parent-first', () => {
    const plan = buildLanSendPlan(
      folder('notes', [
        file('notes/a.md'),
        folder('notes/sub', [file('notes/sub/b.md')]),
      ]),
      limits,
    );
    expect(plan.blocked).toBeUndefined();
    expect(plan.folders).toEqual(['notes', 'notes/sub']);
    expect(plan.files).toEqual(['notes/a.md', 'notes/sub/b.md']);
    expect(plan.skipped).toEqual([]);
    expect(lanSendPlanHasPayload(plan)).toBe(true);
  });

  it('keeps an empty folder sendable', () => {
    const plan = buildLanSendPlan(folder('empty', []), limits);
    expect(plan.folders).toEqual(['empty']);
    expect(plan.files).toEqual([]);
    expect(lanSendPlanHasPayload(plan)).toBe(true);
  });

  it('blocks a path outside the shared scope', () => {
    const plan = buildLanSendPlan(folder('other', [file('other/a.md')]), {
      ...limits,
      scope: 'notes',
    });
    expect(plan.blocked).toBe('outside-scope');
    expect(plan.folders).toEqual([]);
    expect(plan.files).toEqual([]);
  });

  it('reports internal folders and size limits instead of dropping them', () => {
    const plan = buildLanSendPlan(
      folder('notes', [
        file('notes/ok.md', MB),
        file('notes/local-large.bin', 5 * MB),
        file('notes/peer-large.bin', 3 * MB),
        folder('.obsidian', [file('.obsidian/app.json')]),
      ]),
      {
        ...limits,
        localMaxBytes: 4 * MB,
        peerMaxBytes: 2 * MB,
      },
    );
    expect(plan.files).toEqual(['notes/ok.md']);
    expect(plan.skipped).toEqual([
      { path: 'notes/local-large.bin', reason: 'local-limit' },
      { path: 'notes/peer-large.bin', reason: 'peer-limit' },
      { path: '.obsidian', reason: 'internal' },
    ]);
  });

  it('blocks an internal root outright', () => {
    const plan = buildLanSendPlan(file('.obsidian/app.json'), limits);
    expect(plan.blocked).toBe('internal');
    expect(plan.files).toEqual([]);
  });
});
