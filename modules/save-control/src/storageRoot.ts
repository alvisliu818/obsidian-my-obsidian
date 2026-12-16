import {
	HOME_RUNTIME_ROOT,
	endsWithVaultRuntimeFolder,
	isLegacyPerVaultRuntimePath,
	vaultRuntimeFolder,
	vaultRuntimeName,
} from "../../shared/vaultRuntime";

/** 版本存储目录名（每个库在外置根下的固定子目录）。 */
export const SAVE_CONTROL_STORAGE_FOLDER = "save-control-versions";

/** 旧版共享默认位置：E:\HOME\Runtime\save-control-versions（迁移源，不再写入）。 */
export const DEFAULT_VERSION_ROOT = `${HOME_RUNTIME_ROOT}/${SAVE_CONTROL_STORAGE_FOLDER}`;

function norm(p: string): string {
	return String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

function isAbsoluteDesktopPath(p: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/");
}

/** 当前库的默认版本根：<总设置库外根>/<库名>/save-control-versions。 */
export function defaultVersionRoot(vaultBase: string, vaultName?: string): string {
	return vaultRuntimeFolder(SAVE_CONTROL_STORAGE_FOLDER, vaultBase, vaultName);
}

/**
 * 解析版本存储根目录（绝对路径）。
 *
 * 桌面端：
 * - 留空 = 跟随插件总设置「库外存储根目录」（默认 E:/HOME/Runtime）下的
 *   <库名>/save-control-versions；
 * - 绝对路径（如 E:/HOME/Runtime/ 或 D:/snapshots）= 覆盖用的库外存储根，
 *   实际存到 <配置路径>/<库名>/save-control-versions（不同库互相隔离）；
 * - 若配置的已经是 <任意根>/<库名>/save-control-versions 形式（旧版自动写入
 *   的默认路径），也重新归到当前库外根，避免重复嵌套；
 * - 相对路径相对库根解析（库内私有存储）。
 * 移动端仅支持相对路径（库内），绝对路径按默认库内目录处理。
 */
export function resolveVersionRoot(opts: {
	/** 设置里的 versionStorageFolder：空 = 跟随总设置；绝对路径 = 库外存储根。 */
	configured: string;
	/** 库根（vault.adapter.basePath），相对路径、库名兜底要用。 */
	vaultBase: string;
	/** 库名（vault.getName()），缺省从 vaultBase 末段推断。 */
	vaultName?: string;
}): string {
	const configured = String(opts.configured ?? "").trim();
	const base = norm(opts.vaultBase);
	if (configured) {
		if (isAbsoluteDesktopPath(configured)) {
			const root = norm(configured);
			if (isLegacyPerVaultRuntimePath(configured, SAVE_CONTROL_STORAGE_FOLDER, base, opts.vaultName)) {
				return defaultVersionRoot(base, opts.vaultName);
			}
			// 已带 <库名>/save-control-versions 的路径按最终目录原样使用，避免重复嵌套。
			if (endsWithVaultRuntimeFolder(configured, SAVE_CONTROL_STORAGE_FOLDER, base, opts.vaultName)) {
				return root;
			}
			const name = vaultRuntimeName(base || root, opts.vaultName);
			return `${root}/${name}/${SAVE_CONTROL_STORAGE_FOLDER}`;
		}
		const rel = configured.replace(/^[\\/]+/, "");
		return base ? `${base}/${rel}` : rel;
	}
	return defaultVersionRoot(base, opts.vaultName);
}