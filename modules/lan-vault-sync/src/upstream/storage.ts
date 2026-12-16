/**
 * Per-vault storage for LAN sync state and configuration files.
 *
 * Vault files that belong to LAN sync itself — `.lan-vault-sync/`, the sync
 * plugin-state folder (`<config>/plugins/lan-vault-sync/`) and the manual
 * sync sidecars (`lan-sync-settings.json`, `lan-sync-baseline.json`,
 * `lan-sync-runs.json`) — are mirrored under a storage root instead of
 * living inside the vault.
 *
 * Desktop default: E:/HOME/Runtime/<vault name>/ keeping the original vault
 * relative path, so `<vault>/.lan-vault-sync` becomes
 * E:/HOME/Runtime/<vault name>/.lan-vault-sync.
 *
 * The setting accepts:
 *   - empty: default above on desktop; vault-relative `.lan-vault-sync` on mobile;
 *   - an absolute path outside the vault: custom external storage root;
 *   - a vault-relative path (for example `.` or `.lan-sync-data`): keep the
 *     mirrored files inside the vault under that folder.
 */

import { Platform, type App, type DataAdapter, type DataWriteOptions, type Stat, type Vault } from "obsidian";
import {
	HOME_RUNTIME_ROOT,
	normalizeRuntimePath,
	vaultRuntimeName,
	vaultRuntimeRoot,
} from "../../../shared/vaultRuntime";

export const LAN_DATA_DIR = ".lan-vault-sync";
const LAN_PLUGIN_ID = "lan-vault-sync";
const DEFAULT_HOST_PLUGIN_ID = "obsidian-my-obsidian";
const SIDECAR_NAMES = [
  "lan-sync-settings.json",
  "lan-sync-baseline.json",
  "lan-sync-runs.json",
] as const;
const SIDECAR_RE = /^lan-sync-(settings|baseline|runs)\.json(?:\.(?:tmp|bak))?$/;

export interface LanStorageTarget {
  mode: "external" | "vault";
  /** Absolute OS directory for external mode; vault-relative prefix for vault mode. */
  root: string;
  /** Raw configured value (trimmed). */
  configured: string;
}

export type LanStorageRootCheck =
  | { ok: true; value: string }
  | { ok: false; error: string };

function isDesktopRuntime(): boolean {
  try {
    return Platform.isDesktopApp === true;
  } catch {
    return typeof window !== "undefined" && typeof (window as { require?: unknown }).require === "function";
  }
}

let cachedNodeFs: { promises?: Record<string, (...args: unknown[]) => Promise<unknown>> } | null | undefined;

function loadNodeFs(): { promises?: Record<string, (...args: unknown[]) => Promise<unknown>> } | null {
  if (cachedNodeFs !== undefined) return cachedNodeFs;
  if (!isDesktopRuntime()) {
    cachedNodeFs = null;
    return null;
  }
  try {
    const win = (typeof window !== "undefined" ? window : undefined) as
      | { require?: (name: string) => unknown }
      | undefined;
    const req = win?.require
      ? win.require.bind(win)
      : (eval("require") as (name: string) => unknown);
    cachedNodeFs = req("fs") as { promises?: Record<string, (...args: unknown[]) => Promise<unknown>> };
  } catch {
    cachedNodeFs = null;
  }
  return cachedNodeFs;
}

function fsPromises(): Record<string, (...args: unknown[]) => Promise<unknown>> | null {
  return loadNodeFs()?.promises ?? null;
}

function slash(p: string): string {
  return String(p ?? "").replace(/\\/g, "/");
}

function trimAbs(p: string): string {
  const s = slash(p).trim();
  if (s === "/") return "/";
  return s.replace(/\/+$/, "");
}

function normVaultPath(p: string): string {
  return slash(p)
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/+$/, "");
}

function joinAbs(root: string, rel: string): string {
  const left = trimAbs(root);
  const right = normVaultPath(rel);
  if (left === "/") return right ? `/${right}` : "/";
  return right ? `${left}/${right}` : left;
}

function isAbsPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/");
}

function normalizeRelRoot(raw: string): string {
  const parts = slash(raw).split("/").filter((seg) => seg && seg !== ".");
  if (parts.some((seg) => seg === "..")) return "";
  return parts.join("/");
}

function samePath(a: string, b: string): boolean {
  return trimAbs(a).toLowerCase() === trimAbs(b).toLowerCase();
}

