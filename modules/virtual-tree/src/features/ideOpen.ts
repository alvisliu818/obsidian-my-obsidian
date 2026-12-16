/**
 * Launch installed IDEs (VS Code / PyCharm) against an absolute path.
 *
 * Obsidian does not always inherit the shell PATH (same class of problem as
 * Git on Windows), so executables are resolved from environment overrides,
 * PATH entries, registry/common install roots instead of trusting bare
 * `code` / `pycharm` command names. Node builtins stay lazy so unit tests and
 * non-desktop imports never touch them.
 */

import { findVSCodeExecutable } from '../../../shared/vscodeDiff';

export type OpenInIdeResult = { ok: true } | { ok: false; error: string };

type NodePath = {
  join(...parts: string[]): string;
  dirname(p: string): string;
  delimiter: string;
};

type DirEntry = { name: string; isDirectory(): boolean };

type NodeFs = {
  existsSync(p: string): boolean;
  readdirSync(p: string, opts?: { withFileTypes?: boolean }): Array<string | DirEntry>;
};

type ChildProcess = {
  spawn(cmd: string, args: string[], opts: Record<string, unknown>): {
    once(event: string, cb: (arg?: unknown) => void): void;
    unref(): void;
  };
};

type NodeProcess = {
  platform?: string;
  env?: Record<string, string | undefined>;
};

type Requirer = (id: string) => unknown;

function nodeRequire<T>(id: string): T {
  const r = (globalThis as { require?: Requirer }).require;
  if (typeof r === 'function') return r(id) as T;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return eval('require')(id) as T;
}

function nodeProcess(): NodeProcess | null {
  const p = (globalThis as { process?: NodeProcess }).process;
  return p && typeof p === 'object' ? p : null;
}

function exists(fs: NodeFs, p: string): boolean {
  try {
    return !!p && fs.existsSync(p);
  } catch {
    return false;
  }
}

