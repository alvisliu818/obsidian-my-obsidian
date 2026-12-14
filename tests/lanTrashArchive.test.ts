import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { App } from "obsidian";
import { archiveAbsPath, archiveVaultFile } from "../modules/lan-vault-sync/src/trash-archive";

/** 用真实临时目录做一个小 adapter，验证搬进 `_trash/lan-sync` 的行为。 */
function makeApp(base: string): App {
  const adapter = {
    getBasePath: () => base,
    exists: async (p: string) => fs.existsSync(path.join(base, p)),
    mkdir: async (p: string) => {
      fs.mkdirSync(path.join(base, p), { recursive: true });
    },
    rename: async (from: string, to: string) => {
      fs.renameSync(path.join(base, from), path.join(base, to));
    },
    read: async (p: string) => fs.readFileSync(path.join(base, p), "utf8"),
    write: async (p: string, data: string) => {
      fs.mkdirSync(path.dirname(path.join(base, p)), { recursive: true });
      fs.writeFileSync(path.join(base, p), data, "utf8");
    },
  };
  return { vault: { adapter } } as unknown as App;
}

function tempVault(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lan-trash-"));
}

function undoDirs(base: string): string[] {
  const root = path.join(base, "_trash", "lan-sync");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).map((name) => path.join(root, name));
}

describe("LAN sync delete → plugin trash", () => {
  it("moves a vault file and writes an undo manifest", async () => {
    const base = tempVault();
    const app = makeApp(base);
    fs.mkdirSync(path.join(base, "notes"), { recursive: true });
    fs.writeFileSync(path.join(base, "notes", "a.md"), "hello");

    const dir = await archiveVaultFile(app, { path: "notes/a.md" } as never, "局域网同步：对端删除");

    expect(fs.existsSync(path.join(base, "notes/a.md"))).toBe(false);
    const archived = path.join(base, dir, "files", "notes", "a.md");
    expect(fs.readFileSync(archived, "utf8")).toBe("hello");
    const manifest = JSON.parse(fs.readFileSync(path.join(base, dir, "undo.json"), "utf8"));
    expect(manifest.moves).toEqual([{ from: "notes/a.md", to: `${dir}/files/notes/a.md` }]);
    expect(manifest.note).toContain("局域网同步");
  });

  it("moves a file outside the vault by absolute path", async () => {
    const base = tempVault();
    const app = makeApp(base);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lan-outside-"));
    const source = path.join(outside, "b.txt");
    fs.writeFileSync(source, "outside");

    const dir = await archiveAbsPath(app, source, "局域网同步：对端删除");

    expect(fs.existsSync(source)).toBe(false);
    expect(fs.readFileSync(path.join(base, dir, "files", "b.txt"), "utf8")).toBe("outside");
    const manifest = JSON.parse(fs.readFileSync(path.join(base, dir, "undo.json"), "utf8"));
    expect(manifest.moves[0].from).toBe(source.replace(/\\/g, "/"));
    expect(undoDirs(base).length).toBe(1);
  });

  it("keeps repeated deletions of the same name in one entry without overwriting", async () => {
    const base = tempVault();
    const app = makeApp(base);
    fs.mkdirSync(path.join(base, "notes"), { recursive: true });
    fs.writeFileSync(path.join(base, "notes", "c.md"), "one");
    await archiveVaultFile(app, { path: "notes/c.md" } as never);
    fs.writeFileSync(path.join(base, "notes", "c.md"), "two");
    await archiveVaultFile(app, { path: "notes/c.md" } as never);

    const dirs = undoDirs(base);
    const names = dirs.flatMap((dir) =>
      fs.existsSync(path.join(dir, "files", "notes")) ? fs.readdirSync(path.join(dir, "files", "notes")) : [],
    );
    expect(names.sort()).toEqual(["c-2.md", "c.md"]);
    const moves = dirs.flatMap((dir) => {
      const manifestPath = path.join(dir, "undo.json");
      return fs.existsSync(manifestPath)
        ? (JSON.parse(fs.readFileSync(manifestPath, "utf8")).moves as unknown[])
        : [];
    });
    expect(moves.length).toBe(2);
  });
});