function adapterBasePath(adapter: DataAdapter): string {
  const a = adapter as unknown as { getBasePath?: () => string; basePath?: string };
  try {
    const value = typeof a.getBasePath === "function" ? a.getBasePath() : a.basePath;
    return typeof value === "string" ? trimAbs(value) : "";
  } catch {
    return "";
  }
}

function vaultBasePath(vault: Vault): string {
  return adapterBasePath(vault.adapter);
}

function configDirOf(vault: Vault): string {
  return normVaultPath((vault as unknown as { configDir?: string }).configDir || ".obsidian");
}

function vaultNameOf(vault: Vault): string {
  try {
    const name = vault.getName?.();
    if (name) return name;
  } catch {
    /* fall back to path basename helper */
  }
  return "";
}

export function isLanStatePath(
  path: string,
  configDir = ".obsidian",
  hostPluginId = DEFAULT_HOST_PLUGIN_ID,
): boolean {
  const norm = normVaultPath(path);
  if (norm === LAN_DATA_DIR || norm.startsWith(`${LAN_DATA_DIR}/`)) return true;
  const cd = normVaultPath(configDir);
  const pluginDir = `${cd}/plugins/${LAN_PLUGIN_ID}`;
  if (norm === pluginDir || norm.startsWith(`${pluginDir}/`)) return true;
  const hostDir = `${cd}/plugins/${hostPluginId || DEFAULT_HOST_PLUGIN_ID}`;
  if (norm.startsWith(`${hostDir}/`)) {
    const name = norm.slice(hostDir.length + 1);
    if (!name.includes("/") && SIDECAR_RE.test(name)) return true;
  }
  return false;
}

export function lanStateVaultPaths(
  configDir = ".obsidian",
  hostPluginId = DEFAULT_HOST_PLUGIN_ID,
): string[] {
  const cd = normVaultPath(configDir);
  const hostDir = `${cd}/plugins/${hostPluginId || DEFAULT_HOST_PLUGIN_ID}`;
  const paths: string[] = [LAN_DATA_DIR, `${cd}/plugins/${LAN_PLUGIN_ID}`];
  for (const name of SIDECAR_NAMES) {
    paths.push(`${hostDir}/${name}`);
    paths.push(`${hostDir}/${name}.tmp`);
    paths.push(`${hostDir}/${name}.bak`);
  }
  return paths;
}

export function validateLanStorageRoot(appOrVault: App | Vault, raw: string): LanStorageRootCheck {
  const vault = "vault" in appOrVault ? appOrVault.vault : appOrVault;
  const value = String(raw ?? "").trim();
  if (!value) return { ok: true, value: "" };

  const base = vaultBasePath(vault);
  const desktopFs = isDesktopRuntime() && !!loadNodeFs() && !!base;
  if (isAbsPath(value)) {
    if (!desktopFs) {
      return { ok: false, error: "移动端只支持库内相对路径，请留空或填写相对目录。" };
    }
    const norm = trimAbs(value);
    const name = vaultRuntimeName(base, vaultNameOf(vault));
    const targetLower = normalizeRuntimePath(`${norm}/${name}`);
    const baseLower = normalizeRuntimePath(base);
    if (baseLower && (targetLower === baseLower || targetLower.startsWith(`${baseLower}/`))) {
      return { ok: false, error: "实际库外目录不能位于库内；请填库外根路径，或改填库内相对目录（如 .）。" };
    }
    return { ok: true, value: norm };
  }

  const segments = slash(value).split("/");
  if (segments.some((seg) => seg === "..")) {
    return { ok: false, error: "相对路径不能包含 ..。" };
  }
  const rel = normalizeRelRoot(value);
  return { ok: true, value: rel === "" ? "." : rel };
}

export function resolveLanStorageTarget(vault: Vault, configuredRaw?: string): LanStorageTarget {
  const configured = String(configuredRaw ?? "").trim();
  const base = vaultBasePath(vault);
  const desktopFs = isDesktopRuntime() && !!loadNodeFs() && !!base;
  const vaultName = vaultNameOf(vault);
  const vaultFolder = vaultRuntimeName(base, vaultName);

  if (!configured && desktopFs) {
    return {
      mode: "external",
      root: vaultRuntimeRoot(base, vaultName),
      configured,
    };
  }
  if (configured && isAbsPath(configured) && desktopFs) {
    const rawRoot = trimAbs(configured);
    // 已带库名（旧版自动生成的默认路径）时统一跟随总设置库外根，避免重复套一层库名。
    const lower = normalizeRuntimePath(rawRoot);
    const legacyPerVault = normalizeRuntimePath(`${HOME_RUNTIME_ROOT}/${vaultFolder}`);
    if (lower === legacyPerVault) {
      return { mode: "external", root: vaultRuntimeRoot(base, vaultName), configured };
    }
    const suffix = `/${vaultFolder.toLowerCase()}`;
    const root = lower.endsWith(suffix) ? rawRoot : `${rawRoot}/${vaultFolder}`;
    return { mode: "external", root, configured };
  }
  const root =
    configured && !isAbsPath(configured) ? normalizeRelRoot(configured) : "";
  return { mode: "vault", root, configured };
}

