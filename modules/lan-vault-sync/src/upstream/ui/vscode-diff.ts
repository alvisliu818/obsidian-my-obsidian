/**
 * Opens two text versions in VS Code's diff editor from the desktop app.
 *
 * The history keeps the versions as real files (vault archive or the external
 * history folder), so VS Code can show exactly what the user sees here and
 * offers its own word-level diff, folding, and navigation.
 */
import { Platform } from "obsidian";

export type VSCodeDiffFailure =
  | "unsupported"
  | "missing"
  | "no-code"
  | "launch-failed";

export interface VSCodeDiffResult {
  ok: boolean;
  reason?: VSCodeDiffFailure;
  error?: string;
}

interface NodeFs {
  existsSync(path: string): boolean;
  mkdirSync(path: string, options?: { recursive?: boolean }): void;
  writeFileSync(path: string, data: string): void;
}

interface NodeOs {
  tmpdir(): string;
}

interface NodePath {
  join(...parts: string[]): string;
}

interface NodeProcess {
  platform: string;
  env: Record<string, string | undefined>;
}

interface ChildProcessLike {
  once(event: "spawn", cb: () => void): void;
  once(event: "error", cb: (error: Error) => void): void;
  unref(): void;
}

interface NodeChildProcess {
  execFileSync(
    command: string,
    args: string[],
    options: { encoding: "utf8"; windowsHide: boolean },
  ): string;
  spawn(
    command: string,
    args: string[],
    options: {
      detached?: boolean;
      stdio?: "ignore";
      shell?: boolean;
      windowsHide?: boolean;
    },
  ): ChildProcessLike;
}

function nodeRequire<T>(id: string): T | null {
  try {
    // Obsidian's desktop renderer has Node's require, but not in its typings.
    const req = eval("require") as (name: string) => unknown;
    return req(id) as T;
  } catch {
    return null;
  }
}

function findCodeCommand(
  platform: string,
  env: Record<string, string | undefined>,
  fs: NodeFs,
  path: NodePath,
  childProcess: NodeChildProcess,
): string | null {
  const override = env.VSCODE_CMD?.trim();
  if (override) return override;
  if (platform !== "win32") return "code";

  // The user may have installed VS Code on another drive; Windows records
  // the shell command target here.
  const windowsDir = env.WINDIR || env.SystemRoot || "C:\\Windows";
  const regExe = path.join(windowsDir, "System32", "reg.exe");
  const regCommand = fs.existsSync(regExe) ? regExe : "reg.exe";
  const appPathKeys = [
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe",
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Code.exe",
  ];
  for (const key of appPathKeys) {
    try {
      const output = childProcess.execFileSync(regCommand, ["query", key], {
        encoding: "utf8",
        windowsHide: true,
      });
      const match = output.match(/REG_SZ\s+(.+?)\s*$/m);
      const target = match?.[1]?.trim();
      if (target && fs.existsSync(target)) return target;
    } catch {
      // Not registered; try the usual install folders.
    }
  }

  const localAppData = env.LOCALAPPDATA;
  const programFiles = env.ProgramFiles;
  const programFilesX86 = env["ProgramFiles(x86)"];
  const candidates = [
    localAppData && path.join(localAppData, "Programs", "Microsoft VS Code", "bin", "code.cmd"),
    programFiles && path.join(programFiles, "Microsoft VS Code", "bin", "code.cmd"),
    programFilesX86 && path.join(programFilesX86, "Microsoft VS Code", "bin", "code.cmd"),
    localAppData &&
      path.join(localAppData, "Programs", "Microsoft VS Code Insiders", "bin", "code-insiders.cmd"),
  ].filter((candidate): candidate is string => !!candidate);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  // Installed elsewhere: let the shell look it up on PATH.
  return "code";
}

function ensureSide(filePath: string | null, fs: NodeFs): string | null {
  if (filePath && fs.existsSync(filePath)) return filePath;
  return null;
}

