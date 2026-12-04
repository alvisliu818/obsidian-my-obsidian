/**
 * 任务纯逻辑（2026-11-29 用户七件套：重复/提醒/看板/列表/子任务/备注/标签）。
 * 刻意不 import obsidian——全部可被 vitest 直测。UI 只负责调这些函数 + 渲染。
 *
 * 不变量：
 * - done 是「完成」的唯一权威字段；status='done' ⇔ done=true，二者由
 *   setTaskDone / setTaskStatus 同步维护，别在视图里直接写。
 * - 子任务 parentId 指向同数组内的另一 TaskItem；环路由 canSetParent 拦。
 * - 重复任务完成 → 当前实例落 done，nextOccurrence 生成下一实例（新 id）。
 */
import type {
	TaskItem,
	TaskPriority,
	TaskRecurrence,
	TaskStatus,
	TasksGroupBy,
} from './types';
import { dateKey, daysBetween, genId, parseDateKey, todayKey } from './util';

export const STATUS_LABELS: Record<TaskStatus, string> = {
	todo: '待办',
	doing: '进行中',
	done: '已完成',
};
export const STATUS_ORDER: TaskStatus[] = ['todo', 'doing', 'done'];

/** HH:mm 解析（提醒/表单共用）。非法返回 null。 */
export function parseHHmm(raw: string): number | null {
	const m = /^(\d{1,2}):(\d{2})$/.exec((raw ?? '').trim());
	if (!m) return null;
	const h = Number(m[1]);
	const min = Number(m[2]);
	if (h < 0 || h > 23 || min < 0 || min > 59) return null;
	return h * 60 + min;
}

/** 标签串解析：中英文逗号/顿号/分号/空白分隔，去空去重（保序）。 */
export function parseTags(raw: string): string[] {
	const out: string[] = [];
	for (const part of (raw ?? '').split(/[,，、;；\s]+/)) {
		const tag = part.trim();
		if (tag && !out.includes(tag)) out.push(tag);
	}
	return out;
}

/** 逗号串 → 有限整数列表（空片段跳过，避免 Number('')=0 的坑）。 */
function parseNumberList(raw: string): number[] {
	const out: number[] = [];
	for (const seg of (raw ?? '').split(',')) {
		const s = seg.trim();
		if (!s) continue;
		const n = Number(s);
		if (Number.isFinite(n)) out.push(n);
	}
	return out;
}

/** 表单 chips 串 → 周几（0=周一…6=周日）。 */
export function parseWeekdaysInput(raw: string): number[] {
	return normalizedWeekdays(parseNumberList(raw)).map((js) => (js + 6) % 7).sort((a, b) => a - b);
}

/** 表单 chips 串 → 月号 1-31。 */
export function parseMonthDaysInput(raw: string): number[] {
	return normalizedMonthDays(parseNumberList(raw));
}

/** 表单文本「3-15,12-25」→ 年月日列表；非法片段丢弃。 */
export function parseYearDatesInput(raw: string): Array<{ month: number; day: number }> {
	const pairs: Array<{ month: number; day: number }> = [];
	for (const seg of (raw ?? '').split(/[,，、;；\s]+/)) {
		const m = /^(\d{1,2})[-/](\d{1,2})$/.exec(seg.trim());
		if (!m) continue;
		pairs.push({ month: Number(m[1]), day: Number(m[2]) });
	}
	return normalizedYearDates(pairs);
}

/** 年月日列表 → 表单文本「3-15,12-25」。 */
export function formatYearDates(dates: Array<{ month: number; day: number }> | undefined): string {
	return (dates ?? []).map((x) => `${x.month}-${x.day}`).join(',');
}

