/**
 * 局域网同步的删除落点（2026-12-14）。
 *
 * 同步删除（对端删除、跟改名、服务端收到 delete 请求）不再直接抹掉文件，
 * 统一搬进插件回收站：`_trash/lan-sync/<stamp>/files/<原路径>`，并写
 * `undo.json`，回收站面板可以按原路径还原。
 *
 * `_trash` 属于内部目录，LAN 同步的扫描/监听都把它排除在外，避免删一个
 * 文件反而把回收站里的副本同步给对端。
 *
 * 这里不静态引入 node:fs / node:path：模块在手机端也会加载，只有处理库外
 * 绝对路径时才动态取 fs。
 */

import type { App, TAbstractFile } from "obsidian";

const ROOT = "_trash";
const SOURCE = "lan-sync";

/** 同一分钟内的多次删除合成一个回收站条目，避免批量删除刷出上百条。 */
function stamp(at = new Date()): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}-${pad(at.getMinutes())}`;
}

function slash(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "");
}

async function mkdirp(app: App, dir: string): Promise<void> {
  const adapter = app.vault.adapter;
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (!(await adapter.exists(cur))) {
      try {
        await adapter.mkdir(cur);
      } catch {
        /* 并发/已存在 */
      }
    }
  }
}

function vaultBase(app: App): string {
  const adapter = app.vault.adapter as unknown as { getBasePath?: () => string; basePath?: string };
  return slash(adapter.getBasePath?.() ?? adapter.basePath ?? "");
}

/** `E:/vault/a.md` → `a.md`；不在库内返回 null。 */
function toVaultRel(app: App, absPath: string): string | null {
  const base = vaultBase(app);
  if (!base) return null;
  const full = slash(absPath);
  const prefix = base.toLowerCase() + "/";
  if (full.toLowerCase() === base.toLowerCase()) return "";
  if (!full.toLowerCase().startsWith(prefix)) return null;
  return full.slice(prefix.length);
}

function baseName(value: string): string {
  const parts = slash(value).split("/");
  return parts.pop() || "file";
}

interface UndoMove {
  from: string;
  to: string;
}

interface UndoManifest {
  at?: string;
  moves?: UndoMove[];
  created?: string[];
  note?: string;
}

let queue: Promise<unknown> = Promise.resolve();

/** 串行归档：并发删除不会互相覆盖同一份 undo.json。 */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

async function freeDest(app: App, dest: string): Promise<string> {
  const adapter = app.vault.adapter;
  if (!(await adapter.exists(dest))) return dest;
  const dot = dest.lastIndexOf(".");
  const slashAt = dest.lastIndexOf("/");
  const head = dot > slashAt ? dest.slice(0, dot) : dest;
  const ext = dot > slashAt ? dest.slice(dot) : "";
  for (let i = 2; i < 1000; i++) {
    const candidate = `${head}-${i}${ext}`;
    if (!(await adapter.exists(candidate))) return candidate;
  }
  throw new Error(`回收站目标重名过多：${dest}`);
}

async function appendMove(app: App, dir: string, move: UndoMove, note: string): Promise<void> {
  const adapter = app.vault.adapter;
  const manifestPath = `${dir}/undo.json`;
  let manifest: UndoManifest = { at: new Date().toISOString(), moves: [], note };
  if (await adapter.exists(manifestPath)) {
    try {
      manifest = JSON.parse(await adapter.read(manifestPath)) as UndoManifest;
      manifest.note = manifest.note || note;
    } catch {
      /* 坏清单就重建 */
    }
  }
  manifest.at = manifest.at ?? new Date().toISOString();
  manifest.moves = manifest.moves ?? [];
  manifest.moves.push(move);
  await adapter.write(manifestPath, JSON.stringify(manifest, null, 2));
}

async function archiveVaultRel(app: App, rel: string, note: string): Promise<string> {
  const adapter = app.vault.adapter;
  const dir = `${ROOT}/${SOURCE}/${stamp()}`;
  await mkdirp(app, `${dir}/files`);
  const dest = await freeDest(app, `${dir}/files/${rel}`);
  await mkdirp(app, dest.slice(0, dest.lastIndexOf("/")));
  await adapter.rename(rel, dest);
  await appendMove(app, dir, { from: rel, to: dest }, note);
  return dir;
}

/** Obsidian 里的文件/文件夹：走库适配器搬进插件回收站。 */
export function archiveVaultFile(app: App, file: TAbstractFile, note = "局域网同步：对端删除"): Promise<string> {
  return enqueue(() => archiveVaultRel(app, file.path, note));
}

/** 绝对路径（库外共享根、服务端 delete 请求）；库内的走适配器，库外直接 rename。 */
export function archiveAbsPath(app: App, absPath: string, note = "局域网同步：对端删除"): Promise<string> {
  return enqueue(async () => {
    const rel = toVaultRel(app, absPath);
    if (rel) return archiveVaultRel(app, rel, note);
    // 库外文件：也收进 `_trash/lan-sync`，清单里的 from 记绝对路径，还原时原路搬回。
    const dir = `${ROOT}/${SOURCE}/${stamp()}`;
    const adapter = app.vault.adapter;
    await mkdirp(app, `${dir}/files`);
    const dest = await freeDest(app, `${dir}/files/${baseName(absPath)}`);
    const fs = await import("node:fs");
    const target = `${vaultBase(app)}/${dest}`;
    fs.mkdirSync(target.slice(0, target.lastIndexOf("/")), { recursive: true });
    fs.renameSync(absPath, target);
    await appendMove(app, dir, { from: slash(absPath), to: dest }, note);
    return dir;
  });
}