/**
 * 本地 IO 路由：同步路径 → 库内 adapter 或库外 Node fs。
 *
 * Easy Sync 的所有同步路径都是「库相对路径」；库外根通过 `_external/...`
 * 虚拟前缀映射到磁盘绝对路径。路由层只负责分流，不决定范围、不缓存、
 * 不做删除策略。
 */

import type { DataAdapter, Vault } from "obsidian";
import {
  resolveExternalSyncPath,
  type ExternalSyncRoot,
  type ResolvedExternalPath,
} from "./external-roots";

/** 归一化后的本地 stat 结果（库内 adapter 与 Node fs 的统一形状）。 */
export interface LocalStat {
  type: "file" | "folder";
  size: number;
  mtime: number;
  /** 仅 lstat 会填写；普通 stat 跟随符号链接，不填。 */
  isSymbolicLink?: boolean;
}

/** 一个目录项；库内 adapter 无法区分符号链接，恒为 false。 */
export interface LocalDirEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
}

/** Node fs.promises 的结构化最小面（避免依赖 Node 类型，便于测试注入）。 */
export interface NodeFsPromisesLike {
  stat(path: string): Promise<{
    isDirectory(): boolean;
    isFile(): boolean;
    size: number;
    mtimeMs: number;
  }>;
  lstat(path: string): Promise<{
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
    size: number;
    mtimeMs: number;
  }>;
  readFile(path: string): Promise<Uint8Array>;
  readFileText(path: string): Promise<string>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  readdir(
    path: string,
    options: { withFileTypes: true },
  ): Promise<Array<{
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }>>;
  access(path: string): Promise<void>;
}

type Requirer = (id: string) => unknown;

function nodeRequire(id: string): unknown {
  const requireFn = (globalThis as { require?: Requirer }).require;
  if (typeof requireFn === "function") return requireFn(id);
  // esbuild 打包后 `require` 仍是外部调用入口（与 virtual-tree 的 extFs 同款）。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return eval("require")(id);
}