/** 全库已用标签（按中文排序）→ 筛选 chips。 */
export function collectTags(tasks: TaskItem[]): string[] {
	const set = new Set<string>();
	for (const t of tasks) for (const tag of t.tags ?? []) if (tag) set.add(tag);
	return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/** 标签筛选：filter='' = 全量；否则命中任一标签即算（子集语义）。 */
export function matchTagFilter(t: TaskItem, filter: string): boolean {
	if (!filter) return true;
	return (t.tags ?? []).includes(filter);
}

/** done↔status 同步。别在视图里直接写这两个字段。 */
export function setTaskDone(t: TaskItem, done: boolean): void {
	t.done = done;
	t.doneAt = done ? Date.now() : undefined;
	if (done) t.status = 'done';
	else if (t.status === 'done') t.status = 'todo';
}

export function setTaskStatus(t: TaskItem, status: TaskStatus): void {
	if (status === 'done') setTaskDone(t, true);
	else {
		t.status = status;
		if (t.done) {
			t.done = false;
			t.doneAt = undefined;
		}
	}
}

/** 看板列推导（旧数据无 status 时按 done 落列）。 */
export function taskStatus(t: TaskItem): TaskStatus {
	if (t.done) return 'done';
	return t.status === 'doing' ? 'doing' : 'todo';
}

/** 周一（本地）作为周锚点；用于「每 N 周」的周序号差。 */
function mondayOf(d: Date): Date {
	const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
	m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); // JS 0=周日 → 0=周一偏移
	return m;
}

/** 两个周一相差多少周（四舍五入吃掉 DST 的 ±1h）。 */
function weeksBetween(a: Date, b: Date): number {
	return Math.round((b.getTime() - a.getTime()) / (86400000 * 7));
}

/** 合法且去重排序的 weekdays（0=周一…6=周日 → JS 的 1..6,0）。空 = 无有效选择。 */
function normalizedWeekdays(raw: number[]): number[] {
	const js = new Set<number>();
	for (const w of raw ?? []) {
		if (Number.isInteger(w) && w >= 0 && w <= 6) js.add((w + 1) % 7);
	}
	return [...js].sort((a, b) => a - b);
}

/** 合法且去重排序的月号 1-31。 */
function normalizedMonthDays(raw: number[]): number[] {
	return [...new Set((raw ?? []).filter((d) => Number.isInteger(d) && d >= 1 && d <= 31))].sort((a, b) => a - b);
}

