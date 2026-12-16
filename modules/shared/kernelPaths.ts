/**
 * 索引内核（tine-kernel）的库文件路径约定。
 *
 * 内核是独立进程，数据库按「vault 路径 slug + 短哈希」命名；渲染端多个
 * 消费方（md-editor / file-props / Tine）必须解析出**同一个** dbPath，否则
 * 会各自拉起一个内核。这里只放纯函数，不 import obsidian / fs / node:sqlite。
 */

import {
	HOME_RUNTIME_ROOT,
	endsWithVaultRuntimeFolder,
	isAbsoluteRuntimePath,
	isLegacyPerVaultRuntimePath,
	normalizeRuntimePath,
	vaultRuntimeFolder,
	vaultRuntimeName,
} from './vaultRuntime';

export const KERNEL_DB_FOLDER = 'unified-index';

/** 旧版共享库目录（仅作迁移源 / vault 路径缺失时的兜底，不再用于正常默认）。 */
export const LEGACY_KERNEL_DB_DIR = `${HOME_RUNTIME_ROOT}/${KERNEL_DB_FOLDER}`;

/** 当前库的默认索引目录：<总设置库外根>/<库名>/unified-index。 */
export function defaultKernelDbDir(vaultBase: string, vaultName?: string): string {
	const base = String(vaultBase ?? '').trim();
	if (!base) return LEGACY_KERNEL_DB_DIR;
	return vaultRuntimeFolder(KERNEL_DB_FOLDER, base, vaultName);
}

/**
 * 解析索引目录：
 * - 留空 / 旧共享默认 / 旧按库默认路径 → 跟随插件总设置「库外存储根目录」
 *   落到 <根>/<库名>/unified-index；
 * - 绝对路径视为覆盖用的库外存储根 → <配置路径>/<库名>/unified-index；
 * - 相对路径按原样返回（兼容旧自定义值）。
 */
export function kernelDbDir(vaultBase: string, configuredDir?: unknown, vaultName?: string): string {
	const dir = typeof configuredDir === 'string' ? configuredDir.trim().replace(/[\\/]+$/, '') : '';
	if (!dir) return defaultKernelDbDir(vaultBase, vaultName);
	const normalized = normalizeRuntimePath(dir);
	if (normalized === normalizeRuntimePath(LEGACY_KERNEL_DB_DIR)) {
		return defaultKernelDbDir(vaultBase, vaultName);
	}
	if (isLegacyPerVaultRuntimePath(dir, KERNEL_DB_FOLDER, vaultBase, vaultName)) {
		return defaultKernelDbDir(vaultBase, vaultName);
	}
	if (isAbsoluteRuntimePath(dir)) {
		const root = dir.replace(/\\/g, '/').replace(/\/+$/, '');
		// 已经带有 <库名>/unified-index 的路径按最终目录原样使用，避免重复嵌套。
		if (endsWithVaultRuntimeFolder(root, KERNEL_DB_FOLDER, vaultBase, vaultName)) return root;
		const name = vaultRuntimeName(vaultBase, vaultName);
		return `${root}/${name}/${KERNEL_DB_FOLDER}`;
	}
	return dir;
}

/** vault 路径 → 安全文件名（与 index-core sqlite-service 原实现一致）。 */
export function vaultSlugOf(vaultPath: string): string {
	const slug = vaultPath.replace(/[/\\:*?"<>|.]/g, '_').slice(0, 64) || 'vault';
	let h = 0x811c9dc5;
	for (let i = 0; i < vaultPath.length; i++) {
		h ^= vaultPath.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	return `${slug}-${h.toString(16).slice(0, 6)}`;
}

/**
 * 解析内核库文件绝对路径。
 * @param vaultBase vault 根 OS 路径（app.vault.adapter.getBasePath()）
 * @param configuredDir 设置里的 sqliteDbDir；空/旧默认 = 总库外根下按库目录
 * @param vaultName 库名（app.vault.getName()），缺省从 vaultBase 末段推断
 */
export function kernelDbPath(vaultBase: string, configuredDir?: unknown, vaultName?: string): string {
	return `${kernelDbDir(vaultBase, configuredDir, vaultName)}/${vaultSlugOf(vaultBase)}.sqlite`;
}