function emptySide(fs: NodeFs, os: NodeOs, path: NodePath): string {
  const dir = path.join(os.tmpdir(), "obsidian-lan-sync-diff");
  fs.mkdirSync(dir, { recursive: true });
  const empty = path.join(dir, "empty.txt");
  if (!fs.existsSync(empty)) fs.writeFileSync(empty, "");
  return empty;
}

/**
 * Show two in-memory text versions in VS Code. Used for a peer's copy,
 * which is not written into the vault just to be compared.
 */
export async function openTextDiffInVSCode(
  beforeText: string,
  afterText: string,
  fileName: string,
): Promise<VSCodeDiffResult> {
  if (!Platform.isDesktopApp) return { ok: false, reason: "unsupported" };
  const fs = nodeRequire<NodeFs>("fs");
  const os = nodeRequire<NodeOs>("os");
  const path = nodeRequire<NodePath>("path");
  if (!fs || !os || !path) return { ok: false, reason: "unsupported" };
  const dir = path.join(os.tmpdir(), "obsidian-lan-sync-diff", String(Date.now()));
  fs.mkdirSync(dir, { recursive: true });
  const dot = fileName.lastIndexOf(".");
  const ext = dot >= 0 ? fileName.slice(dot) : ".txt";
  const beforePath = path.join(dir, `peer${ext}`);
  const afterPath = path.join(dir, `local${ext}`);
  try {
    fs.writeFileSync(beforePath, beforeText);
    fs.writeFileSync(afterPath, afterText);
  } catch {
    return { ok: false, reason: "missing" };
  }
  return openDiffInVSCode(beforePath, afterPath);
}

/**
 * `beforePath`/`afterPath` are real local paths; a missing side is shown as an
 * empty file, as git does for an added or deleted file.
 */
export async function openDiffInVSCode(
  beforePath: string | null,
  afterPath: string | null,
): Promise<VSCodeDiffResult> {
  if (!Platform.isDesktopApp) return { ok: false, reason: "unsupported" };
  const proc = nodeRequire<NodeProcess>("process");
  const fs = nodeRequire<NodeFs>("fs");
  const os = nodeRequire<NodeOs>("os");
  const path = nodeRequire<NodePath>("path");
  const childProcess = nodeRequire<NodeChildProcess>("child_process");
  if (!proc || !fs || !os || !path || !childProcess) {
    return { ok: false, reason: "unsupported" };
  }

  const before = ensureSide(beforePath, fs);
  const after = ensureSide(afterPath, fs);
  if (!before && !after) return { ok: false, reason: "missing" };

  const oldFile = before ?? emptySide(fs, os, path);
  const newFile = after ?? emptySide(fs, os, path);
  const command = findCodeCommand(proc.platform, proc.env, fs, path, childProcess);
  if (!command) return { ok: false, reason: "no-code" };

  const isWindows = proc.platform === "win32";
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: VSCodeDiffResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      // A .exe can be spawned directly, so paths with spaces stay one
      // argument; a .cmd shim has to go through cmd.exe, quoted as a whole.
      const useCmdShim = isWindows && !/\.exe$/i.test(command);
      const child = useCmdShim
        ? childProcess.spawn(
            "cmd.exe",
            [
              "/d",
              "/s",
              "/c",
              `""${command}" --diff "${oldFile}" "${newFile}""`,
            ],
            { detached: true, stdio: "ignore", windowsHide: true },
          )
        : childProcess.spawn(command, ["--diff", oldFile, newFile], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          });
      child.once("spawn", () => {
        child.unref();
        done({ ok: true });
      });
      child.once("error", (error) => done({ ok: false, reason: "launch-failed", error: error.message }));
      // Some shells report no 'spawn' event before we stop waiting.
      setTimeout(() => done({ ok: true }), 800);
    } catch (error) {
      done({
        ok: false,
        reason: "launch-failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
