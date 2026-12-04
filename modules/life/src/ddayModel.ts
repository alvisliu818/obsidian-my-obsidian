/**
 * 倒数日纯逻辑（2026-12-04）：每年重复的下一次日期、闰年 2/29 处理、
 * 置顶/邻近排序。不 import obsidian，vitest 直测。
 */
import type { DDayItem } from './types';
import { dateKey, daysBetween, genId, parseDateKey, todayKey } from './util';

/** 该条目的下一次到期日：普通条目 = 原日期；每年重复 = 今年的月日（已过则明年）。 */
export function ddayOccurrence(item: DDayItem, today = todayKey()): string {
	if (!item.repeatYearly) return item.date;
	const base = parseDateKey(item.date);
	const now = parseDateKey(today);
	if (!base || !now) return item.date;
	const month = base.getMonth();
	const day = base.getDate();
	const dateInYear = (year: number): string => {
		const lastDay = new Date(year, month + 1, 0).getDate();
		// 2/29 在平年落到 2/28（生日/纪念日惯例）
		return dateKey(new Date(year, month, Math.min(day, lastDay)));
	};
	const thisYear = dateInYear(now.getFullYear());
	if (thisYear >= today) return thisYear;
	return dateInYear(now.getFullYear() + 1);
}

/** 距下一次到期日的天数（正=未来，0=今天，负=过去）。 */
export function ddayDays(item: DDayItem, today = todayKey()): number {
	return daysBetween(today, ddayOccurrence(item, today)) ?? 0;
}

/** 原始日期的人话：每年 3 月 15 日 / 2026-03-15。 */
export function ddayDateLabel(item: DDayItem): string {
	if (!item.repeatYearly) return item.date;
	const d = parseDateKey(item.date);
	if (!d) return item.date;
	return `每年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

/** 排序：置顶优先；其余未来按近→远，今天，过去按近→远。 */
export function compareDDay(a: DDayItem, b: DDayItem, today = todayKey()): number {
	const pa = a.pinned ? 0 : 1;
	const pb = b.pinned ? 0 : 1;
	if (pa !== pb) return pa - pb;
	const da = ddayDays(a, today);
	const db = ddayDays(b, today);
	const rank = (d: number): number => (d >= 0 ? d : 100000 + -d);
	return rank(da) - rank(db) || a.title.localeCompare(b.title);
}

/** data.json 任意形状 → 合法 DDayItem。 */
export function normalizeDDay(raw: unknown): DDayItem {
	const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
	const date = typeof o.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : todayKey();
	const item: DDayItem = {
		id: typeof o.id === 'string' && o.id ? o.id : genId(),
		title: typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 80) : '未命名',
		date,
	};
	const emoji = typeof o.emoji === 'string' ? Array.from(o.emoji.trim()).slice(0, 4).join('') : '';
	if (emoji) item.emoji = emoji;
	const note = typeof o.note === 'string' ? o.note.trim().slice(0, 300) : '';
	if (note) item.note = note;
	if (o.repeatYearly === true) item.repeatYearly = true;
	if (o.pinned === true) item.pinned = true;
	return item;
}
