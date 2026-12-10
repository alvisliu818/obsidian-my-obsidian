/**
 * Access to files OUTSIDE the vault, over Node's fs.
 *
 * Why not `vault.adapter`: measured, it resolves every path against the vault
 * root, so an absolute path becomes `<vault>\E:\somewhere\...` and fails with
 * ENOENT (see `notes/mounts.md`). Node fs is the only way out.
 *
 * `fs` / `path` / `child_process` are loaded LAZILY through `require` rather
 * than a top-level import. Two reasons:
 *   1. A unit test can import this module and use the pure helpers without a
 *      module-resolution failure in a non-Node bundler target.
 *   2. esbuild keeps node builtins external, so the import must stay lazy to
 *      avoid touching them during plugin load.
 *
 * Windows junctions (`mklink /J`) are how a mount can also be exposed INSIDE
 * the vault — that path then behaves exactly like a vault file, which is the
 * only way to get full take-over/block-ref parity. Junction creation is
 * attempted but not required: `mountType` lets the user choose per mount.
 */

import type { ScanEntry } from './mountFilter';

/** Node module surface we use, kept structural so tests can fake it. */
export interface NodeFsLike {
  readdirSync(p: string, opts: { withFileTypes: true }): DirentLike[];
  statSync(p: string): StatLike;
  existsSync(p: string): boolean;
  readFileSync(p: string, enc: 'utf8'): string;
  writeFileSync(p: string, data: string, enc: 'utf8'): void;
  lstatSync(p: string): StatLike;
  realpathSync(p: string): string;
  /** Optional: only the fs-module methods the tree-file ops need. Tests that
   *  never exercise them can omit these (production Node fs always has them). */
  renameSync?(from: string, to: string): void;
  mkdirSync?(p: string, opts: { recursive: true }): void;
  unlinkSync?(p: string): void;
  rmSync?(p: string, opts: { recursive: true; force: true }): void;
  /** Binary-safe single-file copy (Node fs.copyFileSync)。文本接口会把
   *  二进制文件写坏，复制必须走这个。 */
  copyFileSync?(from: string, to: string): void;
  /** Optional: partial read for large files (head only). Production Node fs
   *  always has these; structural fakes in tests that never exercise them
   *  can omit them. */
  openSync?(p: string, flags: string): number;
  readSync?(
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number | null,
  ): number;
  closeSync?(fd: number): void;
}

export interface DirentLike {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface StatLike {
  size?: number;
  mtimeMs?: number;
  isDirectory?(): boolean;
  /** Node lstat: junction / symlink report true, a hard link reports false. */
  isSymbolicLink?(): boolean;
  /** NTFS hard links share an inode; `nlink > 1` proves a second dir entry. */
  nlink?: number;
}

type Requirer = (id: string) => unknown;

/** Injection points for tests; production uses Node's real modules. */
const hooks: { fs?: NodeFsLike; path?: unknown; cp?: unknown; require?: Requirer } = {};

export function __setFsForTest(fs: NodeFsLike | null): void {
  hooks.fs = fs ?? undefined;
}

/** Inject a fake `child_process` so unit tests can inspect the mklink argv. */
export function __setCpForTest(cp: unknown | null): void {
  hooks.cp = cp ?? undefined;
}

/** Default `require`. Obsidian desktop exposes it on window (nodeIntegration). */
function nodeRequire(id: string): unknown {
  if (hooks.require) return hooks.require(id);
  const r = (globalThis as { require?: Requirer }).require;
  if (typeof r === 'function') return r(id);
  // esbuild in the plugin bundle leaves `require` intact for externals.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return eval('require')(id);
}

export function fsMod(): NodeFsLike {
  if (hooks.fs) return hooks.fs;
  return nodeRequire('fs') as NodeFsLike;
}

/**
 * Join a vault base path with extra segments, natively for the host OS.
 *
 * Deliberately does NOT go through Node's `path`: on mobile the bundle has no
 * `require`, so `require('path')` is undefined and any `.join` call throws
 * mid-render (2026-12-10 实报：展开库根时下方 Git 挂载整行消失——渲染循环被
 * `linkTargetFor` 的 TypeError 打断)。分隔符按 base 自己判断，Windows 盘符
 * 路径照旧拼反斜杠。
 */
function joinMountPath(vaultBase: string, ...segments: string[]): string {
  const sep = vaultBase.includes('\\') ? '\\' : '/';
  return `${vaultBase.replace(/[\\/]+$/, '')}${sep}${segments.join(sep)}`;
}

/** Lowercased extension without the dot ('' when there is none). */
export function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}

/** Join a mount root with a relative path into a native path. */
export function joinAbs(root: string, rel: string): string {
  const sep = root.includes('\\') ? '\\' : '/';
  return root.replace(/[\\/]+$/, '') + sep + rel.split('/').join(sep);
}

