/**
 * Open a side-by-side diff in VS Code from desktop Obsidian.
 *
 * Node and Electron are loaded lazily through `require` (same pattern as
 * virtual-tree/openWith.ts): this module is imported by plugin code that also
 * exists on mobile/tests, where Node builtins are unavailable.
 */

type Requirer = (id: string) => unknown;

type NodeProcess = {
  platform?: string;
  env?: Record<string, string | undefined>;
  versions?: { node?: string };
};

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

/** Whether this runtime can launch desktop apps (Node/Electron main-world). */
export function canOpenExternalDiff(): boolean {
  const p = nodeProcess();
  return !!p?.versions?.node && !!p.platform;
}

function fsExists(fs: { existsSync(p: string): boolean }, p: string): boolean {
  if (!p) return false;
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/** Strip characters that are invalid in Windows/macOS/Linux file segments. */
function safeSegment(name: string, fallback: string): string {
  const cleaned = String(name ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function safeFileName(name: string): string {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = safeSegment(base, '');
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'file.txt';
}

function parseRegDefaultPath(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const m = /\bREG_(?:EXPAND_)?SZ\s+(.+)$/.exec(line);
    if (!m) continue;
    const value = m[1].trim().replace(/^"(.*)"$/, '$1').trim();
    if (value) return value;
  }
  return null;
}

/** Resolve `...\bin\code.cmd` (or `code.exe`) to the GUI executable that accepts --diff. */
function resolveCodeCmd(path: { dirname(p: string): string; join(...p: string[]): string }, cmdPath: string): string | null {
  const fs = nodeRequire<{ existsSync(p: string): boolean }>('fs');
  if (/\.exe$/i.test(cmdPath) && fsExists(fs, cmdPath)) return cmdPath;
  if (/\.(cmd|bat)$/i.test(cmdPath)) {
    const binDir = path.dirname(cmdPath);
    const candidates = [
      path.join(binDir, 'Code.exe'),
      path.join(path.dirname(binDir), 'Code.exe'),
      path.join(path.dirname(binDir), 'Code'),
    ];
    for (const c of candidates) if (fsExists(fs, c)) return c;
  }
  return null;
}

/**
 * Locate the VS Code executable. The Obsidian process can have a stripped
 * PATH on Windows (same problem as Git), so common install locations, the
 * App Paths registry key and PATH entries are all checked.
 */
export function findVSCodeExecutable(): string | null {
  const p = nodeProcess();
  if (!p?.platform) return null;
  const env = p.env ?? {};
  let pathMod: { dirname(p: string): string; join(...p: string[]): string; delimiter: string };
  let fs: { existsSync(p: string): boolean };
  try {
    pathMod = nodeRequire('path');
    fs = nodeRequire('fs');
  } catch {
    return null;
  }

  if (p.platform === 'win32') {
    const override = env.VSCODE_CMD?.trim();
    if (override) {
      const exe = resolveCodeCmd(pathMod, override) ?? (fsExists(fs, override) ? override : null);
      if (exe) return exe;
    }
    const envDir = env.LOCALAPPDATA ?? env.LocalAppData ?? '';
    const pf = env.ProgramFiles ?? env.PROGRAMFILES ?? '';
    const pf86 = env['ProgramFiles(x86)'] ?? '';
    const candidates: string[] = [];
    const addCmd = (cmd: string | undefined | null) => {
      if (!cmd) return;
      const exe = resolveCodeCmd(pathMod, cmd);
      if (exe) candidates.push(exe);
    };

    // 1) App Paths registered by the VS Code installer.
    try {
      const cp = nodeRequire<{ execFileSync(cmd: string, args: string[], opts: unknown): string }>('child_process');
      const systemRoot = env.SystemRoot ?? env.WINDIR ?? 'C:\\Windows';
      const regExe = pathMod.join(systemRoot, 'System32', 'reg.exe');
      const regCmd = fsExists(fs, regExe) ? regExe : 'reg';
      const keys = [
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe',
        'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe',
        'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe',
      ];
      for (const key of keys) {
        try {
          const out = String(cp.execFileSync(regCmd, ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true, timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }));
          const found = parseRegDefaultPath(out);
          if (found) addCmd(found);
        } catch {
          // key missing
        }
      }
    } catch {
      // reg unavailable
    }

    // 2) Standard installer locations.
    if (envDir) {
      addCmd(pathMod.join(envDir, 'Programs', 'Microsoft VS Code', 'Code.exe'));
      addCmd(pathMod.join(envDir, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'));
    }
    if (pf) addCmd(pathMod.join(pf, 'Microsoft VS Code', 'Code.exe'));
    if (pf86) addCmd(pathMod.join(pf86, 'Microsoft VS Code', 'Code.exe'));

    // 3) PATH entries (where `code` is on the user's shell PATH).
    const pathEnv = env.PATH ?? env.Path ?? '';
    for (const dir of pathEnv.split(';')) {
      if (!dir.trim()) continue;
      addCmd(pathMod.join(dir.trim(), 'code.cmd'));
      addCmd(pathMod.join(dir.trim(), 'code.exe'));
      addCmd(pathMod.join(dir.trim(), 'Code.exe'));
    }

    // 4) Last resort: common install roots on every present drive (covers
    // custom locations such as D:\programs\Microsoft VS Code without PATH).
    const drives = new Set<string>();
    if (env.SystemDrive) drives.add(env.SystemDrive.replace(/[\\/]+$/, ''));
    for (const d of ['C:', 'D:', 'E:']) {
      if (fsExists(fs, `${d}\\`)) drives.add(d);
    }
    for (const drive of drives) {
      for (const sub of ['', 'Program Files', 'Program Files (x86)', 'Programs', 'programs', 'Apps', 'apps']) {
        const base = sub ? pathMod.join(drive + '\\', sub) : drive + '\\';
        for (const folder of ['Microsoft VS Code', 'VS Code', 'VSCode']) {
          addCmd(pathMod.join(base, folder, 'Code.exe'));
          addCmd(pathMod.join(base, folder, 'bin', 'code.cmd'));
        }
      }
    }

    for (const c of candidates) if (fsExists(fs, c)) return c;
    return null;
  }

  // macOS / Linux: resolve common code CLI paths, then fall back to PATH lookup.
  const candidates: string[] = [];
  if (p.platform === 'darwin') {
    candidates.push(
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      '/usr/local/bin/code',
      '/opt/homebrew/bin/code',
    );
  } else {
    candidates.push('/usr/bin/code', '/usr/local/bin/code', '/snap/bin/code');
  }
  for (const c of candidates) if (fsExists(fs, c)) return c;
  return 'code';
}

function spawnDetached(exe: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const cp = nodeRequire<{
        spawn(cmd: string, args: string[], opts: unknown): {
          once(ev: string, cb: (...a: unknown[]) => void): void;
          unref(): void;
        };
      }>('child_process');
      const isBatch = /\.(cmd|bat)$/i.test(exe);
      const opts = { detached: true, stdio: 'ignore', windowsHide: true };
      const commandLine = `"${exe}" ${args.map((a) => `"${a.replace(/"/g, '""')}"`).join(' ')}`;
      const child = isBatch
        ? cp.spawn(commandLine, [], { ...opts, shell: true })
        : cp.spawn(exe, args, opts);
      child.once('error', (err: unknown) => {
        const msg = String((err as { message?: string })?.message ?? err);
        reject(new Error(`无法启动 VS Code（${exe}）：${msg}`));
      });
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    } catch (e) {
      reject(new Error(`无法启动 VS Code：${String((e as { message?: string })?.message ?? e)}`));
    }
  });
}