interface VaultStorageState {
  vault: Vault;
  baseAdapter: DataAdapter;
  target: LanStorageTarget;
  hostPluginId: string;
  adapter: LanStorageAdapter;
  facade: Vault;
}

const states = new WeakMap<Vault, VaultStorageState>();

type Route = { kind: "fs"; path: string; logical: string } | { kind: "vault"; path: string; logical: string };

class LanStorageAdapter {
  constructor(
    private readonly base: DataAdapter,
    private readonly state: VaultStorageState,
  ) {}

  private route(path: string): Route | null {
    const logical = normVaultPath(path);
    if (!isLanStatePath(logical, configDirOf(this.state.vault), this.state.hostPluginId)) return null;
    const target = this.state.target;
    if (target.mode === "external") {
      return { kind: "fs", path: joinAbs(target.root, logical), logical };
    }
    const mapped = target.root ? `${target.root}/${logical}` : logical;
    return { kind: "vault", path: mapped, logical };
  }

  private callBase<K extends keyof DataAdapter>(
    name: K,
    args: unknown[],
  ): Promise<unknown> | unknown {
    const fn = this.base[name] as unknown as ((...a: unknown[]) => unknown) | undefined;
    if (typeof fn !== "function") throw new Error(`DataAdapter.${String(name)} is not available`);
    return fn.apply(this.base, args);
  }

  getName(): string {
    return typeof this.base.getName === "function" ? this.base.getName() : "lan-storage";
  }

  getBasePath(): string {
    const a = this.base as unknown as { getBasePath?: () => string; basePath?: string };
    if (typeof a.getBasePath === "function") return a.getBasePath();
    return a.basePath ?? "";
  }

  async exists(path: string): Promise<boolean> {
    const r = this.route(path);
    if (!r) return (await this.callBase("exists", [path])) as boolean;
    if (r.kind === "vault") return (await this.callBase("exists", [r.path])) as boolean;
    const p = fsPromises();
    if (!p) return false;
    try {
      await p.stat(r.path);
      return true;
    } catch {
      return false;
    }
  }

  async stat(path: string): Promise<Stat | null> {
    const r = this.route(path);
    if (!r) return (await this.callBase("stat", [path])) as Stat | null;
    if (r.kind === "vault") return (await this.callBase("stat", [r.path])) as Stat | null;
    const p = fsPromises();
    if (!p) return null;
    try {
      const s = (await p.stat(r.path)) as {
        isDirectory(): boolean;
        birthtimeMs?: number;
        ctimeMs: number;
        mtimeMs: number;
        size: number;
      };
      return {
        type: s.isDirectory() ? "folder" : "file",
        ctime: s.birthtimeMs ?? s.ctimeMs,
        mtime: s.mtimeMs,
        size: s.size,
      } as Stat;
    } catch {
      return null;
    }
  }

  async list(path: string): Promise<{ files: string[]; folders: string[] }> {
    const r = this.route(path);
    if (!r) return (await this.callBase("list", [path])) as { files: string[]; folders: string[] };
    if (r.kind === "vault") return (await this.callBase("list", [r.path])) as { files: string[]; folders: string[] };
    const p = fsPromises();
    if (!p) return { files: [], folders: [] };
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try {
      entries = (await p.readdir(r.path, { withFileTypes: true })) as unknown as Array<{
        name: string;
        isDirectory(): boolean;
        isFile(): boolean;
      }>;
    } catch {
      return { files: [], folders: [] };
    }
    const files: string[] = [];
    const folders: string[] = [];
    for (const entry of entries) {
      const child = `${r.logical}/${entry.name}`;
      if (entry.isDirectory()) folders.push(child);
      else files.push(child);
    }
    return { files, folders };
  }

