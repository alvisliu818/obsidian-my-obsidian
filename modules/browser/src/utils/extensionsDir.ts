import { HOME_RUNTIME_ROOT, vaultRuntimeRoot } from "../../../shared/vaultRuntime";

/** 旧版共享扩展目录（所有库混用，已迁移到 Runtime/<库名>/extensions）。 */
export const LEGACY_SHARED_EXTENSIONS_DIR = `${HOME_RUNTIME_ROOT}/extensions`;

function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** 当前库的库外扩展目录：E:/HOME/Runtime/<库名>/extensions。 */
export function vaultExtensionsDir(vaultBase: string, vaultName?: string): string {
  const base = String(vaultBase ?? "").replace(/[\\/]+$/, "");
  if (!base) return "";
  return `${vaultRuntimeRoot(base, vaultName)}/extensions`;
}

/**
 * 把扩展目录设置升级到按库隔离布局：
 * - 旧共享路径 E:/HOME/Runtime/extensions → E:/HOME/Runtime/<库名>/extensions；
 * - 留空但按库目录已有历史数据（旧数据已搬过去）→ 自动接上，避免回落库内空目录。
 */
export function migrateExtensionsDirSetting(
  current: string,
  vaultBase: string,
  vaultName?: string,
  opts: { existsSync?: (p: string) => boolean } = {},
): string {
  const target = vaultExtensionsDir(vaultBase, vaultName);
  if (!target) return current;
  const raw = String(current ?? "").trim();
  if (raw) {
    return normPath(raw) === normPath(LEGACY_SHARED_EXTENSIONS_DIR) ? target : current;
  }
  if (opts.existsSync?.(target)) return target;
  return current;
}