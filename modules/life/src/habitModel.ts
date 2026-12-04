/**
 * Life 习惯模型（2026-12-04 用户「完善习惯功能」）：
 * 目标次数、重复频率、跳过、连续/最长、完成率、热力图、里程碑。
 *
 * 和 taskModel 一样保持纯函数、不 import obsidian —— vitest 直测，
 * UI 只负责把这里算出来的东西画出来。
 *
 * 几个口径（写死在这里，面板文案跟着走）：
 * - 连续按「到期日」计：非安排日（如只在周一三五的习惯，周二）不断签；
 *   跳过日也不断签、不进完成率分母。
 * - 当天还没打卡不算断签（从昨天往前数），和 util.streakOf 一致。
 * - 每周 N 次按「周」计连续：一周内任意 N 天达标即算这周完成；
 *   本周还没达标不算断签。
 * - 历史 logs 只有 true（旧数据没有次数）：视为当天达标。
 */
import type { HabitItem, HabitSchedule } from './types';
import { dateKey, daysBetween, genId, parseDateKey, todayKey } from './util';

/** 天连续里程碑（弹 Notice 用）。 */
export const HABIT_DAY_MILESTONES = [3, 7, 14, 21, 30, 60, 100, 180, 365];
/** 周连续里程碑（每周 N 次的习惯）。 */
export const HABIT_WEEK_MILESTONES = [2, 4, 8, 12, 26, 52];

const MAX_TARGET = 99;
const MAX_PER_WEEK = 7;
const MAX_SCAN_DAYS = 6000;

export type HabitPeriod = 'day' | 'week';

export type HabitTodayState = 'done' | 'partial' | 'todo' | 'off' | 'skipped' | 'upcoming' | 'archived' | 'week-met';

export interface HabitStats {
	period: HabitPeriod;
	/** 当前连续（天 / 周） */
	current: number;
	/** 历史最长连续（天 / 周） */
	best: number;
	/** 累计达标天数（logs 里 true 的条数） */
	totalDays: number;
	/** 统计窗口内完成数（天 / 周目标次数） */
	windowDone: number;
	/** 统计窗口内应完成数（跳过与非安排日不计） */
	windowDue: number;
	/** 0–1 */
	rate: number;
	/** 「近 30 天」「近 4 周」 */
	windowLabel: string;
}

export type HabitHeatLevel = 0 | 1 | 2 | 3 | 4;

export interface HabitHeatCell {
	key: string;
	day: number;
	done: boolean;
	skipped: boolean;
	/** 是否安排日（不含跳过） */
	due: boolean;
	future: boolean;
	count: number;
	target: number;
	level: HabitHeatLevel;
}

export interface HabitHeatWeek {
	/** 该列周一 */
	start: string;
	cells: HabitHeatCell[];
}

export function habitTarget(h: HabitItem): number {
	const n = Math.round(Number(h.target ?? 1));
	if (!Number.isFinite(n) || n < 1) return 1;
	return Math.min(MAX_TARGET, n);
}

export function habitPeriod(h: HabitItem): HabitPeriod {
	return h.schedule?.kind === 'weekly' ? 'week' : 'day';
}

export function habitWeeklyTarget(h: HabitItem): number {
	const n = Math.round(Number(h.schedule?.perWeek ?? 1));
	if (!Number.isFinite(n) || n < 1) return 1;
	return Math.min(MAX_PER_WEEK, n);
}

/** 周一=0 … 周日=6（与 WEEKDAY_LABELS 对齐）。 */
export function weekdayIndex(key: string): number {
	const d = parseDateKey(key);
	return d ? (d.getDay() + 6) % 7 : 0;
}

export function shiftDayKey(key: string, delta: number): string {
	const d = parseDateKey(key);
	if (!d) return key;
	d.setDate(d.getDate() + delta);
	return dateKey(d);
}

/** 所在周的周一。 */
export function weekStartKey(key: string): string {
	return shiftDayKey(key, -weekdayIndex(key));
}

