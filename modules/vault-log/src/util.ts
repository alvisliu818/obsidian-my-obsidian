/** 库记录模块内的小工具（原 life/util 的两三个函数，拆模块后本地自带）。 */

/** ISO 时刻 → 本地 HH:mm（'' 原样返回）。 */
export function localClockFromIso(iso: string): string {
	if (!iso) return '';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
	const p = (n: number): string => String(n).padStart(2, '0');
	return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 本地短 id（记录用；与 life 的 genId 同构，不共享实现避免模块耦合）。 */
export function genId(): string {
	return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/** 今日 dateKey（yyyy-mm-dd 本地日）。 */
export function todayKey(now = new Date()): string {
	const p = (n: number): string => String(n).padStart(2, '0');
	return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