/** 父目录（原生分隔符；无分隔符时返回空串）。 */
export function dirOf(abs: string): string {
  const i = Math.max(abs.lastIndexOf('\\'), abs.lastIndexOf('/'));
  return i > 0 ? abs.slice(0, i) : '';
}

/** 文件名部分（含扩展名）。 */
export function baseOf(abs: string): string {
  const i = Math.max(abs.lastIndexOf('\\'), abs.lastIndexOf('/'));
  return i >= 0 ? abs.slice(i + 1) : abs;
}

/**
 * Validate a user-typed file/folder name for the tree-file ops.
 *
 * Returns '' when the name is usable, otherwise a user-facing reason. Only
 * characters that are illegal ON WINDOWS are rejected (the vault runs on
 * desktop): the name is also trimmed of trailing dots/spaces because Windows
 * silently strips those, which would make the created name differ from the
 * typed one. A name that is only dots is invalid for the same reason.
 */
export function validateEntryName(raw: string): string {
  const name = raw.trim();
  if (!name) return '名称不能为空。';
  if (name === '.' || name === '..') return '名称不能是 . 或 ..';
  if (/[\\/:*?"<>|]/.test(name)) return '名称不能包含 \\ / : * ? " < > |';
  if (name.length > 255) return '名称过长（最多 255 个字符）。';
  if (/[. ]$/.test(name)) return '名称不能以点或空格结尾（Windows 会静默去掉）。';
  return '';
}

export type FsOpResult = { ok: boolean; error?: string };

/** 复制操作的结果：带上最终落地的路径（撞名时会加序号）。 */
export type CopyOpResult = FsOpResult & { target?: string; count?: number };

/** 一次复制允许的文件数上限（同步 IO，大目录会占一会儿 UI 线程）。 */
const COPY_FILE_LIMIT = 20000;

/** Ensure a directory exists (recursive). */
export function ensureDirX(abs: string): FsOpResult {
  try {
    const fs = fsMod();
    if (!fs.mkdirSync) return { ok: false, error: '当前环境不支持创建目录。' };
    fs.mkdirSync(abs, { recursive: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** Create an empty file; fails when the target already exists. */
export function createEmptyFile(abs: string): FsOpResult {
  try {
    const fs = fsMod();
    if (!fs.writeFileSync) return { ok: false, error: '当前环境不支持写文件。' };
    if (fs.existsSync(abs)) return { ok: false, error: '同名文件已存在。' };
    fs.writeFileSync(abs, '', 'utf8');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/**
 * 同目录改名的目标路径（renameEntry 用它；调用方在改名成功后也要用它更新
 * 自己记的 abs）。分隔符取自路径本身（Windows 两种都认），无分隔符说明是
 * 裸名（不可能出现在挂载树，但守住边界）——此时返回裸名本身。
 */
export function renameTarget(abs: string, newName: string): string {
  const idx = Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\'));
  if (idx < 0) return newName;
  return abs.slice(0, idx + 1) + newName;
}

/**
 * Rename a file or folder within its parent (same directory, name change only).
 * Refuses to clobber an existing target — Windows renameSync would overwrite a
 * FILE silently, and that is never what a rename means.
 */
export function renameEntry(abs: string, newName: string): FsOpResult {
  const bad = validateEntryName(newName);
  if (bad) return { ok: false, error: bad };
  const target = renameTarget(abs, newName);
  try {
    const fs = fsMod();
    if (!fs.renameSync) return { ok: false, error: '当前环境不支持重命名。' };
    if (fs.existsSync(target)) return { ok: false, error: '同名文件或文件夹已存在。' };
    fs.renameSync(abs, target);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/**
 * 目录里一个不撞名的副本名：`a.md` → `a 2.md` → `a 3.md`…
 * （Windows 资源管理器 / Obsidian 的惯例；纯函数，好测。）
 */
export function uniqueCopyName(dirAbs: string, name: string): string {
  const fs = fsMod();
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  if (!fs.existsSync(joinAbs(dirAbs, name))) return name;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${stem} ${i}${ext}`;
    if (!fs.existsSync(joinAbs(dirAbs, candidate))) return candidate;
  }
  return `${stem} ${Date.now()}${ext}`;
}

/**
 * 复制一个文件/文件夹到 destDir（文件夹递归，二进制安全）。
 *
 * 撞名自动加序号（uniqueCopyName）；拒绝把目录复制进自己的子树（那会无限
 * 递归）。复制过程中同步 IO——大目录会占一会儿 UI 线程，故有文件数上限。
 */
export function copyEntry(abs: string, destDir: string): CopyOpResult {
  try {
    const fs = fsMod();
    if (!fs.existsSync(abs)) return { ok: false, error: '源不存在。' };
    if (!fs.existsSync(destDir)) return { ok: false, error: '目标文件夹不存在。' };
    const isDir = fs.statSync(abs).isDirectory?.() === true;
    const srcNorm = abs.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const destNorm = destDir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (isDir && destNorm.startsWith(srcNorm + '/')) {
      return { ok: false, error: '不能把文件夹复制到它自己里面。' };
    }
    const name = abs.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? 'copy';
    const finalName = uniqueCopyName(destDir, name);
    const target = joinAbs(destDir, finalName);
    const ref = { n: 0 };
    copyTree(abs, target, isDir, ref);
    return { ok: true, target, count: ref.n };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

function copyTree(src: string, dest: string, isDir: boolean, ref: { n: number }): void {
  const fs = fsMod();
  if (!isDir) {
    if (!fs.copyFileSync) throw new Error('当前环境不支持复制文件。');
    fs.copyFileSync(src, dest);
    ref.n += 1;
    if (ref.n > COPY_FILE_LIMIT) throw new Error(`一次最多复制 ${COPY_FILE_LIMIT} 个文件。`);
    return;
  }
  if (!fs.mkdirSync) throw new Error('当前环境不支持创建目录。');
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    copyTree(joinAbs(src, ent.name), joinAbs(dest, ent.name), ent.isDirectory(), ref);
  }
}

/**
 * Delete a file or folder, preferring the OS trash when available.
 *
 * Uses Node's `trash`-like electron.shell.trashItem — Electron exposes it on
 * the loaded `electron` module (measured: `require('electron')` in the plugin
 * returns the full API, `shell.trashItem` included). When it fails (Linux
 * without a portal, for instance), the caller decides whether to offer a
 * permanent delete fallback; this helper never deletes without being told to.
 */
export function trashEntry(abs: string): Promise<FsOpResult> {
  let shell: { trashItem?(p: string): Promise<void> } | undefined;
  try {
    shell = nodeRequire('electron') as { trashItem?(p: string): Promise<void> } | undefined;
  } catch {
    shell = undefined;
  }
  if (!shell?.trashItem) return Promise.resolve({ ok: false, error: '此环境没有系统回收站。' });
  return shell
    .trashItem(abs)
    .then(() => ({ ok: true }))
    .catch((e: unknown): FsOpResult => ({ ok: false, error: errorMessage(e) }));
}

/**
 * PERMANENT delete — bypasses the trash. Only ever call this from a confirm
 * dialog that says so, and only after `trashEntry` has failed (no recycle bin
 * on this system), so the destructive path is always the second choice.
 */
export function deletePermanent(abs: string, isDir: boolean): FsOpResult {
  try {
    const fs = fsMod();
    if (isDir) {
      if (!fs.rmSync) return { ok: false, error: '当前环境不支持删除目录。' };
      fs.rmSync(abs, { recursive: true, force: true });
    } else {
      if (!fs.unlinkSync) return { ok: false, error: '当前环境不支持删除文件。' };
      fs.unlinkSync(abs);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

function errorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg;
}

/**
 * Scan a directory tree outside the vault, applying the filter WHILE walking.
 *
 * - `shouldEnterDir(rel)` decides whether to descend (prunes whole subtrees).
 * - `keepFile(rel, name)` decides whether a file becomes an entry.
 *
 * Returns `{ entries, truncated }` — truncated means a limit was hit and the
 * tree is incomplete, which the caller must surface rather than hide.
 *
 * **No limit by default**: the virtual document tree must show a mounted
 * folder whole, so it is never silently cut short. The old 4000-entry / 12-level
 * caps existed to stop `mount /` from hanging the panel; that job is done now
 * by lazy loading (each folder is read when it is expanded), which scales to
 * any size. `limit`/`depth` stay available for callers that really do want a
 * bounded scan — only those can ever see `truncated`. Symlinks are not followed
 * unless asked, so a cyclic link cannot walk the tree forever.
 */
export function scanExternal(
  root: string,
  opts: {
    shouldEnterDir: (rel: string) => boolean;
    keepFile: (rel: string, name: string) => boolean;
    limit?: number;
    depth?: number;
    followSymlinks?: boolean;
  },
): { entries: ScanEntry[]; truncated: boolean } {
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  const maxDepth = opts.depth ?? Number.POSITIVE_INFINITY;
  const follow = opts.followSymlinks ?? false;
  const entries: ScanEntry[] = [];
  let truncated = false;

  const visit = (dirAbs: string, dirRel: string, depth: number): void => {
    if (truncated) return;
    if (depth > maxDepth) return;
    let items: DirentLike[];
    try {
      items = fsMod().readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      // Unreadable directory (permissions, or it vanished mid-scan) — skip it
      // rather than failing the whole mount.
      return;
    }
    for (const it of items) {
      if (entries.length >= limit) {
        truncated = true;
        return;
      }
      const rel = dirRel ? `${dirRel}/${it.name}` : it.name;
      const abs = joinAbs(root, rel);
      let isDir = it.isDirectory();
      if (!isDir && it.isSymbolicLink()) {
        // A link is followed only when asked, and only after proving it points
        // at a directory — otherwise a file link would be listed as a folder.
        if (follow) {
          try {
            isDir = fsMod().statSync(abs).isDirectory?.() === true;
          } catch {
            continue; // broken link
          }
        } else {
          continue; // do not show links at all by default
        }
      }
      if (isDir) {
        if (!opts.shouldEnterDir(rel)) continue;
        entries.push({ rel, name: it.name, isDir: true, abs });
        visit(abs, rel, depth + 1);
      } else if (it.isFile()) {
        if (!opts.keepFile(rel, it.name)) continue;
        let size: number | undefined;
        let mtime: number | undefined;
        try {
          const st = fsMod().statSync(abs);
          size = st.size;
          mtime = st.mtimeMs;
        } catch {
          /* stat is best-effort */
        }
        entries.push({ rel, name: it.name, isDir: false, abs, size, mtime });
      }
    }
  };

  try {
    if (!fsMod().existsSync(root)) return { entries, truncated: false };
    if (fsMod().statSync(root).isDirectory?.() !== true) return { entries, truncated: false };
  } catch {
    return { entries, truncated: false };
  }
  visit(root, '', 0);
  return { entries, truncated };
}

const YIELD_EVERY = 150;

/**
 * scanExternal 的协作式异步版:深扫挂载树但周期性让出主线程(setTimeout 0),
 * 大挂载不再冻结 UI。逻辑与 scanExternal 同构(同样的剪枝/过滤/链接语义),
 * 差异只有迭代式栈 + 每 YIELD_EVERY 条让出一拍。
 *
 * 背景:统一搜索启动时同步扫整个挂载盘曾阻塞主线程 57s(主库启动慢元凶,
 * 2026-10-29);剪枝(调用方给 shouldEnterDir)负责把规模打下来,这里负责
 * 剩余耗时不再卡死界面。
 */
export async function scanExternalAsync(
	root: string,
	opts: {
		shouldEnterDir: (rel: string) => boolean;
		keepFile: (rel: string, name: string) => boolean;
		limit?: number;
		depth?: number;
		followSymlinks?: boolean;
	},
): Promise<{ entries: ScanEntry[]; truncated: boolean }> {
	const limit = opts.limit ?? Number.POSITIVE_INFINITY;
	const maxDepth = opts.depth ?? Number.POSITIVE_INFINITY;
	const follow = opts.followSymlinks ?? false;
	const entries: ScanEntry[] = [];
	let truncated = false;
	let sinceYield = 0;

	// node 环境无 window(vitest),渲染环境用 window.setTimeout(Obsidian 的
	// 渲染进程调度更友好)——按可用性取。
	const yieldTick = (): Promise<void> =>
		new Promise((r) => {
			const g = globalThis as { window?: { setTimeout?: typeof setTimeout } };
			const schedule = g.window?.setTimeout ?? setTimeout;
			schedule(r);
		});

	const visit = async (dirAbs: string, dirRel: string, depth: number): Promise<void> => {
		if (truncated) return;
		if (depth > maxDepth) return;
		if (sinceYield >= YIELD_EVERY) {
			sinceYield = 0;
			await yieldTick();
		}
		let items: DirentLike[];
		try {
			items = fsMod().readdirSync(dirAbs, { withFileTypes: true });
		} catch {
			// Unreadable directory (permissions, or it vanished mid-scan) — skip it
			return;
		}
		const dirs: Array<{ abs: string; rel: string }> = [];
		for (const it of items) {
			if (entries.length >= limit) {
				truncated = true;
				return;
			}
			const rel = dirRel ? `${dirRel}/${it.name}` : it.name;
			const abs = joinAbs(root, rel);
			let isDir = it.isDirectory();
			if (!isDir && it.isSymbolicLink()) {
				if (follow) {
					try {
						isDir = fsMod().statSync(abs).isDirectory?.() === true;
					} catch {
						continue; // broken link
					}
				} else {
					continue;
				}
			}
			if (isDir) {
				if (!opts.shouldEnterDir(rel)) continue;
				entries.push({ rel, name: it.name, isDir: true, abs });
				dirs.push({ abs, rel });
			} else if (it.isFile()) {
				if (!opts.keepFile(rel, it.name)) continue;
				let size: number | undefined;
				let mtime: number | undefined;
				try {
					const st = fsMod().statSync(abs);
					size = st.size;
					mtime = st.mtimeMs;
				} catch {
					/* stat is best-effort */
				}
				entries.push({ rel, name: it.name, isDir: false, abs, size, mtime });
				sinceYield++;
			}
		}
		// 子目录顺序深扫;每层之间让一拍(readdirSync 大目录本身也毫秒级)
		for (const d of dirs) {
			if (truncated) return;
			await visit(d.abs, d.rel, depth + 1);
		}
	};

	try {
		if (!fsMod().existsSync(root)) return { entries, truncated: false };
		if (fsMod().statSync(root).isDirectory?.() !== true) return { entries, truncated: false };
	} catch {
		return { entries, truncated: false };
	}
	await visit(root, '', 0);
	return { entries, truncated };
}

/** Read a UTF-8 text file from outside the vault. Throws on failure. */
export function readExternalText(abs: string): string {
  return fsMod().readFileSync(abs, 'utf8');
}

// ---------------------------------------------------------------------------
// 保存通知（remote 挂载工作副本的写回提交用）。
//
// md-editor 各外部视图与 save-control 都经 writeExternalText 落盘 —— 在这里
// 统一广播一次,remoteWorkspace 就能捕获「用户保存了远端文件的本地工作副本」
// 并异步推送 commit/上传,而不用改造任何同步 IO 的调用方。
// ---------------------------------------------------------------------------

type ExternalSaveListener = (abs: string) => void;
const saveListeners = new Set<ExternalSaveListener>();

/** Subscribe to out-of-vault text/binary saves. Returns the unsubscribe fn. */
export function onExternalFileSaved(fn: ExternalSaveListener): () => void {
  saveListeners.add(fn);
  return () => {
    saveListeners.delete(fn);
  };
}

function notifySaved(abs: string): void {
  for (const fn of saveListeners) {
    try {
      fn(abs);
    } catch (e) {
      // 一个坏监听不能影响保存本身
      console.error('[virtual-tree] external save listener failed:', e);
    }
  }
}

/**
 * Read at most `limit` bytes from the HEAD of a file, decoded as UTF-8.
 *
 * Why: external-mount indexing only needs each file's frontmatter / heading
 * region, but the naive `readFileSync(abs, 'utf8')` pulls the WHOLE file —
 * measured ~380MB of transient allocations when a mount contains large
 * markdown, which is what pushed the main-vault renderer over the edge.
 *
 * A truncated read may split one UTF-8 code point at the boundary; the
 * decoder is non-fatal so the tail degrades to a replacement character —
 * irrelevant for frontmatter/YAML scanning.
 *
 * Throws when the injected fs fake lacks the partial-read methods (tests that
 * never exercise large files) — callers must treat that as "not read".
 */
export function readExternalTextHead(abs: string, limit: number): string {
  const fs = fsMod();
  if (!fs.openSync || !fs.readSync || !fs.closeSync) {
    throw new Error('readExternalTextHead: fs lacks partial-read methods');
  }
  const buf = new Uint8Array(limit);
  let fd = -1;
  try {
    fd = fs.openSync(abs, 'r');
    const n = fs.readSync(fd, buf, 0, limit, 0);
    return new TextDecoder('utf8', { fatal: false }).decode(buf.subarray(0, n));
  } finally {
    try {
      if (fd >= 0) fs.closeSync(fd);
    } catch {
      /* close failure must not mask the read result */
    }
  }
}

/** Overwrite a text file outside the vault. Throws on failure. */
export function writeExternalText(abs: string, data: string): void {
  fsMod().writeFileSync(abs, data, 'utf8');
  notifySaved(abs);
}

// ---------------------------------------------------------------------------
// Binary files at arbitrary absolute paths (SQLite index snapshot 等)。
// vault.adapter 的路径全部相对库根解析（见文件头注释），绝对路径必须走
// Node fs —— readExternalBinary / writeExternalBinary（下方原有）即是。
// ---------------------------------------------------------------------------

/**
 * 写二进制文件（粘贴/拖入的图片等）到库外，返回可诊断的结果而非抛异常。
 *
 * 为什么单独一个函数：`NodeFsLike` 的文本接口会按 utf8 编码，图片会被写坏，
 * 必须走 writeFileSync 的 Buffer 分支（生产 Node fs 原生支持）。
 */
export function writeExternalBinary(abs: string, data: Uint8Array): FsOpResult {
  try {
    const fs = fsMod() as unknown as {
      writeFileSync(p: string, d: Uint8Array): void;
    };
    fs.writeFileSync(abs, data);
    notifySaved(abs);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/**
 * 静默写字节：不触发保存监听。remote 工作副本的**下载**用它 —— 下载写盘不是
 * 用户保存,不该被写回提交钩子当成一次上传推回远端。
 */
export function writeExternalBytesQuiet(abs: string, data: Uint8Array): FsOpResult {
  try {
    const fs = fsMod() as unknown as {
      writeFileSync(p: string, d: Uint8Array): void;
    };
    fs.writeFileSync(abs, data);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** 读库外二进制文件(图片等),供 blob URL 渲染;不存在/失败抛异常由调用方接。
 *  拷贝进干净的 ArrayBuffer:Node Buffer 的 buffer 是 ArrayBufferLike,
 *  直接塞 Blob 会撞 TS 的 ArrayBuffer/SharedArrayBuffer 不兼容。 */
export function readExternalBinary(abs: string): Uint8Array<ArrayBuffer> {
  const fs = fsMod() as unknown as { readFileSync(p: string): Uint8Array };
  const buf = fs.readFileSync(abs);
  const out = new Uint8Array(buf.byteLength);
  out.set(buf);
  return out;
}

/**
 * 二进制安全地把一个库外文件复制到**指定的完整目标路径**（另存为语义：路径
 * 由用户在系统保存对话框里给定，不做去重改名——对话框确认覆盖即覆盖）。
 * copyEntry 是「复制进目录」语义（自动改名），不适用。
 */
export function copyExternalFile(from: string, to: string): FsOpResult {
  try {
    const fs = fsMod();
    if (!fs.copyFileSync) return { ok: false, error: '当前环境不支持复制文件。' };
    if (!exists(from)) return { ok: false, error: '源文件不存在。' };
    fs.copyFileSync(from, to);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** True when the path exists and is a directory. */
export function isDirectory(abs: string): boolean {
  try {
    return fsMod().existsSync(abs) && fsMod().statSync(abs).isDirectory?.() === true;
  } catch {
    return false;
  }
}

/** True when the path exists at all. */
export function exists(abs: string): boolean {
  try {
    return fsMod().existsSync(abs);
  } catch {
    return false;
  }
}

/**
 * How a mount is exposed INSIDE the vault, as a real path.
 *
 * Windows offers three link kinds and only two of them are usable here
 * (measured on this machine):
 *
 * | kind | for | result |
 * |---|---|---|
 * | `mklink /J` junction | directories | works, no privileges needed |
 * | `mklink /H` hard link | files | works, no privileges needed |
 * | `mklink /D` symlink | either | **fails**: "insufficient privilege" |
 *
 * So a file cannot be junctioned, but it CAN be hard-linked — and Obsidian
 * indexes a hard-linked file exactly like a real one (measured: indexed=true,
 * opens in the block editor). The difference that matters: a hard link is a
 * second directory entry for the SAME bytes, so editing the mounted copy edits
 * the original in place. That is the wanted "mount" semantic, but the UI has to
 * say so, because deleting the link in the vault does not touch the original
 * while writing through it does.
 */
export type LinkKind = 'junction' | 'hardlink' | 'symlink';

/** Pick the link kind that can represent `targetPath`. */
export function linkKindFor(targetPath: string): LinkKind {
  return isDirectory(targetPath) ? 'junction' : 'hardlink';
}

/**
 * 「同步到库」的 kind 选择：目录永远用 junction（目录联接可以跨卷），
 * 同卷文件用硬链接，跨卷文件降级成符号链接（`mklink` 不带开关）。
 *
 * 符号链接在本机可能因为没有 SeCreateSymbolicLinkPrivilege 而失败
 * （Windows 开发者模式开启后可用），失败原因原样回传给调用方展示。
 */
export function syncLinkKindFor(sourceAbs: string, vaultBase: string, isDir: boolean): LinkKind {
  if (isDir) return 'junction';
  return sameVolume(vaultBase, sourceAbs) ? 'hardlink' : 'symlink';
}

export const SYNC_KIND_LABEL: Record<LinkKind, string> = {
  junction: '目录联接 mklink /J',
  hardlink: '硬链接 mklink /H',
  symlink: '符号链接 mklink（跨盘）',
};

/** True when something already occupies `linkPath`. */
export function linkPathTaken(linkPath: string): boolean {
  return exists(linkPath);
}

/**
 * Ensure a directory exists. `mklink` does NOT create intermediate folders —
 * measured: linking into a missing `Mounts/` fails with "系统找不到指定的路径"
 * (the system cannot find the path specified), while the same command succeeds
 * once the folder is there. So every link has to make its own home first.
 *
 * `recursive` mirrors `mkdir -p`: existing is success, not an error.
 */
export function ensureDir(abs: string): { ok: boolean; error?: string } {
  if (isDirectory(abs)) return { ok: true };
  const fs = fsMod() as NodeFsLike & { mkdirSync?: (p: string, o?: unknown) => void };
  if (typeof fs.mkdirSync !== 'function') return { ok: true }; // injected fake
  try {
    fs.mkdirSync(abs, { recursive: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

/**
 * Expose `targetPath` inside the vault at `linkPath`.
 *
 * Chooses the link kind automatically: junction for a directory, hard link for a
 * file. Refuses rather than clobbering when the destination is occupied — a
 * silent overwrite here would risk a real note.
 */
export function createLink(
  targetPath: string,
  linkPath: string,
  opts?: { kind?: LinkKind },
): { ok: boolean; error?: string; kind?: LinkKind } {
  if (!exists(targetPath)) return { ok: false, error: '源路径不存在' };
  if (exists(linkPath)) return { ok: false, error: '目标位置已被占用' };
  // The parent must exist before mklink will run at all.
  const sep = linkPath.includes('\\') ? '\\' : '/';
  const parent = linkPath.slice(0, linkPath.lastIndexOf(sep)) || linkPath;
  const mk = ensureDir(parent);
  if (!mk.ok) return { ok: false, error: `无法创建目录 ${parent}：${mk.error}` };
  // 默认仍按目标自动选（= 原有「链接到库」行为）；「同步到库」显式传 kind，
  // 跨盘文件才能落到符号链接上。
  const kind = opts?.kind ?? linkKindFor(targetPath);
  const r = runMklink(kind, linkPath, targetPath);
  return r.ok ? { ok: true, kind } : r;
}

/**
 * Remove a link created by `createLink`.
 *
 * Directories: `rmdir` on a junction drops the reparse point only, never the
 * target's contents. Files: `del` drops the directory entry; because a hard
 * link shares its bytes with the original, the external file survives.
 */
/**
 * cmd.exe 在中文 Windows 上按 CP936/GBK 输出，而 `String(Buffer)` 默认按
 * UTF-8 解码 —— 用户实报「同步到库失败：」后面一整串 U+FFFD 菱形乱码就是
 * 这么来的。先按 UTF-8 试，发现替换字符再按 GBK 解一次。
 */
export function decodeCmdError(e: unknown): string {
  const err = (e ?? {}) as { stderr?: unknown; message?: string };
  const raw = err.stderr;
  if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    const utf8 = buf.toString('utf8');
    if (!utf8.includes('\uFFFD')) return utf8.trim().slice(0, 240);
    try {
      return new TextDecoder('gbk').decode(buf).trim().slice(0, 240);
    } catch {
      return utf8.trim().slice(0, 240);
    }
  }
  if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 240);
  return String(err.message ?? e ?? '未知错误').slice(0, 240);
}

/**
 * cmd.exe 会把路径里的 `/段` 当成开关：实测 `E:/HOME/...` 直接报
 * 「参数格式不正确 - "HOME"。」。所有进 cmd 的路径都先转成原生反斜杠。
 */
function nativeCmdPath(p: string): string {
  return p.replace(/\//g, '\\');
}

/** 用 `/d /s /c` + 显式引号跑一条 cmd 内置命令，路径含空格也不会被拆开。 */
function runCmdLine(cp: unknown, line: string, stdio: 'pipe' | 'ignore'): void {
  const exec = (cp as { execFileSync: (f: string, a: string[], o: object) => unknown }).execFileSync.bind(cp);
  exec('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { stdio, windowsVerbatimArguments: true });
}

export function removeLink(linkPath: string): { ok: boolean; error?: string } {
  if (!exists(linkPath)) return { ok: true };
  const cp = hooks.cp ?? nodeRequire('child_process');
  const isDir = isDirectory(linkPath);
  try {
    runCmdLine(cp, `${isDir ? 'rmdir' : 'del'} "${nativeCmdPath(linkPath)}"`, 'ignore');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: decodeCmdError(e) };
  }
}

/**
 * 「取消同步」前的形状检查：绝不能把库内一篇真笔记当成链接删掉。
 *
 * - lstat 的 isSymbolicLink 对 junction 和符号链接都为 true；
 * - 硬链接 lstat 看起来就是普通文件，靠 `nlink > 1` 认出来（NTFS 上另一个
 *   目录项还在）。部分 Windows/Node 构建对硬链接也报 1，此时只有带同步记录
 *   才认 —— 记录是我们自己建立链接时写的，不会凭空指向一篇真笔记。
 */
export function isSyncLinkPresent(linkPath: string, recorded: boolean): boolean {
  try {
    const fs = fsMod();
    const l = fs.lstatSync(linkPath);
    if (l.isSymbolicLink?.() === true) return true;
    if (l.isDirectory?.() === true) return false;
    const nlink = fs.statSync(linkPath).nlink;
    if (typeof nlink === 'number' && nlink > 1) return true;
    return recorded;
  } catch {
    return false;
  }
}

/**
 * 只删链接本身，不动源：目录联接走 `rmdir`（只摘重解析点），文件链接走
 * `del`。断链符号链接 existsSync 会是 false，所以这里一律用 lstat 判存在。
 */
export function removeSyncLink(linkPath: string, opts: { recorded: boolean }): FsOpResult {
  if (!isSyncLinkPresent(linkPath, opts.recorded)) {
    try {
      fsMod().lstatSync(linkPath);
    } catch {
      return { ok: true }; // 链接本来就没了
    }
    return { ok: false, error: '目标不是链接（可能是库内真实笔记），未删除' };
  }
  const cp = hooks.cp ?? nodeRequire('child_process');
  let dirLink = false;
  try {
    dirLink = fsMod().lstatSync(linkPath).isSymbolicLink?.() === true && isDirectory(linkPath);
  } catch {
    /* 断链按文件处理 */
  }
  try {
    runCmdLine(cp, `${dirLink ? 'rmdir' : 'del'} "${nativeCmdPath(linkPath)}"`, 'ignore');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: decodeCmdError(e) };
  }
}

function runMklink(kind: LinkKind, linkPath: string, targetPath: string): { ok: boolean; error?: string } {
  const cp = hooks.cp ?? nodeRequire('child_process');
  // /J junction、/H hard link、/D directory symlink；普通文件符号链接不带开关。
  const flags =
    kind === 'junction' ? ['/J'] : kind === 'hardlink' ? ['/H'] : isDirectory(targetPath) ? ['/D'] : [];
  const line = `mklink ${flags.join(' ')} "${nativeCmdPath(linkPath)}" "${nativeCmdPath(targetPath)}"`
    .replace(/\s+/g, ' ')
    .trim();
  try {
    runCmdLine(cp, line, 'pipe');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: decodeCmdError(e) };
  }
}

/**
 * The single VISIBLE folder inside the vault that holds every link mount.
 *
 * It must not be dot-prefixed. Measured: links under `.logseq-mounts/` are
 * completely unindexed by Obsidian — `vault.adapter` still reads them, so the
 * link looks fine on disk, but there is no index entry, no metadata cache and
 * no view, i.e. it behaves as if it did not exist. Under a normal folder name
 * the very same link is indexed and opens in the block editor.
 */
export const MOUNT_FOLDER = 'Mounts';

/** Absolute path of the folder that holds the links for one mount. */
export function linkRootFor(vaultBase: string, mountId: string): string {
  return joinMountPath(vaultBase, MOUNT_FOLDER, mountId);
}

/**
 * Where a single entry should be linked.
 *
 * A folder mount gets its own folder (`Mounts/<id>` → the target). A single
 * FILE is linked directly under `Mounts/`, named after the mount, because
 * hard-linking a file into a per-mount folder would work too but hides the
 * links from each other when several files are mounted one by one.
 */
export function linkTargetFor(vaultBase: string, _mountId: string, linkName: string): string {
  return joinMountPath(vaultBase, MOUNT_FOLDER, linkName);
}

/** Vault-relative path for a link, used to open it through Obsidian. */
export function linkVaultPath(linkName: string, rel = ''): string {
  return rel ? `${MOUNT_FOLDER}/${linkName}/${rel}` : `${MOUNT_FOLDER}/${linkName}`;
}

/** Make a name safe to use as a path segment. */
export function safeSegment(name: string): string {
  return name.replace(/[<>"|?*:\\/]+/g, '_').replace(/\s+/g, ' ').trim() || 'mount';
}

/**
 * The volume of a Windows path: `D:\x\y` and `D:/x/y` both yield `D:`.
 *
 * Needed because an NTFS hard link — the only way to give a FILE a real path
 * inside the vault — cannot cross volumes (measured: "系统无法将文件复制到不同
 * 的磁盘驱动器"). A directory junction has no such limit, so folders always
 * work and files sometimes cannot.
 */
export function volumeOf(abs: string): string {
  const m = /^([A-Za-z]:)[\\/]?/.exec(abs.trim());
  return m ? m[1] : '';
}

/** True when two paths sit on the same volume (unknown volumes count as same). */
export function sameVolume(a: string, b: string): boolean {
  const va = volumeOf(a).toLowerCase();
  const vb = volumeOf(b).toLowerCase();
  // An unrecognised path (a UNC share, a relative one) must not be reported as
  // cross-volume: the caller would skip a link that would actually have worked.
  if (!va || !vb) return true;
  return va === vb;
}