export function habitIsSkipped(h: HabitItem, key: string): boolean {
	return h.skips?.[key] === true;
}

export function habitIsDone(h: HabitItem, key: string): boolean {
	if (h.logs?.[key] === true) return true;
	const count = h.counts?.[key];
	return typeof count === 'number' && count >= habitTarget(h);
}

export function habitCount(h: HabitItem, key: string): number {
	const raw = h.counts?.[key];
	if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
		// 目标调低后旧次数可能超出：展示与后续 +1/−1 都按当前目标封顶
		return Math.min(habitTarget(h), Math.round(raw));
	}
	return h.logs?.[key] ? habitTarget(h) : 0;
}

/** 该日期是否属于这个习惯的安排（建立日之前不算）。 */
export function habitDueOn(h: HabitItem, key: string): boolean {
	const start = h.start || '';
	if (start && key < start) return false;
	const sch = h.schedule;
	if (!sch || sch.kind === 'daily') return true;
	if (sch.kind === 'weekdays') {
		const days = (sch.weekdays ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
		if (days.length === 0 || days.length >= 7) return true;
		return days.includes(weekdayIndex(key));
	}
	return true;
}

export function habitScheduleLabel(h: HabitItem): string {
	const sch = h.schedule;
	if (!sch || sch.kind === 'daily') return '每天';
	if (sch.kind === 'weekly') return `每周 ${habitWeeklyTarget(h)} 次`;
	const days = [...new Set(sch.weekdays ?? [])].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
	if (days.length === 0 || days.length >= 7) return '每天';
	if (days.length === 5 && days.every((d, i) => d === i)) return '工作日';
	if (days.length === 2 && days[0] === 5 && days[1] === 6) return '周末';
	return '每周' + days.map((d) => '一二三四五六日'[d]).join('');
}

export function habitTodayState(h: HabitItem, today = todayKey()): HabitTodayState {
	if (h.archived) return 'archived';
	if (h.start && today < h.start) return 'upcoming';
	if (habitIsSkipped(h, today)) return 'skipped';
	if (!habitDueOn(h, today)) return 'off';
	if (habitIsDone(h, today)) return 'done';
	if (habitWeekMet(h, today)) return 'week-met';
	if (habitCount(h, today) > 0) return 'partial';
	return 'todo';
}

/** 每周 N 次：本周是否已达标（达标后剩余天数不再催打卡）。 */
export function habitWeekMet(h: HabitItem, today = todayKey()): boolean {
	if (habitPeriod(h) !== 'week') return false;
	if (h.start && today < h.start) return false;
	const start = weekStartKey(today);
	return weekDoneCount(h, start) >= habitWeeklyTarget(h);
}

// ---------------------------------------------------------------- 变更器

/** 置某日次数；0 = 清空。达标同时写 logs（保持旧数据格式兼容）。 */
export function setHabitCount(h: HabitItem, key: string, count: number): void {
	const next = Math.max(0, Math.min(MAX_TARGET, Math.round(count)));
	if (!h.logs) h.logs = {};
	if (!h.counts) h.counts = {};
	if (next <= 0) {
		delete h.logs[key];
		delete h.counts[key];
		return;
	}
	h.counts[key] = next;
	if (next >= habitTarget(h)) h.logs[key] = true;
	else delete h.logs[key];
}

/** 打卡 / 取消打卡（一次到位到目标）。 */
export function toggleHabit(h: HabitItem, key: string): void {
	if (habitIsDone(h, key)) setHabitCount(h, key, 0);
	else setHabitCount(h, key, habitTarget(h));
}

/** 次数 +1（封顶目标；target=1 时等价打卡）。 */
export function incrementHabit(h: HabitItem, key: string): void {
	setHabitCount(h, key, Math.min(habitTarget(h), habitCount(h, key) + 1));
}

/** 次数 −1（0 = 取消打卡）。 */
export function decrementHabit(h: HabitItem, key: string): void {
	setHabitCount(h, key, habitCount(h, key) - 1);
}

export function setHabitSkipped(h: HabitItem, key: string, skipped: boolean): void {
	if (!h.skips) h.skips = {};
	if (skipped) h.skips[key] = true;
	else delete h.skips[key];
}

// ---------------------------------------------------------------- 连续 / 统计

function weekDoneCount(h: HabitItem, weekStart: string): number {
	let n = 0;
	for (let i = 0; i < 7; i++) {
		const key = shiftDayKey(weekStart, i);
		if (habitIsSkipped(h, key)) continue;
		if (!habitDueOn(h, key)) continue;
		if (habitIsDone(h, key)) n++;
	}
	return n;
}

/** 一周内安排日数；ignoreAfter 用于本周只数到今天。 */
function weekAvailable(h: HabitItem, weekStart: string, ignoreAfter?: string): number {
	let n = 0;
	for (let i = 0; i < 7; i++) {
		const key = shiftDayKey(weekStart, i);
		if (ignoreAfter && key > ignoreAfter) continue;
		if (habitIsSkipped(h, key)) continue;
		if (habitDueOn(h, key)) n++;
	}
	return n;
}

/** 该周目标：min(每周次数, 本周安排日数) —— 少一天也允许达标；
 *  整周都在建立日之前 / 全部跳过时返回 0（不计入分母、不算连续）。 */
function weekTarget(h: HabitItem, weekStart: string, ignoreAfter?: string): number {
	const available = weekAvailable(h, weekStart, ignoreAfter);
	if (available <= 0) return 0;
	return Math.min(habitWeeklyTarget(h), available);
}

function dayStreak(h: HabitItem, today: string): number {
	const start = h.start || today;
	if (today < start) return 0;
	let cursor = today;
	let streak = 0;
	let guard = 0;
	while (cursor >= start && guard++ < MAX_SCAN_DAYS) {
		if (habitIsSkipped(h, cursor) || !habitDueOn(h, cursor)) {
			cursor = shiftDayKey(cursor, -1);
			continue;
		}
		if (habitIsDone(h, cursor)) {
			streak++;
			cursor = shiftDayKey(cursor, -1);
			continue;
		}
		// 今天还没打卡不算断签
		if (cursor === today) {
			cursor = shiftDayKey(cursor, -1);
			continue;
		}
		break;
	}
	return streak;
}

function weekStreak(h: HabitItem, today: string): number {
	const startWeek = weekStartKey(h.start || today);
	const thisWeek = weekStartKey(today);
	let cursor = thisWeek;
	let streak = 0;
	let guard = 0;
	while (cursor >= startWeek && guard++ < 1000) {
		const done = weekDoneCount(h, cursor);
		const target = weekTarget(h, cursor);
		if (target > 0) {
			if (done >= target) streak++;
			else if (cursor !== thisWeek) break;
		}
		cursor = shiftDayKey(cursor, -7);
	}
	return streak;
}

/** 当前连续（days / weeks）。 */
export function habitStreak(h: HabitItem, today = todayKey()): number {
	return habitPeriod(h) === 'week' ? weekStreak(h, today) : dayStreak(h, today);
}

function dayBestStreak(h: HabitItem, today: string): number {
	const start = h.start || today;
	if (today < start) return 0;
	let cursor = start;
	let run = 0;
	let best = 0;
	let guard = 0;
	while (cursor <= today && guard++ < MAX_SCAN_DAYS) {
		if (habitIsSkipped(h, cursor) || !habitDueOn(h, cursor)) {
			cursor = shiftDayKey(cursor, 1);
			continue;
		}
		if (habitIsDone(h, cursor)) {
			run++;
			if (run > best) best = run;
		} else if (cursor !== today) {
			run = 0;
		}
		cursor = shiftDayKey(cursor, 1);
	}
	return best;
}

function weekBestStreak(h: HabitItem, today: string): number {
	const startWeek = weekStartKey(h.start || today);
	const thisWeek = weekStartKey(today);
	let cursor = startWeek;
	let run = 0;
	let best = 0;
	let guard = 0;
	while (cursor <= thisWeek && guard++ < 1000) {
		const done = weekDoneCount(h, cursor);
		const target = weekTarget(h, cursor);
		if (target > 0) {
			if (done >= target) {
				run++;
				if (run > best) best = run;
			} else if (cursor !== thisWeek) {
				run = 0;
			}
		}
		cursor = shiftDayKey(cursor, 7);
	}
	return best;
}

export function habitBestStreak(h: HabitItem, today = todayKey()): number {
	return habitPeriod(h) === 'week' ? weekBestStreak(h, today) : dayBestStreak(h, today);
}

export function habitStats(h: HabitItem, today = todayKey(), windowDays = 30): HabitStats {
	const period = habitPeriod(h);
	const current = habitStreak(h, today);
	const best = habitBestStreak(h, today);
	const totalDays = Object.keys(h.logs ?? {}).filter((k) => h.logs[k] === true).length;

	if (period === 'week') {
		const weeks = Math.max(1, Math.min(52, Math.round(windowDays / 7)));
		const thisWeek = weekStartKey(today);
		let done = 0;
		let due = 0;
		for (let w = weeks - 1; w >= 0; w--) {
			const start = shiftDayKey(thisWeek, -7 * w);
			const target = weekTarget(h, start);
			const got = Math.min(weekDoneCount(h, start), target);
			due += target;
			done += got;
		}
		return {
			period,
			current,
			best,
			totalDays,
			windowDone: done,
			windowDue: due,
			rate: due > 0 ? done / due : 0,
			windowLabel: `近 ${weeks} 周`,
		};
	}

	const start = h.start || today;
	const from = shiftDayKey(today, -(Math.max(1, windowDays) - 1));
	let cursor = from < start ? start : from;
	let done = 0;
	let due = 0;
	let guard = 0;
	while (cursor <= today && guard++ < MAX_SCAN_DAYS) {
		if (!habitIsSkipped(h, cursor) && habitDueOn(h, cursor)) {
			due++;
			if (habitIsDone(h, cursor)) done++;
		}
		cursor = shiftDayKey(cursor, 1);
	}
	const span = Math.max(1, (daysBetween(start, today) ?? 0) + 1);
	const labelDays = Math.max(1, Math.min(windowDays, span));
	return {
		period,
		current,
		best,
		totalDays,
		windowDone: done,
		windowDue: due,
		rate: due > 0 ? done / due : 0,
		windowLabel: `近 ${labelDays} 天`,
	};
}

/** 热力图：按周分列（周一在上），最近 weeks 周，含今天所在周。 */
export function habitHeatmap(h: HabitItem, today = todayKey(), weeks = 18): HabitHeatWeek[] {
	const target = habitTarget(h);
	const thisWeek = weekStartKey(today);
	const out: HabitHeatWeek[] = [];
	for (let w = Math.max(1, weeks) - 1; w >= 0; w--) {
		const start = shiftDayKey(thisWeek, -7 * w);
		const cells: HabitHeatCell[] = [];
		for (let i = 0; i < 7; i++) {
			const key = shiftDayKey(start, i);
			const d = parseDateKey(key);
			const count = habitCount(h, key);
			const done = habitIsDone(h, key);
			const skipped = habitIsSkipped(h, key);
			const due = habitDueOn(h, key);
			const future = key > today;
			let level: HabitHeatLevel = 0;
			if (!future && !skipped && due) {
				const ratio = target > 0 ? count / target : 0;
				if (done || ratio >= 1) level = 4;
				else if (ratio > 0) level = ratio <= 0.25 ? 1 : ratio <= 0.5 ? 2 : 3;
			}
			cells.push({ key, day: d?.getDate() ?? 0, done, skipped, due, future, count, target, level });
		}
		out.push({ start, cells });
	}
	return out;
}

/** before → after 跨过的最高里程碑；没跨过返回 null。 */
export function habitMilestoneCrossed(before: number, after: number, period: HabitPeriod): number | null {
	const list = period === 'week' ? HABIT_WEEK_MILESTONES : HABIT_DAY_MILESTONES;
	let hit: number | null = null;
	for (const m of list) {
		if (before < m && after >= m) hit = m;
	}
	return hit;
}

/** 下一个还没达到的里程碑（已到最高返回 null）。 */
export function habitNextMilestone(current: number, period: HabitPeriod): number | null {
	const list = period === 'week' ? HABIT_WEEK_MILESTONES : HABIT_DAY_MILESTONES;
	for (const m of list) {
		if (current < m) return m;
	}
	return null;
}

// ---------------------------------------------------------------- 清洗

function normalizeSchedule(raw: unknown): HabitSchedule | undefined {
	if (!raw || typeof raw !== 'object') return undefined;
	const o = raw as Record<string, unknown>;
	if (o.kind === 'weekdays') {
		const days = Array.isArray(o.weekdays)
			? [...new Set(o.weekdays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
			: [];
		if (days.length === 0 || days.length >= 7) return undefined;
		return { kind: 'weekdays', weekdays: days };
	}
	if (o.kind === 'weekly') {
		const n = Math.round(Number(o.perWeek));
		return { kind: 'weekly', perWeek: Number.isFinite(n) ? Math.min(MAX_PER_WEEK, Math.max(1, n)) : 3 };
	}
	return undefined;
}

function readBoolMap(raw: unknown): Record<string, boolean> | undefined {
	if (!raw || typeof raw !== 'object') return undefined;
	const out: Record<string, boolean> = {};
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (v === true && /^\d{4}-\d{2}-\d{2}$/.test(k)) out[k] = true;
	}
	return Object.keys(out).length ? out : undefined;
}

function readCountMap(raw: unknown): Record<string, number> | undefined {
	if (!raw || typeof raw !== 'object') return undefined;
	const out: Record<string, number> = {};
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
		const n = Math.round(Number(v));
		if (Number.isFinite(n) && n > 0) out[k] = Math.min(MAX_TARGET, n);
	}
	return Object.keys(out).length ? out : undefined;
}

/** data.json 里的任意形状 → 合法 HabitItem（向后兼容旧版只有 name/start/logs）。 */
export function normalizeHabit(raw: unknown): HabitItem {
	const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
	const start = typeof o.start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.start) ? o.start : todayKey();
	const targetRaw = Number(o.target);
	const target = Number.isFinite(targetRaw) && targetRaw > 1 ? Math.min(MAX_TARGET, Math.round(targetRaw)) : undefined;
	const emoji = typeof o.emoji === 'string' ? Array.from(o.emoji.trim()).slice(0, 4).join('') : '';
	const note = typeof o.note === 'string' ? o.note.trim().slice(0, 500) : '';
	const archivedAt = typeof o.archivedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.archivedAt) ? o.archivedAt : undefined;
	const habit: HabitItem = {
		id: typeof o.id === 'string' && o.id ? o.id : genId(),
		name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 60) : '未命名习惯',
		start,
		logs: readBoolMap(o.logs) ?? {},
	};
	if (typeof o.color === 'string' && o.color) habit.color = o.color;
	if (emoji) habit.emoji = emoji;
	if (target) habit.target = target;
	const counts = readCountMap(o.counts);
	if (counts) habit.counts = counts;
	const skips = readBoolMap(o.skips);
	if (skips) habit.skips = skips;
	const schedule = normalizeSchedule(o.schedule);
	if (schedule) habit.schedule = schedule;
	if (note) habit.note = note;
	if (o.archived === true) {
		habit.archived = true;
		if (archivedAt) habit.archivedAt = archivedAt;
	}
	return habit;
}
