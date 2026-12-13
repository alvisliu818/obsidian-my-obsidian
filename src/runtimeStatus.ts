/**
 * 状态栏 / 运行情况面板共用的格式化函数（2026-12-13）。
 *
 * 放在宿主 src 下而不是 diagnostics 模块里：状态栏由宿主在模块启动前就挂上，
 * 面板在模块加载后复用同一套口径，避免两处数字格式不一致。
 */
export function formatRuntimeBytes(n: number): string {
	if (!Number.isFinite(n) || n <= 0) return "—";
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
	return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatRuntimeDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "—";
	const totalSec = Math.floor(ms / 1000);
	const hours = Math.floor(totalSec / 3600);
	const minutes = Math.floor((totalSec % 3600) / 60);
	const seconds = totalSec % 60;
	if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
	if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
	return `${seconds}s`;
}

export function formatRuntimeCount(n: number): string {
	return Number.isFinite(n) ? n.toLocaleString("zh-CN") : "—";
}

export function formatRuntimePercent(n: number | null): string {
	return n === null || !Number.isFinite(n) ? "—" : `${n.toFixed(1)}%`;
}
