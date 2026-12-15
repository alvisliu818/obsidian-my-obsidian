import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { base64ToBytes, bytesToBase64 } from "../src/manual/bytes";
import { runLanThreeWaySync, type LanRemoteFs } from "../src/manual/engine";
import type { LanLocalFs } from "../src/manual/local-fs";
import { isAllowedByRules, conflictCopyPath, normalizeVaultRel } from "../src/manual/paths";
import { decryptLanJsonText, encryptLanJsonText } from "../src/manual/crypto";
import { LanSyncServer } from "../src/manual/server";
import {
  defaultLanSyncSettings,
  isLanTaskDue,
  parseLanSyncSettings,
  type LanBaselineEntry,
  type LanFileMeta,
  type LanTask,
} from "../src/manual/types";

function task(overrides: Partial<LanTask> = {}): LanTask {
  return {
    id: "task",
    name: "test",
    localRoot: "",
    remoteUrl: "http://127.0.0.1:1",
    remoteToken: "t",
    remoteRootId: "root",
    direction: "both",
    includeRules: "",
    excludeRules: "",
    ...overrides,
  };
}

class MemoryLocal implements LanLocalFs {
  files = new Map<string, { bytes: Uint8Array; mtimeMs: number }>();

  set(rel: string, text: string, mtimeMs = 1000): void {
    this.files.set(rel, { bytes: new TextEncoder().encode(text), mtimeMs });
  }

  async scan(_root: string, allow: (rel: string) => boolean): Promise<Record<string, LanFileMeta>> {
    const out: Record<string, LanFileMeta> = {};
    for (const [rel, value] of this.files) {
      if (allow(rel)) out[rel] = { size: value.bytes.length, mtimeMs: value.mtimeMs };
    }
    return out;
  }

  async read(_root: string, rel: string): Promise<{ dataBase64: string; size: number }> {
    const value = this.files.get(rel);
    if (!value) throw new Error("missing");
    return { dataBase64: bytesToBase64(value.bytes), size: value.bytes.length };
  }

  async write(_root: string, rel: string, dataBase64: string, mtimeMs: number): Promise<void> {
    const bytes = base64ToBytes(dataBase64);
    this.files.set(rel, { bytes, mtimeMs: mtimeMs || Date.now() });
  }

  async stat(_root: string, rel: string): Promise<LanFileMeta | null> {
    const value = this.files.get(rel);
    return value ? { size: value.bytes.length, mtimeMs: value.mtimeMs } : null;
  }

  async remove(_root: string, rel: string): Promise<void> {
    this.files.delete(rel);
  }

  async exists(_root: string, rel: string): Promise<boolean> {
    return this.files.has(rel);
  }
}

class MemoryRemote implements LanRemoteFs {
  files = new Map<string, { bytes: Uint8Array; mtimeMs: number }>();

  set(rel: string, text: string, mtimeMs = 1000): void {
    this.files.set(rel, { bytes: new TextEncoder().encode(text), mtimeMs });
  }

  text(rel: string): string | null {
    const value = this.files.get(rel);
    return value ? new TextDecoder().decode(value.bytes) : null;
  }

  async list(): Promise<Record<string, LanFileMeta>> {
    const out: Record<string, LanFileMeta> = {};
    for (const [rel, value] of this.files) {
      out[rel] = { size: value.bytes.length, mtimeMs: value.mtimeMs };
    }
    return out;
  }

  async read(rel: string): Promise<{ dataBase64: string; size: number; mtimeMs: number }> {
    const value = this.files.get(rel);
    if (!value) throw new Error("missing");
    return {
      dataBase64: bytesToBase64(value.bytes),
      size: value.bytes.length,
      mtimeMs: value.mtimeMs,
    };
  }

  async write(rel: string, dataBase64: string, mtimeMs: number): Promise<{ size: number; mtimeMs: number }> {
    const bytes = base64ToBytes(dataBase64);
    this.files.set(rel, { bytes, mtimeMs: mtimeMs || Date.now() });
    return { size: bytes.length, mtimeMs: mtimeMs || Date.now() };
  }

  async remove(rel: string): Promise<void> {
    this.files.delete(rel);
  }
}

function entry(size: number, localMtime: number, remoteSize: number, remoteMtime: number): LanBaselineEntry {
  return { size, localMtime, remoteSize, remoteMtime };
}

describe("encrypted LAN transport", () => {
  it("round-trips JSON with the token-derived key", async () => {
    const payload = JSON.stringify({ hello: "世界", files: ["a.md", "b.png"] });
    const envelope = await encryptLanJsonText(payload, "token-123");
    expect(envelope).not.toContain("hello");
    expect(await decryptLanJsonText(envelope, "token-123")).toBe(payload);
    await expect(decryptLanJsonText(envelope, "wrong-token")).rejects.toThrow();
  });
});

