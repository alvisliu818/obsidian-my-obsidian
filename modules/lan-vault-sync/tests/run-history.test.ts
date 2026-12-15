import { describe, expect, it } from "vitest";
import type { DataAdapter } from "obsidian";
import { LanRunHistoryStore } from "../src/manual/run-history";
import { emptyRunCounts, type LanRunRecord } from "../src/manual/types";

class MemoryAdapter {
  files = new Map<string, string>();

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async read(path: string): Promise<string> {
    const value = this.files.get(path);
    if (value === undefined) throw new Error("missing");
    return value;
  }

  async write(path: string, data: string): Promise<void> {
    this.files.set(path, data);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const value = this.files.get(oldPath);
    if (value === undefined) throw new Error("missing");
    this.files.delete(oldPath);
    this.files.set(newPath, value);
  }
}

function record(index: number): LanRunRecord {
  const startedAt = 1_700_000_000_000 + index;
  return {
    id: `r${index}`,
    taskId: "task",
    taskName: "Task",
    trigger: "manual",
    outcome: "success",
    startedAt,
    finishedAt: startedAt + 10,
    durationMs: 10,
    counts: emptyRunCounts(),
    items: [],
  };
}

describe("LanRunHistoryStore", () => {
  it("keeps the newest 100 records per task and reloads them", async () => {
    const adapter = new MemoryAdapter();
    const store = new LanRunHistoryStore(adapter as unknown as DataAdapter, ".obsidian", "plugin");
    await store.load();
    for (let index = 0; index < 105; index++) store.append(record(index));
    store.append({
      ...record(200),
      id: "live",
      trigger: "live",
      counts: { ...emptyRunCounts(), deletedLocal: 1 },
      skippedDetail: [{ rel: "big.bin", reason: "超过单文件上限 50MB" }],
    });
    await store.flush();

    const records = store.get("task");
    expect(records).toHaveLength(100);
    expect(records[0]?.id).toBe("live");
    expect(records[0]?.trigger).toBe("live");
    expect(records[0]?.counts.deletedLocal).toBe(1);
    expect(records[0]?.skippedDetail?.[0]?.rel).toBe("big.bin");
    expect(records[99]?.id).toBe("r6");

    const reloaded = new LanRunHistoryStore(adapter as unknown as DataAdapter, ".obsidian", "plugin");
    await reloaded.load();
    expect(reloaded.get("task")).toHaveLength(100);
    expect(reloaded.get("task")[0]?.id).toBe("live");
  });

  it("clears one task without touching another", async () => {
    const adapter = new MemoryAdapter();
    const store = new LanRunHistoryStore(adapter as unknown as DataAdapter, ".obsidian", "plugin");
    await store.load();
    store.append(record(1));
    store.append({ ...record(2), id: "other", taskId: "other" });
    store.clear("task");
    await store.flush();
    expect(store.get("task")).toEqual([]);
    expect(store.get("other")).toHaveLength(1);
  });
});