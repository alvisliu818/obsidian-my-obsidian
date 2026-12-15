/**
 * Path and rule helpers for LAN sync.
 *
 * Every path crossing the wire is a vault-relative POSIX path (no leading
 * slash). The server converts it to an OS path only after `safeJoin` has
 * proved it stays under the configured share root.
 */

const INTERNAL_SEGMENTS = new Set([".obsidian", ".git", ".trash", "_trash", "node_modules"]);
const INTERNAL_PREFIXES = [".lansync-part-", ".lansync-upload-"];

export function normalizeVaultRel(value: string): string {
  const raw = String(value ?? "").replace(/\\/g, "/");
  const parts: string[] = [];
  for (const segment of raw.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") throw new Error("路径不能包含 ..");
    parts.push(segment);
  }
  return parts.join("/");
}

export function normalizeRoot(value: string): string {
  return normalizeVaultRel(value);
}

export function isPathInsideRoot(rel: string, root: string): boolean {
  if (!root) return true;
  return rel === root || rel.startsWith(`${root}/`);
}

export function relativeToRoot(rel: string, root: string): string {
  if (!root) return rel;
  if (rel === root) return "";
  if (!rel.startsWith(`${root}/`)) return "";
  return rel.slice(root.length + 1);
}

export function isInternalRel(rel: string): boolean {
  const normalized = rel.replace(/\\/g, "/");
  if (INTERNAL_PREFIXES.some((prefix) => normalized.includes(prefix))) return true;
  return normalized.split("/").some((segment) => INTERNAL_SEGMENTS.has(segment));
}

export function isAllowedByRules(
  rel: string,
  includeRules: string,
  excludeRules: string,
): boolean {
  const normalized = rel.replace(/\\/g, "/");
  if (isInternalRel(normalized)) return false;
  for (const regex of compileRules(excludeRules)) {
    if (regex.test(normalized)) return false;
  }
  const includes = compileRules(includeRules);
  if (includes.length === 0) return true;
  return includes.some((regex) => regex.test(normalized));
}

export function compileRules(text: string): RegExp[] {
  const out: RegExp[] = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const pattern = line.trim();
    if (!pattern) continue;
    try {
      out.push(new RegExp(pattern));
    } catch {
      // An invalid line is ignored here; the task editor validates on save.
    }
  }
  return out;
}

export function validateRules(text: string): string | null {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const pattern = line.trim();
    if (!pattern) continue;
    try {
      new RegExp(pattern);
    } catch (error) {
      return `${pattern}: ${(error as Error)?.message ?? String(error)}`;
    }
  }
  return null;
}

export function parentRel(rel: string): string {
  const index = rel.lastIndexOf("/");
  return index < 0 ? "" : rel.slice(0, index);
}

export function baseName(rel: string): string {
  const index = rel.lastIndexOf("/");
  return index < 0 ? rel : rel.slice(index + 1);
}

export function stripExtension(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, ext: "" };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

export function conflictCopyPath(
  rel: string,
  mtimeMs: number,
  exists: (candidate: string) => boolean,
  label = "",
): string {
  const dir = parentRel(rel);
  const { stem, ext } = stripExtension(baseName(rel));
  const date = new Date(Number.isFinite(mtimeMs) && mtimeMs > 0 ? mtimeMs : Date.now());
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}${pad(date.getMinutes())}`;
  const cleanLabel = label.replace(/[\\/:*?"<>|]/g, "").trim();
  // A labelled copy keeps the familiar name and puts the side before the
  // extension: `note_对端.md`. Old callers without a label keep the previous
  // parenthesised form.
  const base = cleanLabel ? `${stem}_${cleanLabel}` : `${stem}（冲突副本 ${stamp}`;
  for (let index = 0; index < 50; index++) {
    const suffix = index === 0 ? "" : ` ${index + 1}`;
    const candidate = cleanLabel
      ? `${dir ? `${dir}/` : ""}${base}${suffix}${ext}`
      : `${dir ? `${dir}/` : ""}${base}${suffix}）${ext}`;
    if (!exists(candidate)) return candidate;
  }
  return cleanLabel
    ? `${dir ? `${dir}/` : ""}${base} ${Date.now().toString(36)}${ext}`
    : `${dir ? `${dir}/` : ""}${base} ${Date.now().toString(36)}）${ext}`;
}

export function changedSince(
  meta: { size: number; mtimeMs: number },
  baseline: { size: number; mtimeMs: number },
): boolean {
  if (meta.size !== baseline.size) return true;
  // Filesystem timestamp precision varies (FAT/Android); two seconds absorbs
  // rounding without hiding a real edit.
  return Math.abs(meta.mtimeMs - baseline.mtimeMs) > 2000;
}