describe("LAN settings and paths", () => {
  it("parses malformed settings without throwing", () => {
    expect(parseLanSyncSettings(null)).toEqual(defaultLanSyncSettings());
    const parsed = parseLanSyncSettings({
      serverEnabled: true,
      serverPort: 99999,
      shares: [{ id: "s", root: "/Notes/" }],
      tasks: [{ id: "t", remoteUrl: "192.168.1.2:39277", remoteRootId: "r" }],
    });
    expect(parsed.serverPort).toBe(65535);
    expect(parsed.shares[0]?.root).toBe("Notes");
    expect(parsed.tasks[0]?.direction).toBe("both");
    expect(parsed.tasks[0]?.autoMinutes).toBe(0);
    expect(parsed.tasks[0]?.conflictPolicy).toBe("keepLocal");
  });

  it("clamps auto sync and rejects unknown conflict policies", () => {
    const parsed = parseLanSyncSettings({
      tasks: [
        { id: "a", name: "a", remoteUrl: "http://127.0.0.1:1", remoteRootId: "r", autoMinutes: 9999, conflictPolicy: "strange" },
        { id: "b", name: "b", remoteUrl: "http://127.0.0.1:1", remoteRootId: "r", autoMinutes: -3, conflictPolicy: "keepBoth" },
      ],
    });
    expect(parsed.tasks[0]?.autoMinutes).toBe(24 * 60);
    expect(parsed.tasks[0]?.conflictPolicy).toBe("keepLocal");
    expect(parsed.tasks[1]?.autoMinutes).toBe(0);
    expect(parsed.tasks[1]?.conflictPolicy).toBe("keepBoth");
  });

  it("only marks tasks due after their interval", () => {
    const now = Date.UTC(2026, 11, 15, 10, 0, 0);
    expect(isLanTaskDue(task({ autoMinutes: 0, lastSyncTs: 0 }), now)).toBe(false);
    expect(isLanTaskDue(task({ autoMinutes: 15, lastSyncTs: now - 14 * 60_000 }), now)).toBe(false);
    expect(isLanTaskDue(task({ autoMinutes: 15, lastSyncTs: now - 15 * 60_000 }), now)).toBe(true);
    expect(isLanTaskDue(task({ autoMinutes: 15, lastAutoSyncTs: now - 16 * 60_000 }), now)).toBe(true);
  });

  it("rejects path traversal and filters internal directories", () => {
    expect(() => normalizeVaultRel("../secret")).toThrow();
    expect(isAllowedByRules(".obsidian/plugins/x/data.json", "", "")).toBe(false);
    expect(isAllowedByRules("Notes/a.md", "", "")).toBe(true);
    expect(isAllowedByRules("Notes/a.md", "Notes/", "")).toBe(true);
    expect(isAllowedByRules("Notes/a.md", "", "a\\.md$")).toBe(false);
  });

  it("creates unique conflict copies", () => {
    const first = conflictCopyPath("Notes/a.md", Date.UTC(2026, 0, 2, 3, 4), () => false);
    const second = conflictCopyPath("Notes/a.md", Date.UTC(2026, 0, 2, 3, 4), (candidate) => candidate === first);
    expect(first).toContain("冲突副本");
    expect(second).not.toBe(first);
    expect(conflictCopyPath("Notes/a.md", Date.UTC(2026, 0, 2, 3, 4), () => false, "对端"))
      .toBe("Notes/a_对端.md");
  });
});

