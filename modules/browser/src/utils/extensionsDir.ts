import {
	HOME_RUNTIME_ROOT,
	endsWithVaultRuntimeFolder,
	isAbsoluteRuntimePath,
	isLegacyPerVaultRuntimePath,
	normalizeRuntimePath,
	vaultRuntimeFolder,
	vaultRuntimeName,
} from "../../../shared/vaultRuntime";

export const EXTENSIONS_FOLDER = "extensions";

/** 旧版共享扩展目录（所有库混用，已迁移到 <根>/<库名>/extensions）。 */
export const LEGACY_SHARED_EXTENSIONS_DIR = `${HOME_RUNTIME_ROOT}/${EXTENSIONS_FOLDER}`;

/** 当前库的库外扩展目录：<总设置库外根>/<库名>/extensions。 */
export function vaultExtensionsDir(vaultBase: string, vaultName?: string): string {
	const base = String(vaultBase ?? "").replace(/[\\/]+$/, "");
	if (!base) return "";
	return vaultRuntimeFolder(EXTENSIONS_FOLDER, base, vaultName);
}

function isLegacyAutoPath(raw: string, vaultBase: string, vaultName?: string): boolean {
	const norm = normalizeRuntimePath(raw);
	if (!norm) return false;
	return (
		norm === normalizeRuntimePath(LEGACY_SHARED_EXTENSIONS_DIR) ||
		isLegacyPerVaultRuntimePath(raw, EXTENSIONS_FOLDER, vaultBase, vaultName)
	);
}

/**
 * 解析扩展数据目录设置：
 * - 留空 = 跟随插件总设置「库外存储根目录」下的 <库名>/extensions；
 * - 绝对路径 = 覆盖用的库外存储根，实际落到 <配置路径>/<库名>/extensions；
 *   若已经是 <任意根>/<库名>/extensions 形式（旧版自动写入的默认路径），
 *   重新归到当前总库外根，避免重复嵌套；
 * - 相对路径 = 库内相对目录（相对库根）。
 */
export function resolveExtensionsDir(configured: string | undefined, vaultBase: string, vaultName?: string): string {
	const base = String(vaultBase ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
	const target = vaultExtensionsDir(base, vaultName);
	const raw = String(configured ?? "").trim();
	if (!raw) return target;
	if (isLegacyAutoPath(raw, base, vaultName)) return target;
	if (isAbsoluteRuntimePath(raw)) {
		if (!target) return "";
		const root = raw.replace(/\\/g, "/").replace(/\/+$/, "");
		if (endsWithVaultRuntimeFolder(root, EXTENSIONS_FOLDER, base, vaultName)) return root;
		return `${root}/${vaultRuntimeName(base, vaultName)}/${EXTENSIONS_FOLDER}`;
	}
	const rel = raw.replace(/^[\\/]+/, "");
	return base ? `${base}/${rel}` : rel;
}

/**
 * 把扩展目录设置升级到当前总库外根布局：
 * - 旧共享路径 <默认根>/extensions → 清空设置，改跟随总设置库外根；
 * - 旧版按库自动路径 <默认根>/<库名>/extensions → 同样清空，避免冻结在旧根；
 * - 留空保持留空（默认始终解析到 <总库外根>/<库名>/extensions）；
 * - 用户自定义路径保持不变（解析时按库外根处理）。
 */
export function migrateExtensionsDirSetting(
	current: string,
	vaultBase: string,
	vaultName?: string,
	_opts: { existsSync?: (p: string) => boolean } = {},
): string {
	const raw = String(current ?? "").trim();
	if (!raw) return current;
	if (isLegacyAutoPath(raw, vaultBase, vaultName)) return "";
	return current;
}