/** 合法的年月日列表（月 1-12 / 日 1-31），按 月-日 排序去重。 */
function normalizedYearDates(raw: Array<{ month: number; day: number }>): Array<{ month: number; day: number }> {
	const seen = new Set<string>();
	const out: Array<{ month: number; day: number }> = [];
	for (const x of raw ?? []) {
		if (!x || !Number.isInteger(x.month) || !Number.isInteger(x.day)) continue;
		if (x.month < 1 || x.month > 12 || x.day < 1 || x.day > 31) continue;
		const key = `${x.month}-${x.day}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ month: x.month, day: x.day });
	}
	return out.sort((a, b) => a.month - b.month || a.day - b.day);
}

/**
 * 重复规则的下一次到期（yyyy-mm-dd）；规则非法 / 越过 until / 无基准日 → ''。
 *
 * 两种模式：
 * 1) 指定了 weekdays / monthDays / yearDates → 「每 N 周/月/年的这些天」，从 due
 *    之后逐日找第一个命中的日子（月/年按当月天数钳制，2/29 平年落 2/28）；
 *    interval>1 时按与 due 所在周/月/年的序号差取模。
 * 2) 没指定具体天 → 沿用旧语义：从 due 推 N 天/周/月/年，月末钳制。
 */
export function nextOccurrence(due: string, rule: TaskRecurrence): string {
	const freq = rule?.freq;
	if (freq !== 'daily' && freq !== 'weekly' && freq !== 'monthly' && freq !== 'yearly') return '';
	const base = parseDateKey(due);
	if (!base) return '';
	const n = Math.max(1, Math.floor(rule.interval || 1));
	let next = '';

	if (freq === 'weekly' && rule.weekdays?.length) {
		const days = normalizedWeekdays(rule.weekdays);
		if (days.length) {
			const anchor = mondayOf(base);
			// 最多扫 n+1 周：任何合法 weekday 在 n 周内必出现一次
			for (let i = 1; i <= 7 * (n + 1) + 1; i++) {
				const d = new Date(base);
				d.setDate(base.getDate() + i);
				if (!days.includes(d.getDay())) continue;
				const diff = weeksBetween(anchor, mondayOf(d));
				if (diff < 0 || diff % n !== 0) continue;
				next = dateKey(d);
				break;
			}
		}
	} else if (freq === 'monthly' && rule.monthDays?.length) {
		const days = normalizedMonthDays(rule.monthDays);
		const baseMonth = base.getFullYear() * 12 + base.getMonth();
		for (let i = 1; i <= 32 * (n + 1) + 1; i++) {
			const d = new Date(base);
			d.setDate(base.getDate() + i);
			const diff = d.getFullYear() * 12 + d.getMonth() - baseMonth;
			if (diff < 0 || diff % n !== 0) continue;
			const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
			if (!days.some((day) => Math.min(day, last) === d.getDate())) continue;
			next = dateKey(d);
			break;
		}
	} else if (freq === 'yearly' && rule.yearDates?.length) {
		const dates = normalizedYearDates(rule.yearDates);
		for (let i = 1; i <= 366 * (n + 1) + 1; i++) {
			const d = new Date(base);
			d.setDate(base.getDate() + i);
			const diff = d.getFullYear() - base.getFullYear();
			if (diff < 0 || diff % n !== 0) continue;
			const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
			if (!dates.some((x) => x.month === d.getMonth() + 1 && Math.min(x.day, last) === d.getDate())) continue;
			next = dateKey(d);
			break;
		}
	} else if (freq === 'daily') {
		next = dateKey(new Date(base.getFullYear(), base.getMonth(), base.getDate() + n));
	} else if (freq === 'weekly') {
		next = dateKey(new Date(base.getFullYear(), base.getMonth(), base.getDate() + 7 * n));
	} else if (freq === 'monthly') {
		const day = base.getDate();
		const d = new Date(base.getFullYear(), base.getMonth() + n, 1);
		const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
		d.setDate(Math.min(day, last));
		next = dateKey(d);
	} else {
		// yearly：2/29 遇平年落 2/28。先把日设为 1 再改年，避开 JS 自动进位到 3/1
		const day = base.getDate();
		const d = new Date(base.getFullYear() + n, base.getMonth(), 1);
		const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
		d.setDate(Math.min(day, last));
		next = dateKey(d);
	}
	if (!next || (rule.until && next > rule.until)) return '';
	return next;
}

/** 完成一次任务：切换 done + 重复任务生成下一实例（原地改 tasks 数组）。
 * 重复实例继承标题/优先级/标签/备注/父任务/规则，提醒的 firedFor 清空（新实例要重新提醒）。
 * 无 due 的重复任务以「今天」为基准推下一次。返回是否真的改动 + 新实例。 */
export function completeTask(
	tasks: TaskItem[],
	id: string,
	onUndoRemove?: (ids: string[]) => void,
	/** 日历里勾选「展开出来的周期日」时传该格日期：下一实例从此日推进，
	 *  而非从原始 due（可能已隔了几周）。任务面板直接勾选则不传。 */
	anchorDate?: string,
): { changed: boolean; next?: TaskItem } {
	const t = tasks.find((x) => x.id === id);
	if (!t) return { changed: false };
	if (!t.done) {
		setTaskDone(t, true);
		if (!t.recurrence) return { changed: true };
		const nextDue = nextOccurrence(anchorDate || t.due || todayKey(), t.recurrence);
		if (!nextDue) return { changed: true };
		const next: TaskItem = {
			id: genId(),
			title: t.title,
			due: nextDue,
			priority: t.priority,
			done: false,
			status: 'todo',
			createdAt: Date.now(),
			tags: t.tags ? [...t.tags] : undefined,
			note: t.note,
			parentId: t.parentId,
			recurrence: { ...t.recurrence },
			reminder: t.reminder ? { ...t.reminder, firedFor: undefined } : undefined,
		};
		tasks.push(next);
		t.spawnedId = next.id; // 精确记住派生实例，撤销完成只回收这一个
		return { changed: true, next };
	}
	// 撤销完成：删掉「由本次完成派生」的下一实例；spawnedId 缺失时按标题+due 兜底（旧数据）
	setTaskDone(t, false);
	if (onUndoRemove) {
		const spawned = t.spawnedId
			? tasks.filter((x) => x.id === t.spawnedId && !x.done)
			: tasks.filter((x) => x.id !== t.id && !x.done && matchesSpawn(x, t));
		if (spawned.length) onUndoRemove(spawned.map((x) => x.id));
		t.spawnedId = undefined;
	}
	return { changed: true };
}

/** 旧数据兜底判定：同标题 + 同 due 传递链 + 未完成。 */
function matchesSpawn(candidate: TaskItem, parent: TaskItem): boolean {
	if (candidate.title !== parent.title || !parent.recurrence) return false;
	const expected = nextOccurrence(parent.due || todayKey(), parent.recurrence);
	return !!expected && candidate.due === expected;
}

/** 无 due 的重复任务以创建日为周期锚点：锚点自身是否命中规则。 */
function anchorMatchesRule(anchor: Date, rule: TaskRecurrence): boolean {
	const freq = rule?.freq;
	if (freq !== 'daily' && freq !== 'weekly' && freq !== 'monthly' && freq !== 'yearly') return false;
	const key = dateKey(anchor);
	if (rule.until && key > rule.until) return false;
	if (freq === 'weekly' && rule.weekdays?.length) {
		return normalizedWeekdays(rule.weekdays).includes(anchor.getDay());
	}
	if (freq === 'monthly' && rule.monthDays?.length) {
		const days = normalizedMonthDays(rule.monthDays);
		const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
		return days.some((day) => Math.min(day, last) === anchor.getDate());
	}
	if (freq === 'yearly' && rule.yearDates?.length) {
		const dates = normalizedYearDates(rule.yearDates);
		const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
		return dates.some((x) => x.month === anchor.getMonth() + 1 && Math.min(x.day, last) === anchor.getDate());
	}
	// 无指定天（每 N 天/周/月/年）→ 锚点即第一个周期点
	return true;
}

/**
 * 把重复任务的游标快进到 from 之前、且与锚点同相位的周期点。
 * daily / weekly 的周期是固定天数，按整周期跳不会改变相位（weekly 含 weekdays
 * 时 mondayOf 也跟着平移 n 周，% n 结果不变），可安全跳过 from 之前的空转。
 * monthly / yearly 受月末钳制影响（31 号→2/28 会改变后续 day），不做算术跳跃。
 */
function skipRecurrenceCursor(anchorKey: string, from: string, rule: TaskRecurrence): string {
	const freq = rule?.freq;
	if (freq !== 'daily' && freq !== 'weekly') return anchorKey;
	const diff = daysBetween(anchorKey, from);
	if (diff === null || diff <= 0) return anchorKey;
	const n = Math.max(1, Math.floor(rule.interval || 1));
	const period = freq === 'daily' ? n : 7 * n;
	const steps = Math.floor(diff / period) - 1; // 留一整个周期余量，绝不跳过 from 内的命中点
	if (steps <= 0) return anchorKey;
	const d = parseDateKey(anchorKey);
	if (!d) return anchorKey;
	d.setDate(d.getDate() + steps * period);
	return dateKey(d);
}

/**
 * 任务在 [from, to] 区间内应显示的日期（含 due 本身 + 重复展开）。
 * 大日历/HOME 小日历用它把「每周五」这类重复任务铺到每个周期格，
 * 而不是只在第一个实例的 due 那天显示（2026-11-29 用户报）。
 *
 * 规则：
 * - 无 recurrence → 只有 due（在范围内才返回）；无 due 则不显示。
 * - 已完成的重复任务 → 也只返回 due：其下一实例是独立记录（completeTask
 *   生成，due=下一周期），由那个实例继续展开，避免同一周期被两条记录重复计数。
 * - 未完成 + 有 recurrence → 从 due 反复 nextOccurrence，收集落在区间内的日期；
 *   until / 月末钳制 / 周几月号年月日都由 nextOccurrence 统一处理。
 * - **due 为空但设了重复规则**（表单里截止日可选，如「每周五 xx」）→ 以创建日
 *   为锚点展开：指定周几/月号/年月日时锚点命中才算一个周期点，否则锚点即首点。
 *   否则这类任务在日历里永远不出现（2026-11-29 第二次用户报）。
 *
 * 长历史（如 2021 年创建的每日任务查 2026 年某格）：daily/weekly 先按整周期
 * 快进，避免几千次空转；迭代上限按区间跨度算——[from,to] 内的命中点最多
 * 一天一个，spanDays+10 足够，同时兜住脏规则死循环。
 */
export function taskDatesInRange(t: TaskItem, from: string, to: string): string[] {
	if (!from || !to || from > to) return [];
	const out: string[] = [];
	if (t.done || !t.recurrence) {
		if (t.due && t.due >= from && t.due <= to) out.push(t.due);
		return out;
	}
	let anchorKey: string;
	if (t.due) {
		if (t.due > to) return out;
		if (t.due >= from) out.push(t.due);
		anchorKey = t.due;
	} else {
		anchorKey = t.createdAt > 0 ? dateKey(new Date(t.createdAt)) : todayKey();
		if (anchorKey > to) return out;
		const anchor = parseDateKey(anchorKey);
		if (anchor && anchorMatchesRule(anchor, t.recurrence) && anchorKey >= from) out.push(anchorKey);
	}
	const cursor = skipRecurrenceCursor(anchorKey, from, t.recurrence);
	const gapDays = daysBetween(anchorKey, from) ?? 0;
	const spanDays = daysBetween(from, to) ?? 0;
	// 月/年规则没快进，仍要从锚点走到 from；上限必须覆盖这段，否则老任务被截断
	const maxIter = Math.max(2000, gapDays + spanDays + 10);
	let step = cursor;
	for (let i = 0; i < maxIter; i++) {
		const next = nextOccurrence(step, t.recurrence);
		if (!next || next > to) break;
		if (next >= from) out.push(next);
		step = next;
	}
	return out;
}

/** 单日命中判定：日历格子/明细/提醒共用，语义 = taskDatesInRange(t, key, key)。 */
export function taskOccursOn(t: TaskItem, key: string): boolean {
	return taskDatesInRange(t, key, key).includes(key);
}

/**
 * 某天应在 HOME/提醒里展示的任务：排除收件箱与已完成，按重复规则展开。
 * 注意不能只看 t.due === key——无 due 的重复任务本来就没有 due 字段。
 */
export function openTasksDueOn(tasks: TaskItem[], key: string): TaskItem[] {
	return tasks.filter((t) => !t.inbox && !t.done && taskOccursOn(t, key));
}

/**
 * 无 due 的重复任务的下一个周期点（yyyy-mm-dd），供分组/任务行显示用。
 * 有 due 的任务一律返回 due 本身——保持既有分组语义，不因重复规则改动归类。
 */
export function nextTaskDate(t: TaskItem, from = todayKey()): string {
	if (t.done || !t.recurrence || t.due) return t.due || '';
	const n = Math.max(1, Math.floor(t.recurrence.interval || 1));
	const horizonDays =
		t.recurrence.freq === 'daily' ? n + 1 :
		t.recurrence.freq === 'weekly' ? 7 * n + 8 :
		t.recurrence.freq === 'monthly' ? 32 * (n + 1) :
		366 * (n + 1);
	const horizon = parseDateKey(from);
	if (!horizon) return '';
	horizon.setDate(horizon.getDate() + horizonDays);
	return taskDatesInRange(t, from, dateKey(horizon))[0] ?? '';
}

/**
 * 今天要提醒的周期点 key：有 due 时只认 due 当天；无 due 但设了重复规则时
 * 按 taskDatesInRange 判断今天是否为周期点（如「每周五」只在周五响）。
 * 不是今天 / 已完成 / 无规则 → ''。markReminderFired 必须用同一个 key。
 */
export function taskReminderKey(t: TaskItem, now: Date): string {
	if (t.done || !t.reminder) return '';
	const key = dateKey(now);
	if (t.due) return t.due === key ? key : '';
	if (!t.recurrence) return '';
	return taskDatesInRange(t, key, key).includes(key) ? key : '';
}

/** 提醒到期：当天命中周期点、有提醒时刻、已过点、且该周期点未提醒过。 */
export function reminderDue(t: TaskItem, now: Date): boolean {
	const key = taskReminderKey(t, now);
	if (!key) return false;
	const mins = parseHHmm(t.reminder!.time);
	if (mins === null) return false;
	if (t.reminder!.firedFor === key) return false;
	return now.getHours() * 60 + now.getMinutes() >= mins;
}

export function markReminderFired(t: TaskItem, due: string): void {
	if (!t.reminder) return;
	t.reminder.firedFor = due;
}

/** 子任务：父 id 合法（存在、非自己、不构成环）才能挂。 */
export function canSetParent(tasks: TaskItem[], id: string, parentId: string): boolean {
	if (!parentId) return true; // 顶层
	if (parentId === id) return false;
	const parent = tasks.find((x) => x.id === parentId);
	if (!parent) return false;
	// 沿 parentId 向上走，遇到 id = 自己 → 会成环
	const seen = new Set<string>();
	let cursor: string | undefined = parentId;
	while (cursor && !seen.has(cursor)) {
		if (cursor === id) return false;
		seen.add(cursor);
		cursor = tasks.find((x) => x.id === cursor)?.parentId;
	}
	return true;
}

/** 直接子任务列表（按优先级降序 + due 升序，与主列表一致）。 */
export function subtasksOf(tasks: TaskItem[], parentId: string): TaskItem[] {
	return tasks
		.filter((t) => t.parentId === parentId)
		.sort((a, b) => b.priority - a.priority || (a.due || '9999').localeCompare(b.due || '9999'));
}

/** 顶层任务：无 parentId 或父已不存在（旧数据/删父后悬空）。 */
export function rootTasks(tasks: TaskItem[]): TaskItem[] {
	const ids = new Set(tasks.map((t) => t.id));
	return tasks.filter((t) => !t.parentId || !ids.has(t.parentId));
}

/** 删除任务 + 悬空子任务提升为顶层（不级联删，保守）。返回被移除的 id 列表。 */
export function deleteTask(tasks: TaskItem[], id: string): string[] {
	// 只删自己；子任务提升到顶层（不级联删）
	const next = tasks.filter((t) => {
		if (t.id === id) return false;
		if (t.parentId === id) t.parentId = undefined;
		return true;
	});
	tasks.splice(0, tasks.length, ...next);
	return [id];
}

/** 列表分组（date/tag/status）统一出口：返回 {label, items}。
 * date 分组过滤掉子任务（它们渲染在父行下）；tag 分组同理；子任务只在看板里按其父所在列显示。 */
export interface TaskGroup {
	label: string;
	items: TaskItem[];
}

export function groupTasks(
	tasks: TaskItem[],
	groupBy: TasksGroupBy,
	today = todayKey(),
): TaskGroup[] {
	const roots = rootTasks(tasks);
	/** 分组用的有效日期：无 due 的重复任务取其下一个周期点（否则永远落「稍后」）。 */
	const groupDue = (t: TaskItem) => t.due || (t.done ? '' : nextTaskDate(t, today));
	const cmp = (a: TaskItem, b: TaskItem) =>
		b.priority - a.priority || (groupDue(a) || '9999').localeCompare(groupDue(b) || '9999');

	if (groupBy === 'status') {
		return STATUS_ORDER.map((s) => ({
			label: STATUS_LABELS[s],
			items: roots.filter((t) => taskStatus(t) === s).sort(cmp),
		}));
	}
	if (groupBy === 'tag') {
		const groups: TaskGroup[] = collectTags(tasks).map((tag) => ({
			label: `#${tag}`,
			items: roots.filter((t) => (t.tags ?? []).includes(tag)).sort(cmp),
		}));
		const untagged = roots.filter((t) => !(t.tags ?? []).length).sort(cmp);
		if (untagged.length) groups.push({ label: '无标签', items: untagged });
		return groups;
	}
	// date（原分组）
	const groups: TaskGroup[] = [
		{ label: '今天', items: [] },
		{ label: '明天', items: [] },
		{ label: '本周', items: [] },
		{ label: '稍后', items: [] },
		{ label: '已完成', items: [] },
	];
	for (const t of roots) {
		if (t.done) {
			groups[4].items.push(t);
			continue;
		}
		const effectiveDue = groupDue(t);
		if (!effectiveDue) {
			groups[3].items.push(t);
			continue;
		}
		const diff = daysBetween(today, effectiveDue);
		if (diff === null) groups[3].items.push(t);
		else if (diff <= 0) groups[0].items.push(t);
		else if (diff === 1) groups[1].items.push(t);
		else if (diff <= 6) groups[2].items.push(t);
		else groups[3].items.push(t);
	}
	for (const g of groups) g.items.sort(cmp);
	return groups;
}