describe("runLanThreeWaySync", () => {
  it("pushes local-only files and pulls remote-only files", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "local");
    remote.set("b.md", "remote");
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
    });
    expect(result.report.pushed).toEqual(["a.md"]);
    expect(result.report.pulled).toEqual(["b.md"]);
    expect(remote.text("a.md")).toBe("local");
    expect(local.files.has("b.md")).toBe(true);
    expect(result.baseline["a.md"]).toBeTruthy();
    expect(result.baseline["b.md"]).toBeTruthy();
  });

  it("does not write anything during preview", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "local");
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
      preview: true,
    });
    expect(result.report.plan[0]?.kind).toBe("push");
    expect(remote.files.size).toBe(0);
  });

  it("creates a remote conflict copy and keeps the local original", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "local", 2000);
    remote.set("a.md", "remote", 3000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
    });
    expect(result.report.conflicts).toEqual(["a.md"]);
    expect(result.report.conflictCopies).toHaveLength(1);
    expect(remote.text("a.md")).toBe("local");
    const copy = Array.from(remote.files.keys()).find((key) => key.includes("冲突副本"));
    expect(copy).toBeTruthy();
    expect(remote.text(copy!)).toBe("remote");
  });

  it("keeps the remote version and preserves the local one when asked", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "local", 3000);
    remote.set("a.md", "remote", 2000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
      conflictPolicy: "keepRemote",
    });
    expect(result.report.conflicts).toEqual(["a.md"]);
    const localCopy = Array.from(local.files.keys()).find((key) => key.includes("_本机"));
    expect(localCopy).toBeTruthy();
    expect(new TextDecoder().decode(local.files.get(localCopy!)!.bytes)).toBe("local");
    expect(new TextDecoder().decode(local.files.get("a.md")!.bytes)).toBe("remote");
    expect(remote.text("a.md")).toBe("remote");
  });

  it("keeps both originals and writes a labelled copy on each side", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "local", 3000);
    remote.set("a.md", "remote", 2000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
      conflictPolicy: "keepBoth",
    });
    expect(result.report.conflicts).toEqual(["a.md"]);
    expect(new TextDecoder().decode(local.files.get("a.md")!.bytes)).toBe("local");
    expect(remote.text("a.md")).toBe("remote");
    expect(new TextDecoder().decode(local.files.get("a_对端.md")!.bytes)).toBe("remote");
    expect(remote.text("a_本机.md")).toBe("local");
  });

  it("writes nothing when conflicts are skipped", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "local", 3000);
    remote.set("a.md", "remote", 2000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
      conflictPolicy: "skip",
    });
    expect(result.report.conflicts).toEqual(["a.md"]);
    expect(result.report.conflictCopies).toEqual([]);
    expect(new TextDecoder().decode(local.files.get("a.md")!.bytes)).toBe("local");
    expect(remote.text("a.md")).toBe("remote");
    expect(local.files.size).toBe(1);
    expect(remote.files.size).toBe(1);
  });

  it("lets the newer side win without asking", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "older local", 1000);
    remote.set("a.md", "newer remote", 5000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
      conflictPolicy: "newer",
    });
    expect(result.report.conflicts).toEqual(["a.md"]);
    expect(new TextDecoder().decode(local.files.get("a.md")!.bytes)).toBe("newer remote");
    expect(remote.text("a.md")).toBe("newer remote");
  });

  it("lets the larger side win without asking", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "tiny", 5000);
    remote.set("a.md", "a much larger remote copy", 1000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
      conflictPolicy: "larger",
    });
    expect(result.report.conflicts).toEqual(["a.md"]);
    expect(new TextDecoder().decode(local.files.get("a.md")!.bytes)).toBe("a much larger remote copy");
    expect(remote.text("a.md")).toBe("a much larger remote copy");
  });

  it("skips a metadata policy when neither side wins", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "same size", 1000);
    remote.set("a.md", "other size", 1000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
      conflictPolicy: "newer",
    });
    expect(result.report.conflicts).toEqual(["a.md"]);
    expect(result.report.conflictCopies).toEqual([]);
    expect(new TextDecoder().decode(local.files.get("a.md")!.bytes)).toBe("same size");
    expect(remote.text("a.md")).toBe("other size");
  });

  it("can delete the local copy of a file deleted on the peer", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "remote", 1000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: { "a.md": entry(6, 1000, 6, 1000) },
      onlyPaths: new Set(["a.md"]),
      choices: { "a.md": "deleteLocal" },
    });
    expect(result.report.remoteDeleted).toEqual(["a.md"]);
    expect(result.report.deletedLocal).toEqual(["a.md"]);
    expect(local.files.has("a.md")).toBe(false);
  });

  it("propagates a local delete only when the remote is unchanged", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    remote.set("a.md", "remote", 1000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: { "a.md": entry(6, 1000, 6, 1000) },
    });
    expect(result.report.deletedRemote).toEqual(["a.md"]);
    expect(remote.files.has("a.md")).toBe(false);
  });

  it("keeps the remote file when local was deleted but remote changed", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    remote.set("a.md", "remote changed", 5000);
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: { "a.md": entry(6, 1000, 6, 1000) },
    });
    expect(result.report.conflicts).toEqual(["a.md"]);
    expect(result.report.deletedRemote).toEqual([]);
    expect(remote.text("a.md")).toBe("remote changed");
  });

  it("only processes selected paths when onlyPaths is provided", async () => {
    const local = new MemoryLocal();
    const remote = new MemoryRemote();
    local.set("a.md", "a");
    local.set("b.md", "b");
    const result = await runLanThreeWaySync({
      task: task(),
      localRoot: "",
      localFs: local,
      remote,
      baseline: {},
      onlyPaths: new Set(["a.md"]),
    });
    expect(result.report.pushed).toEqual(["a.md"]);
    expect(remote.files.has("b.md")).toBe(false);
  });

  it("respects push-only and pull-only directions", async () => {
    const pushLocal = new MemoryLocal();
    const pushRemote = new MemoryRemote();
    pushLocal.set("local.md", "local");
    pushRemote.set("remote.md", "remote");
    const pushed = await runLanThreeWaySync({
      task: task({ direction: "push" }),
      localRoot: "",
      localFs: pushLocal,
      remote: pushRemote,
      baseline: {},
    });
    expect(pushed.report.pushed).toEqual(["local.md"]);
    expect(pushed.report.pulled).toEqual([]);
    expect(pushLocal.files.has("remote.md")).toBe(false);

    const pullLocal = new MemoryLocal();
    const pullRemote = new MemoryRemote();
    pullLocal.set("local.md", "local");
    pullRemote.set("remote.md", "remote");
    const pulled = await runLanThreeWaySync({
      task: task({ direction: "pull" }),
      localRoot: "",
      localFs: pullLocal,
      remote: pullRemote,
      baseline: {},
    });
    expect(pulled.report.pushed).toEqual([]);
    expect(pulled.report.pulled).toEqual(["remote.md"]);
    expect(pullRemote.files.has("local.md")).toBe(false);
  });
});