  async read(path: string): Promise<string> {
    const r = this.route(path);
    if (!r) return (await this.callBase("read", [path])) as string;
    if (r.kind === "vault") return (await this.callBase("read", [r.path])) as string;
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    return (await p.readFile(r.path, "utf8")) as string;
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    const r = this.route(path);
    if (!r) return (await this.callBase("readBinary", [path])) as ArrayBuffer;
    if (r.kind === "vault") return (await this.callBase("readBinary", [r.path])) as ArrayBuffer;
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    const buf = (await p.readFile(r.path)) as Uint8Array;
    const out = new ArrayBuffer(buf.byteLength);
    new Uint8Array(out).set(buf);
    return out;
  }

  private async ensureParentFs(absPath: string): Promise<void> {
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    const idx = absPath.lastIndexOf("/");
    if (idx <= 0) return;
    const parent = absPath.slice(0, idx);
    await p.mkdir(parent, { recursive: true });
  }

  private async applyMtimeFs(absPath: string, options?: DataWriteOptions): Promise<void> {
    if (!options?.mtime) return;
    const p = fsPromises();
    if (!p || typeof p.utimes !== "function") return;
    try {
      const now = new Date();
      await p.utimes(absPath, now, new Date(options.mtime));
    } catch {
      /* mtime is best effort */
    }
  }

  async write(path: string, data: string, options?: DataWriteOptions): Promise<void> {
    const r = this.route(path);
    if (!r) {
      await this.callBase("write", [path, data, options]);
      return;
    }
    if (r.kind === "vault") {
      await this.callBase("write", [r.path, data, options]);
      return;
    }
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    await this.ensureParentFs(r.path);
    await p.writeFile(r.path, data, "utf8");
    await this.applyMtimeFs(r.path, options);
  }

  async writeBinary(path: string, data: ArrayBuffer, options?: DataWriteOptions): Promise<void> {
    const r = this.route(path);
    if (!r) {
      await this.callBase("writeBinary", [path, data, options]);
      return;
    }
    if (r.kind === "vault") {
      await this.callBase("writeBinary", [r.path, data, options]);
      return;
    }
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    await this.ensureParentFs(r.path);
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    await p.writeFile(r.path, bytes);
    await this.applyMtimeFs(r.path, options);
  }

  async append(path: string, data: string, options?: DataWriteOptions): Promise<void> {
    const r = this.route(path);
    if (!r) {
      await this.callBase("append", [path, data, options]);
      return;
    }
    if (r.kind === "vault") {
      await this.callBase("append", [r.path, data, options]);
      return;
    }
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    await this.ensureParentFs(r.path);
    await p.appendFile(r.path, data, "utf8");
    await this.applyMtimeFs(r.path, options);
  }

  async appendBinary(path: string, data: ArrayBuffer, options?: DataWriteOptions): Promise<void> {
    const r = this.route(path);
    if (!r) {
      await this.callBase("appendBinary", [path, data, options]);
      return;
    }
    if (r.kind === "vault") {
      await this.callBase("appendBinary", [r.path, data, options]);
      return;
    }
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    await this.ensureParentFs(r.path);
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    await p.appendFile(r.path, bytes);
    await this.applyMtimeFs(r.path, options);
  }

  async mkdir(path: string): Promise<void> {
    const r = this.route(path);
    if (!r) {
      await this.callBase("mkdir", [path]);
      return;
    }
    if (r.kind === "vault") {
      await this.callBase("mkdir", [r.path]);
      return;
    }
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    await p.mkdir(r.path, { recursive: true });
  }

  async remove(path: string): Promise<void> {
    const r = this.route(path);
    if (!r) {
      await this.callBase("remove", [path]);
      return;
    }
    if (r.kind === "vault") {
      await this.callBase("remove", [r.path]);
      return;
    }
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    await p.rm(r.path, { force: true });
  }

  async rmdir(path: string, recursive: boolean): Promise<void> {
    const r = this.route(path);
    if (!r) {
      await this.callBase("rmdir", [path, recursive]);
      return;
    }
    if (r.kind === "vault") {
      await this.callBase("rmdir", [r.path, recursive]);
      return;
    }
    const p = fsPromises();
    if (!p) throw new Error("node:fs unavailable");
    await p.rm(r.path, { recursive, force: true });
  }

