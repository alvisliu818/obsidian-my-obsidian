/**
 * Per-vault runtime data directories outside the vault.
 *
 * The machine-local runtime root keeps each vault in its own subfolder named
 * after the vault (for example E:/HOME/Runtime/BaiduSyncdisk). Modules that
 * keep state outside the vault must use this helper so different vaults never
 * share or overwrite each other's files.
 */

export const HOME_RUNTIME_ROOT = "E:/HOME/Runtime";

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

/** E:/HOME/Runtime/<vault name> (forward slashes, no trailing slash). */
export function vaultRuntimeRoot(vaultBase: string, vaultName?: string): string {
  return `${HOME_RUNTIME_ROOT}/${vaultRuntimeName(vaultBase, vaultName)}`;
}