/** Open two existing files side-by-side in VS Code. */
export async function openVSCodeDiff(leftPath: string, rightPath: string): Promise<void> {
  if (!canOpenExternalDiff()) {
    throw new Error('当前环境不支持调用 VS Code（仅桌面端可用）。');
  }
  const exe = findVSCodeExecutable();
  if (!exe) throw new Error('未找到 VS Code，请确认已安装 Visual Studio Code。');
  await spawnDetached(exe, ['--reuse-window', '--diff', leftPath, rightPath]);
}

/**
 * Write two in-memory texts to temporary files and open their diff in VS Code.
 * Files stay in the OS temp directory so VS Code can keep reading them after
 * the launch call returns; old temp folders are pruned opportunistically.
 */
export async function openContentDiffInVSCode(opts: {
  fileName: string;
  leftContent: string;
  rightContent: string;
  leftLabel?: string;
  rightLabel?: string;
}): Promise<void> {
  if (!canOpenExternalDiff()) {
    throw new Error('当前环境不支持调用 VS Code（仅桌面端可用）。');
  }
  const fs = nodeRequire<{
    mkdirSync(p: string, opts: { recursive: boolean }): void;
    writeFileSync(p: string, data: string, enc: 'utf8'): void;
    readdirSync(p: string): string[];
    statSync(p: string): { mtimeMs: number };
    rmSync(p: string, opts: { recursive: boolean; force: boolean }): void;
    existsSync(p: string): boolean;
  }>('fs');
  const path = nodeRequire<{ join(...p: string[]): string }>('path');
  const os = nodeRequire<{ tmpdir(): string }>('os');

  const root = path.join(os.tmpdir(), 'obsidian-vscode-diff');
  // Prune week-old temp folders from earlier comparisons.
  try {
    if (fs.existsSync(root)) {
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
      for (const entry of fs.readdirSync(root)) {
        const full = path.join(root, entry);
        try {
          if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
        } catch {
          // ignore locked/deleted entry
        }
      }
    }
  } catch {
    // cleanup is best-effort
  }

  const leaf = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const leftDir = path.join(root, leaf, safeSegment(opts.leftLabel ?? 'old', 'old'));
  const rightDir = path.join(root, leaf, safeSegment(opts.rightLabel ?? 'new', 'new'));
  const fileName = safeFileName(opts.fileName);
  const leftPath = path.join(leftDir, fileName);
  const rightPath = path.join(rightDir, fileName);
  fs.mkdirSync(leftDir, { recursive: true });
  fs.mkdirSync(rightDir, { recursive: true });
  fs.writeFileSync(leftPath, opts.leftContent ?? '', 'utf8');
  fs.writeFileSync(rightPath, opts.rightContent ?? '', 'utf8');
  await openVSCodeDiff(leftPath, rightPath);
}