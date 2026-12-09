import type { NodeFsPromisesLike } from "../src/sync/local-io-router";

interface FakeEntry {
  dir: boolean;
  bytes: Uint8Array;
  mtimeMs: number;
  link: boolean;
}

function normalizePath(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/+$/, "");
  return normalized || "/";
}

function notFound(): never {
  throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
}

/** 内存盘：只实现库外同步实际用到的方法。 */
export class FakeExternalFs implements NodeFsPromisesLike {
  private readonly entries = new Map<string, FakeEntry>();

  constructor() {
    this.entries.set("/", { dir: true, bytes: new Uint8Array(), mtimeMs: 1, link: false });
  }

  private parentOf(path: string): string {
    const index = path.lastIndexOf("/");
    return index <= 0 ? "/" : path.slice(0, index);
  }

  addDir(path: string): void {
    let current = "";
    for (const segment of normalizePath(path).split("/").filter(Boolean)) {
      current = `${current}/${segment}`;
      if (!this.entries.has(current)) {
        this.entries.set(current, {
          dir: true,
          bytes: new Uint8Array(),
          mtimeMs: 1,
          link: false,
        });
      }
    }
  }

  addFile(path: string, content: string, mtimeMs = 10): void {
    const normalized = normalizePath(path);
    this.addDir(this.parentOf(normalized));
    this.entries.set(normalized, {
      dir: false,
      bytes: new TextEncoder().encode(content),
      mtimeMs,
      link: false,
    });
  }

  addSymlink(path: string): void {
    const normalized = normalizePath(path);
    this.addDir(this.parentOf(normalized));
    this.entries.set(normalized, {
      dir: false,
      bytes: new Uint8Array(),
      mtimeMs: 1,
      link: true,
    });
  }

  async stat(path: string) {
    const entry = this.entries.get(normalizePath(path));
    if (!entry) return notFound();
    return {
      isDirectory: () => entry.dir,
      isFile: () => !entry.dir,
      size: entry.bytes.byteLength,
      mtimeMs: entry.mtimeMs,
    };
  }

  async lstat(path: string) {
    const entry = this.entries.get(normalizePath(path));
    if (!entry) return notFound();
    return {
      isDirectory: () => entry.dir,
      isFile: () => !entry.dir,
      isSymbolicLink: () => entry.link,
      size: entry.bytes.byteLength,
      mtimeMs: entry.mtimeMs,
    };
  }

  async readFile(path: string): Promise<Uint8Array> {
    const entry = this.entries.get(normalizePath(path));
    if (!entry || entry.dir) return notFound();
    return new Uint8Array(entry.bytes);
  }

  async readFileText(path: string): Promise<string> {
    return new TextDecoder().decode(await this.readFile(path));
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    const normalized = normalizePath(path);
    this.addDir(this.parentOf(normalized));
    this.entries.set(normalized, {
      dir: false,
      bytes: new Uint8Array(data),
      mtimeMs: Date.now(),
      link: false,
    });
  }

  async mkdir(path: string, _options?: { recursive?: boolean }): Promise<void> {
    this.addDir(path);
  }

  async rename(from: string, to: string): Promise<void> {
    const source = normalizePath(from);
    const target = normalizePath(to);
    const entry = this.entries.get(source);
    if (!entry) return notFound();
    this.addDir(this.parentOf(target));
    const moved: Array<[string, FakeEntry]> = [];
    for (const [path, value] of this.entries) {
      if (path === source || path.startsWith(`${source}/`)) {
        moved.push([path, value]);
      }
    }
    for (const [path] of moved) this.entries.delete(path);
    for (const [path, value] of moved) {
      this.entries.set(target + path.slice(source.length), value);
    }
  }

  async unlink(path: string): Promise<void> {
    const normalized = normalizePath(path);
    const entry = this.entries.get(normalized);
    if (!entry || entry.dir) return notFound();
    this.entries.delete(normalized);
  }

  async rm(path: string, _options?: { recursive?: boolean; force?: boolean }): Promise<void> {
    const normalized = normalizePath(path);
    for (const key of [...this.entries.keys()]) {
      if (key === normalized || key.startsWith(`${normalized}/`)) {
        this.entries.delete(key);
      }
    }
  }

  async readdir(
    path: string,
    _options: { withFileTypes: true },
  ): Promise<Array<{
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }>> {
    const base = normalizePath(path);
    const entry = this.entries.get(base);
    if (!entry || !entry.dir) return notFound();
    const prefix = base === "/" ? "/" : `${base}/`;
    const children = new Map<string, FakeEntry>();
    for (const [key, value] of this.entries) {
      if (key === base || !key.startsWith(prefix)) continue;
      const name = key.slice(prefix.length).split("/")[0];
      if (!name) continue;
      const childPath = `${prefix}${name}`;
      children.set(name, this.entries.get(childPath) ?? value);
    }
    return [...children.entries()].map(([name, child]) => ({
      name,
      isDirectory: () => child.dir,
      isFile: () => !child.dir && !child.link,
      isSymbolicLink: () => child.link,
    }));
  }

  async access(path: string): Promise<void> {
    if (!this.entries.has(normalizePath(path))) notFound();
  }

  // NodeFsPromisesLike also exposes lstat; kept above next to stat.
}

/** 最小 Vault 桩：库内扫描为空，适配器读写走内存。 */
export function makeFakeVault(): Record<string, unknown> {
  const files = new Map<string, Uint8Array>();
  const folders = new Set<string>();
  const adapter = {
    stat: async (path: string) => {
      if (files.has(path)) {
        const bytes = files.get(path)!;
        return { type: "file", size: bytes.byteLength, mtime: 10 };
      }
      if (folders.has(path)) return { type: "folder", size: 0, mtime: 10 };
      return null;
    },
    exists: async (path: string) => files.has(path) || folders.has(path),
    read: async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) throw new Error("ENOENT");
      return new TextDecoder().decode(bytes);
    },
    readBinary: async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) throw new Error("ENOENT");
      return bytes.buffer.slice(0);
    },
    write: async () => undefined,
    writeBinary: async (path: string, content: ArrayBuffer) => {
      files.set(path, new Uint8Array(content));
    },
    mkdir: async (path: string) => {
      folders.add(path);
    },
    remove: async (path: string) => {
      files.delete(path);
    },
    rename: async (from: string, to: string) => {
      const bytes = files.get(from);
      if (bytes) {
        files.delete(from);
        files.set(to, bytes);
      }
    },
    list: async (path: string) => ({
      files: [...files.keys()].filter((file) =>
        file.startsWith(`${path}/`) && !file.slice(path.length + 1).includes("/")),
      folders: [...folders].filter((folder) =>
        folder.startsWith(`${path}/`) && !folder.slice(path.length + 1).includes("/")),
    }),
    rmdir: async () => undefined,
  };
  return {
    configDir: ".obsidian",
    adapter,
    getFiles: () => [],
    getAllLoadedFiles: () => [],
    getAbstractFileByPath: () => null,
  };
}
