import { beforeAll, describe, expect, it } from 'vitest';

let SyncHistoryService: typeof import('../src/upstream/history/sync-history-service').SyncHistoryService;
let TFileClass: typeof import('obsidian').TFile;

interface Entry {
  id: string;
  timestamp: number;
  type: string;
  path: string;
  hasSnapshot: boolean;
  snapshotId?: string;
  details?: Record<string, unknown>;
}

function makeFile(path: string): InstanceType<typeof TFileClass> {
  const file = new TFileClass() as InstanceType<typeof TFileClass> & { path: string };
  file.path = path;
  return file;
}

function makeHarness() {
  const writes = new Map<string, string | Uint8Array>();
  const files = new Map<string, { path: string; bytes: Uint8Array }>();
  const snapshots = new Map<string, Uint8Array>();
  const adapter = {
    read: async (path: string) => String(writes.get(path) ?? ''),
    write: async (path: string, data: string) => {
      writes.set(path, data);
    },
    writeBinary: async (path: string, data: ArrayBuffer) => {
      writes.set(path, new Uint8Array(data));
    },
    exists: async (path: string) => writes.has(path) || files.has(path),
    mkdir: async () => undefined,
  };
  const vault = {
    adapter,
    getAbstractFileByPath: (path: string) => {
      const hit = files.get(path);
      return hit ? makeFile(path) : null;
    },
    readBinary: async (file: { path: string }) => files.get(file.path)?.bytes ?? new Uint8Array(),
  };
  const external = {
    isExternal: () => false,
    archivePath: () => null,
    read: async () => null,
    write: async () => undefined,
  };
  const service = new SyncHistoryService({
    vault: vault as never,
    external: external as never,
    versionStore: () => ({
      read: async (hash: string) => snapshots.get(hash) ?? null,
      list: async () => [],
    }) as never,
  });
  return { service, writes, files, snapshots };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function waitFor(predicate: () => boolean, timeout = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('timed out waiting for history archive');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

beforeAll(async () => {
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  ({ SyncHistoryService } = await import('../src/upstream/history/sync-history-service'));
  ({ TFile: TFileClass } = await import('obsidian'));
  const { setConfigDir } = await import('../src/upstream/constants');
  setConfigDir('.obsidian');
});

describe('SyncHistoryService conflict archive', () => {
  it('lists a fast-forward change without copying it to the archive folder', async () => {
    const { service, files, writes } = makeHarness();
    files.set('notes/a.md', { path: 'notes/a.md', bytes: new TextEncoder().encode('new') });
    service.record({
      id: '1',
      timestamp: 1000,
      type: 'remote-overwrite',
      path: 'notes/a.md',
      hasSnapshot: false,
      details: { isText: true },
    } as Entry as never);
    await tick();

    const item = service.getSessions()[0].items[0];
    expect(item.conflict).toBe(false);
    expect(item.beforePath).toBeUndefined();
    expect(item.afterPath).toBeUndefined();
    expect([...writes.keys()].some((path) => path.includes('/history/archive/'))).toBe(false);
  });

  it('archives both sides of a real conflict', async () => {
    const { service, files, writes } = makeHarness();
    files.set('notes/a.md', { path: 'notes/a.md', bytes: new TextEncoder().encode('merged') });
    files.set('notes/a (conflict abc123).md', {
      path: 'notes/a (conflict abc123).md',
      bytes: new TextEncoder().encode('local edit'),
    });
    service.record({
      id: '2',
      timestamp: 2000,
      type: 'conflict-backup',
      path: 'notes/a.md',
      hasSnapshot: false,
      details: { isText: true, conflict: true, conflictCopy: 'notes/a (conflict abc123).md' },
    } as Entry as never);

    const item = service.getSessions()[0].items[0];
    await waitFor(() => !!item.afterPath);
    expect(item.conflict).toBe(true);
    expect(item.beforePath).toBeTruthy();
    expect(item.afterPath).toBeTruthy();
    expect(item.sizeBefore).toBe('local edit'.length);
    expect(item.sizeAfter).toBe('merged'.length);
    expect([...writes.keys()].filter((path) => path.includes('/history/archive/'))).toHaveLength(2);
  });

  it('archives a delete/edit conflict and keeps the path marked as present', async () => {
    const { service, files, writes, snapshots } = makeHarness();
    files.set('notes/b.md', { path: 'notes/b.md', bytes: new TextEncoder().encode('edited here') });
    snapshots.set('snap-b', new TextEncoder().encode('edited here'));
    service.record({
      id: '3',
      timestamp: 3000,
      type: 'remote-delete',
      path: 'notes/b.md',
      hasSnapshot: true,
      snapshotId: 'snap-b',
      details: { isText: true, conflict: true },
    } as Entry as never);
    const item = service.getSessions()[0].items[0];
    await waitFor(() => !!item.beforePath);

    expect(item.conflict).toBe(true);
    expect(item.deleted).toBeFalsy();
    expect(item.beforePath).toBeTruthy();
    expect([...writes.keys()].some((path) => path.includes('/history/archive/'))).toBe(true);
  });

  it('finds the newest history entry for a path', async () => {
    const { service, files } = makeHarness();
    files.set('notes/a.md', { path: 'notes/a.md', bytes: new TextEncoder().encode('current') });
    service.record({
      id: 'old',
      timestamp: 4000,
      type: 'local-send',
      path: 'notes/a.md',
      hasSnapshot: false,
      details: { isText: true },
    } as Entry as never);
    service.record({
      id: 'new',
      timestamp: 5000,
      type: 'remote-overwrite',
      path: 'notes/a.md',
      hasSnapshot: false,
      details: { isText: true },
    } as Entry as never);
    await tick();

    expect(service.findLatest('notes/a.md')?.timestamp).toBe(5000);
    expect(service.findLatest('notes/missing.md')).toBeUndefined();
  });

  it('folds existing sync-log entries into an empty history once', async () => {
    const { service, writes } = makeHarness();
    await service.loadFromDisk();
    const entries: Entry[] = [
      { id: 'a', timestamp: 10_000, type: 'local-send', path: 'notes/a.md', hasSnapshot: false, details: { isText: true, op: 'added' } },
      { id: 'b', timestamp: 10_100, type: 'remote-overwrite', path: 'notes/b.md', hasSnapshot: false, details: { isText: true } },
      { id: 'c', timestamp: 10_200, type: 'local-send', path: 'notes/c.md', hasSnapshot: false, details: { isText: true, reason: 'delete' } },
    ];
    await service.backfillFromLog(entries as never[]);

    const sessions = service.getSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].items.map((item) => item.op)).toEqual(['added', 'modified', 'deleted']);
    expect([...writes.keys()].some((path) => path.endsWith('sync-history.backfilled'))).toBe(true);

    await service.backfillFromLog(entries as never[]);
    expect(service.getSessions()).toHaveLength(1);
  });
});
