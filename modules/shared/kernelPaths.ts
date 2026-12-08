/**
 * 索引内核（tine-kernel）的库文件路径约定。
 *
 * 内核是独立进程，数据库按「vault 路径 slug + 短哈希」命名；渲染端多个
 * 消费方（md-editor / file-props / Tine）必须解析出**同一个** dbPath，否则
 * 会各自拉起一个内核。这里只放纯函数，不 import obsidian / fs / node:sqlite。
 */

/** 默认库目录（用户可在 md-editor 设置里改 sqliteDbDir）。 */
export const DEFAULT_KERNEL_DB_DIR = 'E:/HOME/Runtime/unified-index';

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
	const dir = typeof configuredDir === 'string' ? configuredDir.trim().replace(/[\\/]+$/, '') : '';
	return `${dir || DEFAULT_KERNEL_DB_DIR}/${vaultSlugOf(vaultBase)}.sqlite`;
}