/** 旧数据清洗：缺字段补默认、非法字段丢弃、tags 去空去重。返回新对象（不改原值）。 */
export function normalizeTask(raw: unknown): TaskItem {
	const o = (raw ?? {}) as Partial<TaskItem>;
	const priority = o.priority === 2 || o.priority === 1 || o.priority === 0 ? o.priority : 1;
	const t: TaskItem = {
		id: typeof o.id === 'string' && o.id ? o.id : genId(),
		title: typeof o.title === 'string' ? o.title : '',
		due: typeof o.due === 'string' ? o.due : '',
		priority: priority as TaskPriority,
		done: o.done === true,
		createdAt: typeof o.createdAt === 'number' ? o.createdAt : Date.now(),
	};
	if (typeof o.doneAt === 'number') t.doneAt = o.doneAt;
	if (o.inbox === true) t.inbox = true;
	if (o.status === 'todo' || o.status === 'doing' || o.status === 'done') t.status = o.status;
	else t.status = t.done ? 'done' : 'todo';
	if (Array.isArray(o.tags)) t.tags = [...new Set(o.tags.filter((x): x is string => typeof x === 'string' && !!x.trim()))];
	if (typeof o.note === 'string' && o.note) t.note = o.note;
	if (typeof o.parentId === 'string' && o.parentId) t.parentId = o.parentId;
	if (o.recurrence && (o.recurrence.freq === 'daily' || o.recurrence.freq === 'weekly' ||
		o.recurrence.freq === 'monthly' || o.recurrence.freq === 'yearly')) {
		const r = o.recurrence;
		const wd = Array.isArray(r.weekdays) ? normalizedWeekdays(r.weekdays) : [];
		const md = Array.isArray(r.monthDays) ? normalizedMonthDays(r.monthDays) : [];
		const yd = Array.isArray(r.yearDates) ? normalizedYearDates(r.yearDates) : [];
		t.recurrence = {
			freq: r.freq,
			interval: Math.max(1, Math.floor(r.interval || 1)),
			...(typeof r.until === 'string' && r.until ? { until: r.until } : {}),
			...(wd.length ? { weekdays: wd.map((js) => (js + 6) % 7).sort((a, b) => a - b) } : {}), // JS→0=周一
			...(md.length ? { monthDays: md } : {}),
			...(yd.length ? { yearDates: yd } : {}),
		};
	}
	if (o.reminder && typeof o.reminder.time === 'string' && parseHHmm(o.reminder.time) !== null) {
		t.reminder = { time: o.reminder.time, ...(o.reminder.firedFor ? { firedFor: o.reminder.firedFor } : {}) };
	}
	if (typeof o.spawnedId === 'string' && o.spawnedId) t.spawnedId = o.spawnedId;
	return t;
}