  async rename(from: string, to: string): Promise<void> {
    const rf = this.route(from);
    const rt = this.route(to);
    if (!rf && !rt) {
      await this.callBase("rename", [from, to]);
      return;
    }
    if (rf?.kind === "vault" && rt?.kind === "vault") {
      await this.callBase("rename", [rf.path, rt.path]);
      return;
    }
    if (rf?.kind === "fs" && rt?.kind === "fs") {
      const p = fsPromises();
      if (!p) throw new Error("node:fs unavailable");
      await this.ensureParentFs(rt.path);
      try {
        await p.rename(rf.path, rt.path);
      } catch {
        // Windows does not replace an existing destination on rename.
        try {
          await p.rm(rt.path, { force: true });
        } catch {
          /* ignore */
        }
        await p.rename(rf.path, rt.path);
      }
      return;
    }
    // Mixed paths (rare): copy then remove through this adapter.
    if (rf && rt) {
      const data = await this.readBinary(from);
      await this.writeBinary(to, data);
      await this.remove(from);
      return;
    }
    throw new Error("Cannot rename across LAN storage boundary");
  }

  async copy(from: string, to: string): Promise<void> {
    const rf = this.route(from);
    const rt = this.route(to);
    if (!rf && !rt) {
      await this.callBase("copy", [from, to]);
      return;
    }
    if (rf?.kind === "vault" && rt?.kind === "vault") {
      await this.callBase("copy", [rf.path, rt.path]);
      return;
    }
    if (rf?.kind === "fs" && rt?.kind === "fs") {
      const p = fsPromises();
      if (!p) throw new Error("node:fs unavailable");
      await this.ensureParentFs(rt.path);
      await p.copyFile(rf.path, rt.path);
      return;
    }
    if (rf && rt) {
      const data = await this.readBinary(from);
      await this.writeBinary(to, data);
      return;
    }
    throw new Error("Cannot copy across LAN storage boundary");
  }

  /** Absolute OS path for a vault-relative path through this adapter. */
  lanResolveAbsolute(path: string): string | null {
    const r = this.route(path);
    if (!r) return null;
    if (r.kind === "fs") return r.path;
    const base = adapterBasePath(this.base);
    return base ? joinAbs(base, r.path) : null;
  }
}

export function configureLanStorage(app: App, settings: { storageRoot?: string }, hostPluginId = DEFAULT_HOST_PLUGIN_ID): LanStorageTarget {
  const vault = app.vault;
  const target = resolveLanStorageTarget(vault, settings.storageRoot);
  const existing = states.get(vault);
  if (existing) {
    existing.target = target;
    existing.hostPluginId = hostPluginId;
    return target;
  }
  const baseAdapter = vault.adapter;
  const state = {
    vault,
    baseAdapter,
    target,
    hostPluginId,
    adapter: null as unknown as LanStorageAdapter,
    facade: null as unknown as Vault,
  } satisfies VaultStorageState;
  state.adapter = new LanStorageAdapter(baseAdapter, state);
  state.facade = new Proxy(vault, {
    get(targetVault, prop) {
      if (prop === "adapter") return state.adapter;
      const value = Reflect.get(targetVault, prop, targetVault);
      return typeof value === "function" ? value.bind(targetVault) : value;
    },
  });
  states.set(vault, state);
  return target;
}

export function getLanStorageAdapter(vault: Vault): DataAdapter {
  return states.get(vault)?.adapter ?? vault.adapter;
}

export function getLanStorageVault(vault: Vault): Vault {
  return states.get(vault)?.facade ?? vault;
}

export function currentLanStorageTarget(vault: Vault): LanStorageTarget | null {
  return states.get(vault)?.target ?? null;
}

function targetAbsPath(vaultBase: string, target: LanStorageTarget, rel: string): string {
  if (target.mode === "external") return joinAbs(target.root, rel);
  const mapped = target.root ? joinAbs(target.root, rel) : normVaultPath(rel);
  return joinAbs(vaultBase, mapped);
}

/**
 * Moves LAN sync state paths from one storage target to another.
 *
 * Used on first run to bring `<vault>/.lan-vault-sync` and friends out to the
 * per-vault runtime folder, and when the user changes the storage root.
 * Missing destination entries are moved (rename on the same volume, copy +
 * delete across volumes); existing destination files win.
 */
