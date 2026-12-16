/**
 * 索引内核（tine-kernel）的库文件路径约定。
 *
 * 内核是独立进程，数据库按「vault 路径 slug + 短哈希」命名；渲染端多个
 * 消费方（md-editor / file-props / Tine）必须解析出**同一个** dbPath，否则
 * 会各自拉起一个内核。这里只放纯函数，不 import obsidian / fs / node:sqlite。
 */

import { vaultRuntimeRoot } from './vaultRuntime';

/** 旧版共享库目录（仅作迁移源 / vault 路径缺失时的兜底，不再用于正常默认）。 */
export const LEGACY_KERNEL_DB_DIR = 'E:/HOME/Runtime/unified-index';

/** 当前库的默认索引目录：E:/HOME/Runtime/<库名>/unified-index。 */
export function defaultKernelDbDir(vaultBase: string): string {
	const base = String(vaultBase ?? '').trim();
	if (!base) return LEGACY_KERNEL_DB_DIR;
	return `${vaultRuntimeRoot(base)}/unified-index`;
}

/** 解析索引目录：留空或仍是旧共享默认时走按库隔离的默认目录，其余自定义路径原样使用。 */
export function kernelDbDir(vaultBase: string, configuredDir?: unknown): string {
	const dir = typeof configuredDir === 'string' ? configuredDir.trim().replace(/[\\/]+$/, '') : '';
	const normalized = dir.replace(/\\/g, '/').toLowerCase();
	if (dir && normalized !== LEGACY_KERNEL_DB_DIR.toLowerCase()) return dir;
	return defaultKernelDbDir(vaultBase);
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
 * @param configuredDir 设置里的 sqliteDbDir；空/非法 = 默认目录
 */
export function kernelDbPath(vaultBase: string, configuredDir?: unknown): string {
	return `${kernelDbDir(vaultBase, configuredDir)}/${vaultSlugOf(vaultBase)}.sqlite`;
}