/** 允许单测注入 fake fs；生产环境懒加载 fs.promises（移动端不会走到这里）。 */
export function createNodeFsPromises(): NodeFsPromisesLike {
  const fs = nodeRequire("fs") as {
    promises: {
      stat(path: string): Promise<{
        isDirectory(): boolean;
        isFile(): boolean;
        size: number;
        mtimeMs: number;
      }>;
      lstat(path: string): Promise<{
        isDirectory(): boolean;
        isFile(): boolean;
        isSymbolicLink(): boolean;
        size: number;
        mtimeMs: number;
      }>;
      readFile(path: string): Promise<Uint8Array>;
      readFile(path: string, encoding: "utf8"): Promise<string>;
      writeFile(path: string, data: Uint8Array): Promise<void>;
      mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
      rename(from: string, to: string): Promise<void>;
      unlink(path: string): Promise<void>;
      rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
      readdir(
        path: string,
        options: { withFileTypes: true },
      ): Promise<Array<{
        name: string;
        isDirectory(): boolean;
        isFile(): boolean;
        isSymbolicLink(): boolean;
      }>>;
      access(path: string): Promise<void>;
    };
  };
  return {
    stat: (path) => fs.promises.stat(path),
    lstat: (path) => fs.promises.lstat(path),
    readFile: (path) => fs.promises.readFile(path),
    readFileText: (path) => fs.promises.readFile(path, "utf8"),
    writeFile: (path, data) => fs.promises.writeFile(path, data),
    mkdir: (path, options) => fs.promises.mkdir(path, options),
    rename: (from, to) => fs.promises.rename(from, to),
    unlink: (path) => fs.promises.unlink(path),
    rm: (path, options) => fs.promises.rm(path, options),
    readdir: (path, options) => fs.promises.readdir(path, options),
    access: (path) => fs.promises.access(path),
  };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** 直接检查一个未注册的绝对路径（添加库外根前的存在性/类型校验）。 */
export async function inspectAbsoluteLocalPath(
  absPath: string,
): Promise<LocalStat | null> {
  try {
    const stat = await createNodeFsPromises().stat(absPath);
    return {
      type: stat.isDirectory() ? "folder" : "file",
      size: stat.size,
      mtime: stat.mtimeMs,
    };
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

function isNotFoundError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Electron 系统回收站接口；只有在桌面宿主里才存在。 */
function electronShell(): { trashItem?: (path: string) => Promise<void> } | null {
  try {
    const electron = nodeRequire("electron") as {
      shell?: { trashItem?: (path: string) => Promise<void> };
    };
    return electron.shell ?? null;
  } catch {
    return null;
  }
}

export class LocalIoRouter {
  private fsPromises: NodeFsPromisesLike | null;

  constructor(
    private readonly vault: Vault,
    private readonly getExternalRoots: () => readonly ExternalSyncRoot[],
    fsPromises?: NodeFsPromisesLike | null,
  ) {
    this.fsPromises = fsPromises ?? null;
  }

  /** 同步路径是否属于当前任一个库外根（含停用根，只要配置还在）。 */
  isExternalPath(path: string): boolean {
    return this.resolveExternal(path) !== null;
  }

  /** 是否存在磁盘侧的库外根（用于移动端/无 Node 环境快速判断）。 */
  hasExternalRoots(): boolean {
    return this.getExternalRoots().length > 0;
  }

  resolveExternal(path: string): ResolvedExternalPath | null {
    return resolveExternalSyncPath(path, this.getExternalRoots());
  }

  private isVaultStorage(external: ResolvedExternalPath): boolean {
    return external.root.storage === "vault";
  }

  private fs(): NodeFsPromisesLike {
    if (!this.fsPromises) this.fsPromises = createNodeFsPromises();
    return this.fsPromises;
  }

  private adapter(): DataAdapter {
    return this.vault.adapter;
  }

  async stat(path: string): Promise<LocalStat | null> {
    const external = this.resolveExternal(path);
    if (!external) {
      const stat = await this.adapter().stat(path);
      if (!stat) return null;
      const type = (stat as { type?: unknown }).type;
      return {
        type: type === "folder" ? "folder" : "file",
        size: stat.size,
        mtime: stat.mtime,
      };
    }
    if (this.isVaultStorage(external)) {
      const stat = await this.adapter().stat(external.absPath);
      if (!stat) return null;
      const type = (stat as { type?: unknown }).type;
      return {
        type: type === "folder" ? "folder" : "file",
        size: stat.size,
        mtime: stat.mtime,
      };
    }
    try {
      const stat = await this.fs().stat(external.absPath);
      return {
        type: stat.isDirectory() ? "folder" : "file",
        size: stat.size,
        mtime: stat.mtimeMs,
      };
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  async exists(path: string): Promise<boolean> {
    const external = this.resolveExternal(path);
    if (!external) return this.adapter().exists(path);
    if (this.isVaultStorage(external)) {
      return this.adapter().exists(external.absPath);
    }
    try {
      await this.fs().access(external.absPath);
      return true;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      throw error;
    }
  }

  /** 不跟随符号链接的 stat；仅库外路径使用。 */
  async lstat(path: string): Promise<LocalStat | null> {
    const external = this.resolveExternal(path);
    if (!external) return null;
    if (this.isVaultStorage(external)) {
      const stat = await this.adapter().stat(external.absPath);
      if (!stat) return null;
      const type = (stat as { type?: unknown }).type;
      return {
        type: type === "folder" ? "folder" : "file",
        size: stat.size,
        mtime: stat.mtime,
        isSymbolicLink: false,
      };
    }
    try {
      const stat = await this.fs().lstat(external.absPath);
      return {
        type: stat.isDirectory() ? "folder" : "file",
        size: stat.size,
        mtime: stat.mtimeMs,
        isSymbolicLink: stat.isSymbolicLink(),
      };
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    const external = this.resolveExternal(path);
    if (!external) return this.adapter().readBinary(path);
    if (this.isVaultStorage(external)) {
      return this.adapter().readBinary(external.absPath);
    }
    return toArrayBuffer(await this.fs().readFile(external.absPath));
  }

  async readText(path: string): Promise<string> {
    const external = this.resolveExternal(path);
    if (!external) return this.adapter().read(path);
    if (this.isVaultStorage(external)) {
      return this.adapter().read(external.absPath);
    }
    return this.fs().readFileText(external.absPath);
  }

  async writeBinary(path: string, content: ArrayBuffer): Promise<void> {
    const external = this.resolveExternal(path);
    if (!external) {
      await this.adapter().writeBinary(path, content);
      return;
    }
    if (this.isVaultStorage(external)) {
      await this.adapter().writeBinary(external.absPath, content);
      return;
    }
    await this.fs().writeFile(external.absPath, new Uint8Array(content));
  }

  async mkdir(path: string): Promise<void> {
    const external = this.resolveExternal(path);
    if (!external) {
      await this.adapter().mkdir(path);
      return;
    }
    if (this.isVaultStorage(external)) {
      await this.adapter().mkdir(external.absPath);
      return;
    }
    await this.fs().mkdir(external.absPath, { recursive: true });
  }

  async rename(from: string, to: string): Promise<void> {
    const source = this.resolveExternal(from);
    const target = this.resolveExternal(to);
    if (!source && !target) {
      await this.adapter().rename(from, to);
      return;
    }
    if (!source || !target) {
      throw new Error(`跨库外根的移动不受支持: ${from} -> ${to}`);
    }
    if (this.isVaultStorage(source) || this.isVaultStorage(target)) {
      if (!this.isVaultStorage(source) || !this.isVaultStorage(target)) {
        throw new Error(`跨库外根的移动不受支持: ${from} -> ${to}`);
      }
      await this.adapter().rename(source.absPath, target.absPath);
      return;
    }
    if (source.root.id !== target.root.id) {
      throw new Error(`跨库外根的移动不受支持: ${from} -> ${to}`);
    }
    await this.fs().rename(source.absPath, target.absPath);
  }

  /** 删除文件（或空目录）。 */
  async remove(path: string): Promise<void> {
    const external = this.resolveExternal(path);
    if (!external) {
      await this.adapter().remove(path);
      return;
    }
    if (this.isVaultStorage(external)) {
      await this.adapter().remove(external.absPath);
      return;
    }
    await this.fs().unlink(external.absPath);
  }

  /**
   * 把库外文件/目录移入系统回收站。返回 false 表示宿主没有提供回收站
   * 能力（由调用方决定回退策略）；库内路径恒为 false。
   */
  async trash(path: string): Promise<boolean> {
    const external = this.resolveExternal(path);
    if (!external) return false;
    if (this.isVaultStorage(external)) {
      const adapter = this.adapter() as DataAdapter & {
        trashLocal?: (target: string) => Promise<void>;
        trashSystem?: (target: string) => Promise<void>;
      };
      if (typeof adapter.trashLocal === "function") {
        try {
          await adapter.trashLocal(external.absPath);
          return true;
        } catch {
          // Fall through to the system trash when the vault-local trash
          // implementation is unavailable on this mobile host.
        }
      }
      if (typeof adapter.trashSystem === "function") {
        try {
          await adapter.trashSystem(external.absPath);
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
    const shell = electronShell();
    if (typeof shell?.trashItem !== "function") return false;
    await shell.trashItem(external.absPath);
    return true;
  }

  /** 递归删除目录。 */
  async removeDir(path: string): Promise<void> {
    const external = this.resolveExternal(path);
    if (!external) {
      await this.removeAdapterDirectory(path);
      return;
    }
    if (this.isVaultStorage(external)) {
      await this.removeAdapterDirectory(external.absPath);
      return;
    }
    await this.fs().rm(external.absPath, { recursive: true, force: true });
  }

  private async removeAdapterDirectory(path: string): Promise<void> {
    const adapter = this.adapter() as DataAdapter & {
      rmdir?: (target: string, recursive: boolean) => Promise<void>;
    };
    if (typeof adapter.rmdir === "function") {
      await adapter.rmdir(path, true);
      return;
    }
    const listed = await this.adapter().list(path);
    for (const file of listed.files) await this.adapter().remove(file);
    for (const folder of listed.folders) await this.removeAdapterDirectory(folder);
    await this.adapter().rmdir?.(path, false).catch(() => undefined);
  }

  /** 列出一个目录；返回值是完整同步路径（与 adapter.list 语义一致）。 */
  async list(path: string): Promise<{ files: string[]; folders: string[] }> {
    const external = this.resolveExternal(path);
    if (!external) {
      const listed = await this.adapter().list(path);
      return { files: listed.files, folders: listed.folders };
    }
    const entries = await this.readDir(path);
    const files: string[] = [];
    const folders: string[] = [];
    const base = path.replace(/\/+$/, "");
    for (const entry of entries) {
      const child = `${base}/${entry.name}`;
      if (entry.isDirectory) folders.push(child);
      else if (entry.isFile) files.push(child);
    }
    return { files, folders };
  }

  /**
   * 原始目录项枚举。扫描器用它拿到符号链接事实；库内 adapter 只有
   * 文件/文件夹两类，符号链接信息恒为 false。
   */
  async readDir(path: string): Promise<LocalDirEntry[]> {
    const external = this.resolveExternal(path);
    if (!external) {
      const listed = await this.adapter().list(path);
      return [
        ...listed.files.map((file) => ({
          name: file.split("/").pop() ?? file,
          isFile: true,
          isDirectory: false,
          isSymbolicLink: false,
        })),
        ...listed.folders.map((folder) => ({
          name: folder.split("/").pop() ?? folder,
          isFile: false,
          isDirectory: true,
          isSymbolicLink: false,
        })),
      ];
    }
    if (this.isVaultStorage(external)) {
      const listed = await this.adapter().list(external.absPath);
      return [
        ...listed.files.map((file) => ({
          name: file.split("/").pop() ?? file,
          isFile: true,
          isDirectory: false,
          isSymbolicLink: false,
        })),
        ...listed.folders.map((folder) => ({
          name: folder.split("/").pop() ?? folder,
          isFile: false,
          isDirectory: true,
          isSymbolicLink: false,
        })),
      ];
    }
    const entries = await this.fs().readdir(external.absPath, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory(),
      isSymbolicLink: entry.isSymbolicLink(),
    }));
  }
}
