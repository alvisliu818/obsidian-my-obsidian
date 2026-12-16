/**
 * Per-vault runtime data directories outside the vault.
 *
 * All modules that keep state outside the vault derive their default location
 * from one configurable storage root (host setting `externalStorageRoot`,
 * default E:/HOME/Runtime):
 *
 *   <root>/<vault name>/<module folder>
 *
 * e.g. E:/HOME/Runtime/BaiduSyncdisk/save-control-versions. Different vaults
 * always get their own folder named after the vault, and every module shares
 * the same root so it only has to be configured once in the plugin's global
 * settings. Modules allowing their own external root treat an absolute path
 * the same way: <configured root>/<vault name>/<module folder>.
 */

export const HOME_RUNTIME_ROOT = "E:/HOME/Runtime";

let configuredExternalStorageRoot = "";

function normalizeRoot(raw: string): string {
  const value = String(raw ?? "").trim().replace(/\\/g, "/");
  if (!value) return "";
  // Only absolute desktop roots make sense here; anything else falls back to
  // the default so a half-typed value can never scatter data into cwd.
  const absolute = /^[A-Za-z]:\//.test(value) || value.startsWith("/");
  if (!absolute) return "";
  return value.replace(/\/+$/, "") || "/";
}

/** Update the host-level external storage root (empty = default E:/HOME/Runtime). */
export function setExternalStorageRoot(raw?: string): void {
  configuredExternalStorageRoot = normalizeRoot(raw ?? "");
}

/** Effective external storage root (forward slashes, no trailing slash). */
export function getExternalStorageRoot(): string {
  return configuredExternalStorageRoot || HOME_RUNTIME_ROOT;
}

/** A safe single path segment for the vault folder name. */
export function vaultRuntimeName(vaultBase: string, vaultName?: string): string {
  const trimmedBase = String(vaultBase ?? "").replace(/[\\/]+$/, "");
  const parts = trimmedBase.split(/[\\/]/);
  const raw = String(vaultName ?? "").trim() || parts[parts.length - 1] || "vault";
  const safe = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/g, "");
  return safe || "vault";
}

/** <external root>/<vault name> (forward slashes, no trailing slash). */
export function vaultRuntimeRoot(vaultBase: string, vaultName?: string): string {
  return `${getExternalStorageRoot()}/${vaultRuntimeName(vaultBase, vaultName)}`;
}

/** <external root>/<vault name>/<folder>. */
export function vaultRuntimeFolder(
  folder: string,
  vaultBase: string,
  vaultName?: string,
): string {
  const clean = String(folder ?? "").replace(/^[\\/]+|[\\/]+$/g, "");
  return clean ? `${vaultRuntimeRoot(vaultBase, vaultName)}/${clean}` : vaultRuntimeRoot(vaultBase, vaultName);
}

/** Normalize a path for case-insensitive/slash-insensitive comparisons. */
export function normalizeRuntimePath(p: string): string {
  return String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * Does `raw` point at a previous default location under the built-in runtime
 * root for this vault? Used to upgrade old per-vault settings to the current
 * configurable root instead of freezing them at E:/HOME/Runtime.
 */
export function isLegacyPerVaultRuntimePath(
  raw: string,
  folder: string,
  vaultBase: string,
  vaultName?: string,
): boolean {
  const clean = String(folder ?? "").replace(/^[\\/]+|[\\/]+$/g, "");
  const legacy = `${HOME_RUNTIME_ROOT}/${vaultRuntimeName(vaultBase, vaultName)}/${clean}`;
  return normalizeRuntimePath(raw) === normalizeRuntimePath(legacy);
}

/** Is this a path ending with /<vault name>/<folder> (an auto-generated per-vault default)? */
export function endsWithVaultRuntimeFolder(
  raw: string,
  folder: string,
  vaultBase: string,
  vaultName?: string,
): boolean {
  const clean = String(folder ?? "").replace(/^[\\/]+|[\\/]+$/g, "");
  const suffix = `/${vaultRuntimeName(vaultBase, vaultName)}/${clean}`.toLowerCase();
  return normalizeRuntimePath(raw).endsWith(suffix);
}

export function isAbsoluteRuntimePath(p: string): boolean {
  const raw = String(p ?? "").trim();
  return /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith("/") || raw.startsWith("\\\\");
}