function compareVersions(a: string, b: string): number {
  const parse = (v: string) => (/^(\d+(?:\.\d+)*)$/.exec(v)?.[1] ?? '').split('.').map((n) => Number(n) || 0);
  const va = parse(a);
  const vb = parse(b);
  const len = Math.max(va.length, vb.length);
  for (let i = 0; i < len; i++) {
    const d = (va[i] ?? 0) - (vb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function versionOfPath(p: string): string {
  const explicit = /PyCharm[\s_-]*(?:Professional[\s_-]*)?(\d{4}(?:\.\d+)*)/i.exec(p)
    ?? /(?:PyCharm|pycharm)[^\\/]*?(\d{4}(?:\.\d+)*)/i.exec(p);
  if (explicit) return explicit[1];
  const generic = /(\d{4}\.\d+(?:\.\d+){0,2})/.exec(p);
  return generic ? generic[1] : '0';
}

/** True when a configured custom entry is actually the built-in VS Code / PyCharm item. */
export function isBuiltInEditorOpenWith(app: { id?: string; name?: string; command?: string }): boolean {
  const id = String(app.id ?? '').trim().toLowerCase();
  if (id === 'vscode' || id === 'vs-code' || id === 'pycharm') return true;
  const cmdRaw = String(app.command ?? '').trim().toLowerCase().replace(/\\/g, '/');
  const cmd = cmdRaw.slice(cmdRaw.lastIndexOf('/') + 1).replace(/^"|"$/g, '');
  if (/^(code|code-insiders)(\.(exe|cmd|bat|sh))?$/.test(cmd)) return true;
  if (/^pycharm(64|64-bit)?(\.(exe|cmd|bat|sh))?$/.test(cmd)) return true;
  const name = String(app.name ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (name === 'vscode' || name === 'pycharm' || name === 'pycharmprofessional' || name === 'pycharmcommunity') {
    return true;
  }
  return false;
}

/**
 * Locate a PyCharm launcher. Several versions can be installed side by side
 * (the user's machine has 2024.3 and 2026.3 on PATH), so all discovered
 * installs are ranked by version and the newest wins.
 */
export function findPyCharmExecutable(): string | null {
  const p = nodeProcess();
  if (!p?.platform) return null;
  let pathMod: NodePath;
  let fs: NodeFs;
  try {
    pathMod = nodeRequire<NodePath>('path');
    fs = nodeRequire<NodeFs>('fs');
  } catch {
    return null;
  }
  const env = p.env ?? {};
  const envEntries = (): Array<[string, string]> =>
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0);

  // 1) Explicit executable override wins unconditionally.
  for (const [key, value] of envEntries()) {
    if (!/^(pycharm_path|pycharm_exe|pycharm_bin)$/i.test(key)) continue;
    const raw = value.trim().replace(/^"|"$/g, '');
    if (/\.exe$/i.test(raw) && exists(fs, raw)) return raw;
    const candidates = [raw, pathMod.join(raw, 'bin')];
    for (const dir of candidates) {
      for (const exe of ['pycharm64.exe', 'pycharm.exe']) {
        const full = pathMod.join(dir, exe);
        if (exists(fs, full)) return full;
      }
    }
  }

  if (p.platform === 'win32') {
    const found: string[] = [];
    const exeNames = ['pycharm64.exe', 'pycharm.exe'];

    const pushDir = (dir: string) => {
      if (!dir) return;
      for (const name of exeNames) {
        const full = pathMod.join(dir, name);
        if (exists(fs, full)) found.push(full);
      }
    };

    /**
     * Check one candidate install folder (its root and bin/), then descend
     * into wrapper folders such as JetBrains Toolbox's
     * `pycharm/ch-0/<version>/bin/pycharm64.exe`. Stop at the first hit so
     * we never crawl the IDE's huge lib/plugins trees.
     */
    const scanInstallDir = (dir: string, depth: number): boolean => {
      for (const name of exeNames) {
        const rootExe = pathMod.join(dir, name);
        if (exists(fs, rootExe)) {
          found.push(rootExe);
          return true;
        }
      }
      const binDir = pathMod.join(dir, 'bin');
      for (const name of exeNames) {
        const binExe = pathMod.join(binDir, name);
        if (exists(fs, binExe)) {
          found.push(binExe);
          return true;
        }
      }
      if (depth <= 0) return false;
      let entries: Array<string | DirEntry>;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return false;
      }
      const dirs = entries.filter((e): e is DirEntry => typeof e !== 'string' && e.isDirectory());
      if (dirs.length > 80) return false;
      for (const entry of dirs) {
        if (/^(bin|lib|plugins|jbr|jre|resources|node_modules|build|dist)$/i.test(entry.name)) continue;
        if (scanInstallDir(pathMod.join(dir, entry.name), depth - 1)) return true;
      }
      return false;
    };

    const scanRoot = (root: string) => {
      if (!exists(fs, root)) return;
      let entries: Array<string | DirEntry>;
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (typeof entry === 'string' || !entry.isDirectory()) continue;
        if (!/pycharm/i.test(entry.name)) continue;
        scanInstallDir(pathMod.join(root, entry.name), 3);
      }
    };

    const addEnvDir = (rawValue: string) => {
      const raw = rawValue.trim().replace(/^"|"$/g, '');
      if (!raw) return;
      pushDir(raw);
      pushDir(pathMod.join(raw, 'bin'));
      scanRoot(raw);
    };

    // 2) Installer-set env vars (PyCharm / PYCHARM_HOME / ...).
    for (const [key, value] of envEntries()) {
      if (/^(pycharm|pycharm_home|pycharm_home_path|pycharm_install)$/i.test(key)) addEnvDir(value);
    }

    // 3) PATH entries and shared installation roots.
    const pathEnv = env.PATH ?? env.Path ?? '';
    const roots: string[] = [];
    for (const dir of pathEnv.split(';')) {
      const trimmed = dir.trim().replace(/^"|"$/g, '');
      if (!trimmed) continue;
      pushDir(trimmed);
    }
    const local = env.LOCALAPPDATA ?? env.LocalAppData ?? '';
    const pf = env.ProgramFiles ?? env.PROGRAMFILES ?? '';
    const pf86 = env['ProgramFiles(x86)'] ?? '';
    if (local) {
      roots.push(
        pathMod.join(local, 'Programs'),
        pathMod.join(local, 'JetBrains'),
        pathMod.join(local, 'JetBrains', 'Toolbox', 'apps'),
      );
    }
    if (pf) roots.push(pathMod.join(pf, 'JetBrains'));
    if (pf86) roots.push(pathMod.join(pf86, 'JetBrains'));

    const drives = new Set<string>();
    if (env.SystemDrive) drives.add(env.SystemDrive.replace(/[\\/]+$/, ''));
    for (const dir of pathEnv.split(';')) {
      const m = /^([A-Za-z]:)[\\/]/.exec(dir.trim());
      if (m) drives.add(m[1]);
    }
    for (const drive of ['C:', 'D:', 'E:']) {
      if (exists(fs, `${drive}\\`)) drives.add(drive);
    }
    for (const drive of drives) {
      roots.push(drive + '\\');
      for (const sub of ['programs', 'Programs', 'JetBrains', 'Apps', 'apps']) {
        roots.push(pathMod.join(drive + '\\', sub));
      }
    }
    for (const root of roots) scanRoot(root);

    const unique = [...new Set(found.map((x) => x.replace(/\//g, '\\')))];
    if (!unique.length) return null;
    unique.sort((a, b) => {
      const byVersion = compareVersions(versionOfPath(b), versionOfPath(a));
      if (byVersion !== 0) return byVersion;
      const score = (x: string) => (/pycharm64\.exe$/i.test(x) ? 2 : 1);
      const byExe = score(b) - score(a);
      if (byExe !== 0) return byExe;
      return b.localeCompare(a);
    });
    return unique[0];
  }

  // macOS / Linux: check common app bundle / package paths, then PATH.
  const home = env.HOME ?? '';
  const candidates = [
    '/Applications/PyCharm.app/Contents/MacOS/pycharm',
    '/Applications/PyCharm Professional.app/Contents/MacOS/pycharm',
    '/Applications/PyCharm Community.app/Contents/MacOS/pycharm',
    '/Applications/PyCharm CE.app/Contents/MacOS/pycharm',
    '/Applications/PyCharm.app/Contents/MacOS/idea',
    home ? pathMod.join(home, 'Applications', 'PyCharm.app', 'Contents', 'MacOS', 'pycharm') : '',
    '/usr/bin/pycharm',
    '/usr/bin/pycharm-professional',
    '/usr/bin/pycharm-community',
    '/snap/bin/pycharm',
    '/snap/bin/pycharm-professional',
    '/snap/bin/pycharm-community',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (exists(fs, candidate)) return candidate;
  }
  const pathEnv = env.PATH ?? '';
  for (const dir of pathEnv.split(pathMod.delimiter)) {
    if (!dir) continue;
    for (const name of ['pycharm', 'pycharm.sh', 'charm']) {
      const full = pathMod.join(dir, name);
      if (exists(fs, full)) return full;
    }
  }
  return null;
}

function spawnDetached(exe: string, args: string[], label: string): Promise<OpenInIdeResult> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: OpenInIdeResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const cp = nodeRequire<ChildProcess>('child_process');
      const isBatch = /\.(cmd|bat)$/i.test(exe);
      const opts = { detached: true, stdio: 'ignore', windowsHide: true };
      const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
      const commandLine = `${quote(exe)} ${args.map(quote).join(' ')}`;
      const child = isBatch
        ? cp.spawn(commandLine, [], { ...opts, shell: true })
        : cp.spawn(exe, args, opts);
      child.once('spawn', () => {
        try {
          child.unref();
        } catch {
          // ignore
        }
        done({ ok: true });
      });
      child.once('error', (err: unknown) => {
        const msg = String((err as { message?: string })?.message ?? err);
        done({ ok: false, error: `无法启动 ${label}：${msg}` });
      });
    } catch (e) {
      done({ ok: false, error: `无法启动 ${label}：${String((e as { message?: string })?.message ?? e)}` });
    }
  });
}

/** Open a file or directory with VS Code. */
export async function openInVSCodeAt(abs: string): Promise<OpenInIdeResult> {
  if (!abs) return { ok: false, error: '无法确定文件在磁盘上的绝对路径。' };
  const exe = findVSCodeExecutable();
  if (!exe) return { ok: false, error: '未找到 VSCode，请确认已安装 Visual Studio Code。' };
  return spawnDetached(exe, [abs], 'VSCode');
}

/** Open a file or directory as a project in PyCharm. */
export async function openInPyCharmAt(abs: string): Promise<OpenInIdeResult> {
  if (!abs) return { ok: false, error: '无法确定文件在磁盘上的绝对路径。' };
  const exe = findPyCharmExecutable();
  if (!exe) return { ok: false, error: '未找到 PyCharm，请确认已安装 JetBrains PyCharm。' };
  return spawnDetached(exe, [abs], 'PyCharm');
}