describe("LanSyncServer", () => {
  const dirs: string[] = [];
  const servers: LanSyncServer[] = [];

  afterEach(() => {
    for (const server of servers.splice(0)) server.stop();
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("serves ping/list/read/write and rejects traversal", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "easy-sync-lan-"));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, ".obsidian"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".obsidian", "secret.md"), "secret");
    fs.writeFileSync(path.join(dir, "note.md"), "hello");
    const server = new LanSyncServer({
      port: 0,
      token: "token",
      getShares: () => [{ id: "root", name: "Vault", absPath: dir }],
    });
    servers.push(server);
    await server.start();
    const base = `http://127.0.0.1:${server.getPort()}`;
    const headers = { "x-lansync-token": "token" };

    const ping = await fetch(`${base}/api/lan-sync/ping`, { headers });
    expect(ping.status).toBe(200);
    expect((await ping.json() as { roots: unknown[] }).roots).toHaveLength(1);

    const unauthorized = await fetch(`${base}/api/lan-sync/ping`);
    expect(unauthorized.status).toBe(401);

    const encryptedPing = await fetch(`${base}/api/lan-sync/ping`, {
      headers: { ...headers, "x-lansync-enc": "1" },
    });
    expect(encryptedPing.status).toBe(200);
    const encryptedText = await encryptedPing.text();
    expect(encryptedText).not.toContain("roots");
    const decrypted = JSON.parse(await decryptLanJsonText(encryptedText, "token")) as { roots: unknown[] };
    expect(decrypted.roots).toHaveLength(1);

    const revision1 = await fetch(`${base}/api/lan-sync/revision?rootId=root`, { headers });
    const firstRevision = await revision1.json() as { revision: string; files: number };
    expect(firstRevision.files).toBe(1);

    const list = await fetch(`${base}/api/lan-sync/list?rootId=root`, { headers });
    const listed = await list.json() as { files: Record<string, unknown> };
    expect(Object.keys(listed.files)).toEqual(["note.md"]);

    const read = await fetch(`${base}/api/lan-sync/read?rootId=root&path=note.md`, { headers });
    expect(Buffer.from((await read.json() as { data: string }).data, "base64").toString()).toBe("hello");

    const traversal = await fetch(`${base}/api/lan-sync/read?rootId=root&path=../secret`, { headers });
    expect(traversal.status).toBe(400);

    const total = Buffer.byteLength("chunked hello");
    const first = Buffer.from("chunked ").toString("base64");
    const second = Buffer.from("hello").toString("base64");
    const firstWrite = await fetch(`${base}/api/lan-sync/write`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ rootId: "root", path: "chunk.md", data: first, mtimeMs: 1000, offset: 0, total }),
    });
    expect((await firstWrite.json() as { done: boolean }).done).toBe(false);
    const secondWrite = await fetch(`${base}/api/lan-sync/write`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ rootId: "root", path: "chunk.md", data: second, mtimeMs: 1000, offset: 8, total }),
    });
    expect((await secondWrite.json() as { done: boolean }).done).toBe(true);
    expect(fs.readFileSync(path.join(dir, "chunk.md"), "utf8")).toBe("chunked hello");

    const revision2 = await fetch(`${base}/api/lan-sync/revision?rootId=root`, { headers });
    const secondRevision = await revision2.json() as { revision: string; files: number };
    expect(secondRevision.files).toBe(2);
    expect(secondRevision.revision).not.toBe(firstRevision.revision);
  });
});