export async function migrateLanStateBetween(
  app: App,
  hostPluginId: string,
  from: LanStorageTarget,
  to: LanStorageTarget,
): Promise<void> {
  if (from.mode === to.mode && samePath(from.root, to.root)) return;
  const vault = app.vault;
  const base = vaultBasePath(vault);
  if (!base) return;
  const relPaths = lanStateVaultPaths(configDirOf(vault), hostPluginId || DEFAULT_HOST_PLUGIN_ID);
  const fsp = fsPromises();

  if (!fsp) {
    // Mobile / no Node fs: both targets are vault-relative, copy through the
    // raw vault adapter (small state only).
    if (from.mode !== "vault" || to.mode !== "vault") return;
    const copyRecursive = async (src: string, dst: string): Promise<void> => {
      let stat: Stat | null = null;
      try {
        stat = (await vault.adapter.stat(src)) as Stat | null;
      } catch {
        stat = null;
      }
      if (!stat) return;
      if (stat.type === "file") {
        const parent = dst.slice(0, dst.lastIndexOf("/"));
        if (parent && !(await vault.adapter.exists(parent))) await vault.adapter.mkdir(parent);
        if (!(await vault.adapter.exists(dst))) {
          const data = await vault.adapter.readBinary(src);
          await vault.adapter.writeBinary(dst, data);
        }
        await vault.adapter.remove(src).catch(() => undefined);
        return;
      }
      const { files, folders } = await vault.adapter.list(src);
      const nameOf = (child: string, parent: string) =>
        child.startsWith(`${parent}/`) ? child.slice(parent.length + 1) : child.split("/").pop() ?? child;
      for (const file of files) {
        await copyRecursive(file, `${dst}/${nameOf(file, src)}`);
      }
      for (const folder of folders) {
        await copyRecursive(folder, `${dst}/${nameOf(folder, src)}`);
      }
      await vault.adapter.rmdir(src, false).catch(() => undefined);
    };
    for (const rel of relPaths) {
      const fromRel = from.root ? `${from.root}/${rel}` : rel;
      const toRel = to.root ? `${to.root}/${rel}` : rel;
      if (samePath(fromRel, toRel)) continue;
      await copyRecursive(normVaultPath(fromRel), normVaultPath(toRel)).catch(() => undefined);
    }
    return;
  }

  const pathExists = async (p: string): Promise<boolean> => {
    try {
      await fsp.stat(p);
      return true;
    } catch {
      return false;
    }
  };
  const ensureParent = async (p: string): Promise<void> => {
    const idx = p.lastIndexOf("/");
    if (idx > 0) await fsp.mkdir(p.slice(0, idx), { recursive: true });
  };
  const movePath = async (src: string, dst: string): Promise<void> => {
    if (samePath(src, dst)) return;
    if (!(await pathExists(src))) return;
    if (!(await pathExists(dst))) {
      await ensureParent(dst);
      try {
        await fsp.rename(src, dst);
        return;
      } catch {
        /* fall through to recursive copy + delete (cross-volume) */
      }
    }
    const srcStat = (await fsp.stat(src)) as { isDirectory(): boolean };
    if (srcStat.isDirectory()) {
      if (!(await pathExists(dst))) await fsp.mkdir(dst, { recursive: true });
      const names = (await fsp.readdir(src)) as string[];
      for (const name of names) {
        await movePath(`${src}/${name}`, `${dst}/${name}`);
      }
      try {
        const rest = (await fsp.readdir(src)) as string[];
        if (rest.length === 0) await fsp.rm(src, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      return;
    }
    if (!(await pathExists(dst))) {
      await ensureParent(dst);
      await fsp.copyFile(src, dst);
    }
    await fsp.rm(src, { force: true }).catch(() => undefined);
  };

  for (const rel of relPaths) {
    const src = targetAbsPath(base, from, rel);
    const dst = targetAbsPath(base, to, rel);
    try {
      await movePath(src, dst);
    } catch (err) {
      console.warn(`[LAN-Vault-Sync] could not migrate ${rel}:`, err);
    }
  }
  // Remove the top-level state folder if it became empty. The config folder
  // itself stays because other plugins/data live there.
  const legacyStateDir = targetAbsPath(base, from, LAN_DATA_DIR);
  try {
    if (await pathExists(legacyStateDir)) {
      const rest = (await fsp.readdir(legacyStateDir)) as string[];
      if (rest.length === 0) await fsp.rm(legacyStateDir, { recursive: true, force: true });
    }
  } catch {
    /* ignore */
  }
}

export function describeLanStorageTarget(target: LanStorageTarget): string {
  if (target.mode === "external") return target.root;
  return target.root ? `${target.root}/${LAN_DATA_DIR}` : LAN_DATA_DIR;
}