import { describe, expect, it } from 'vitest';
import {
	canSetParent,
	collectTags,
	completeTask,
	deleteTask,
	groupTasks,
	formatYearDates,
	markReminderFired,
	matchTagFilter,
	parseMonthDaysInput,
	nextOccurrence,
	nextTaskDate,
	normalizeTask,
	openTasksDueOn,
	parseHHmm,
	parseTags,
	reminderDue,
	rootTasks,
	setTaskDone,
	setTaskStatus,
	subtasksOf,
	taskDatesInRange,
	taskReminderKey,
	taskStatus,
	parseWeekdaysInput,
	parseYearDatesInput,
} from '../src/taskModel';
import type { TaskItem } from '../src/types';

function mk(patch: Partial<TaskItem> = {}): TaskItem {
	return {
		id: Math.random().toString(36).slice(2),
		title: '任务',
		due: '',
		priority: 1,
		done: false,
		createdAt: 0,
		...patch,
	};
}

describe('parseHHmm / parseTags', () => {
	it('时刻解析边界', () => {
		expect(parseHHmm('9:05')).toBe(545);
		expect(parseHHmm('23:59')).toBe(1439);
		expect(parseHHmm('24:00')).toBeNull();
		expect(parseHHmm('12:60')).toBeNull();
		expect(parseHHmm('bad')).toBeNull();
	});
	it('标签多种分隔符 + 去重', () => {
		expect(parseTags('工作, 家庭、紧急;紧急 阅读')).toEqual(['工作', '家庭', '紧急', '阅读']);
		expect(parseTags('')).toEqual([]);
	});
	it('collectTags 排序去重', () => {
		expect(collectTags([mk({ tags: ['b', 'a'] }), mk({ tags: ['a', 'c'] })])).toEqual(['a', 'b', 'c']);
	});
	it('标签筛选子集语义', () => {
		const t = mk({ tags: ['工作', '紧急'] });
		expect(matchTagFilter(t, '')).toBe(true);
		expect(matchTagFilter(t, '工作')).toBe(true);
		expect(matchTagFilter(t, '其他')).toBe(false);
	});
});

describe('表单 parse helpers', () => {
	it('周几 chips 串解析', () => {
		expect(parseWeekdaysInput('0,2,4')).toEqual([0, 2, 4]);
		expect(parseWeekdaysInput('6,0,2,2')).toEqual([0, 2, 6]);
		expect(parseWeekdaysInput('')).toEqual([]);
	});
	it('月号 chips 串解析', () => {
		expect(parseMonthDaysInput('1,15,31')).toEqual([1, 15, 31]);
		expect(parseMonthDaysInput('99,-1,abc,5')).toEqual([5]);
	});
	it('年月日文本解析与回写', () => {
		const dates = parseYearDatesInput('3-15, 12/25, bad, 13-1');
		expect(dates).toEqual([{ month: 3, day: 15 }, { month: 12, day: 25 }]);
		expect(formatYearDates(dates)).toBe('3-15,12-25');
	});
});

describe('done ↔ status 同步', () => {
	it('setTaskDone 双向维护 status', () => {
		const t = mk();
		setTaskDone(t, true);
		expect(t.done).toBe(true);
		expect(t.status).toBe('done');
		expect(t.doneAt).toBeGreaterThan(0);
		setTaskDone(t, false);
		expect(taskStatus(t)).toBe('todo');
		expect(t.doneAt).toBeUndefined();
	});
	it('setTaskStatus 从 done 拉回未完成', () => {
		const t = mk({ done: true, status: 'done', doneAt: 1 });
		setTaskStatus(t, 'doing');
		expect(t.done).toBe(false);
		expect(t.doneAt).toBeUndefined();
		expect(taskStatus(t)).toBe('doing');
	});
	it('旧数据无 status 按 done 推导', () => {
		expect(taskStatus(mk({ done: true }))).toBe('done');
		expect(taskStatus(mk())).toBe('todo');
	});
});

describe('nextOccurrence 重复规则', () => {
	it('天/周/月/年 + interval', () => {
		expect(nextOccurrence('2026-01-10', { freq: 'daily', interval: 2 })).toBe('2026-01-12');
		expect(nextOccurrence('2026-01-10', { freq: 'weekly', interval: 1 })).toBe('2026-01-17');
		expect(nextOccurrence('2026-01-10', { freq: 'monthly', interval: 1 })).toBe('2026-02-10');
		expect(nextOccurrence('2026-01-10', { freq: 'yearly', interval: 1 })).toBe('2027-01-10');
	});
	it('月末钳制与闰年 2/29', () => {
		expect(nextOccurrence('2026-01-31', { freq: 'monthly', interval: 1 })).toBe('2026-02-28');
		expect(nextOccurrence('2024-01-31', { freq: 'monthly', interval: 1 })).toBe('2024-02-29');
		expect(nextOccurrence('2024-02-29', { freq: 'yearly', interval: 1 })).toBe('2025-02-28');
	});
	it('until 终止 / 非法规则 / 无 due', () => {
		expect(nextOccurrence('2026-01-10', { freq: 'daily', interval: 1, until: '2026-01-10' })).toBe('');
		expect(nextOccurrence('', { freq: 'daily', interval: 1 })).toBe('');
		expect(nextOccurrence('2026-01-10', { freq: 'weekly', interval: 0 })).toBe('2026-01-17');
	});
});

describe('nextOccurrence 指定周几/月号/年月日', () => {
	// 2026-01-05 是周一；2026-01-10 是周六
	it('每周一三五（0=周一/2=周三/4=周五）', () => {
		const rule = { freq: 'weekly' as const, interval: 1, weekdays: [0, 2, 4] };
		// 周一 1/5 → 周三 1/7
		expect(nextOccurrence('2026-01-05', rule)).toBe('2026-01-07');
		// 周三 1/7 → 周五 1/9
		expect(nextOccurrence('2026-01-07', rule)).toBe('2026-01-09');
		// 周五 1/9 → 下周一 1/12
		expect(nextOccurrence('2026-01-09', rule)).toBe('2026-01-12');
	});
	it('每周日（6）+ interval=2 隔周', () => {
		const rule = { freq: 'weekly' as const, interval: 2, weekdays: [6] };
		// due 1/4 周日(第0周) → 隔周周日 1/18（1/11 是第1周，跳过）
		expect(nextOccurrence('2026-01-04', rule)).toBe('2026-01-18');
	});
	it('每月 1 号与 15 号', () => {
		const rule = { freq: 'monthly' as const, interval: 1, monthDays: [1, 15] };
		expect(nextOccurrence('2026-01-02', rule)).toBe('2026-01-15');
		expect(nextOccurrence('2026-01-15', rule)).toBe('2026-02-01');
		// 31 号：2 月钳到 28 号
		expect(nextOccurrence('2026-01-31', { ...rule, monthDays: [31] })).toBe('2026-02-28');
	});
	it('每月 1 号 interval=2 隔月', () => {
		const rule = { freq: 'monthly' as const, interval: 2, monthDays: [1] };
		expect(nextOccurrence('2026-01-01', rule)).toBe('2026-03-01');
	});
	it('每年 3/15', () => {
		const rule = { freq: 'yearly' as const, interval: 1, yearDates: [{ month: 3, day: 15 }] };
		expect(nextOccurrence('2026-01-01', rule)).toBe('2026-03-15');
		expect(nextOccurrence('2026-03-15', rule)).toBe('2027-03-15');
	});
	it('每年 2/29 平年落 2/28，interval=2', () => {
		const rule = { freq: 'yearly' as const, interval: 2, yearDates: [{ month: 2, day: 29 }] };
		// 2024 闰年 2/29 → 下个「第 2 年」2026（平年）2/28
		expect(nextOccurrence('2024-02-29', rule)).toBe('2026-02-28');
	});
	it('yearDates 多日期按时间顺序推进', () => {
		const rule = {
			freq: 'yearly' as const,
			interval: 1,
			yearDates: [{ month: 12, day: 25 }, { month: 3, day: 15 }],
		};
		expect(nextOccurrence('2026-01-01', rule)).toBe('2026-03-15');
		expect(nextOccurrence('2026-03-15', rule)).toBe('2026-12-25');
	});
	it('指定天越过 until 返回空', () => {
		const rule = { freq: 'weekly' as const, interval: 1, weekdays: [0], until: '2026-01-06' };
		expect(nextOccurrence('2026-01-05', rule)).toBe('');
	});
	it('normalizeTask 保留并清洗指定天字段', () => {
		const raw = {
			id: 'x', title: 't', due: '', priority: 1, done: false, createdAt: 1,
			recurrence: {
				freq: 'weekly', interval: 1, weekdays: [0, 2, 2, 9, -1],
				monthDays: [1, 15, 99], yearDates: [{ month: 3, day: 15 }, { month: 13, day: 1 }],
			},
		};
		const t = normalizeTask(raw);
		expect(t.recurrence?.weekdays).toEqual([0, 2]);
		expect(t.recurrence?.monthDays).toEqual([1, 15]);
		expect(t.recurrence?.yearDates).toEqual([{ month: 3, day: 15 }]);
	});
});

describe('taskDatesInRange 重复任务日历展开', () => {
	it('非重复任务只有 due，且受区间裁剪', () => {
		const t = mk({ due: '2026-12-04' });
		expect(taskDatesInRange(t, '2026-12-01', '2026-12-31')).toEqual(['2026-12-04']);
		expect(taskDatesInRange(t, '2026-12-10', '2026-12-31')).toEqual([]);
	});
	it('每周五任务铺满区间内每个周五', () => {
		// 2026-12-04 是周五
		const t = mk({ due: '2026-12-04', recurrence: { freq: 'weekly', interval: 1, weekdays: [4] } });
		expect(taskDatesInRange(t, '2026-12-01', '2026-12-31')).toEqual([
			'2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25',
		]);
	});
	it('已完成重复任务只在 due 显示（下一实例独立展开，避免重复计数）', () => {
		const t = mk({
			due: '2026-12-04', done: true,
			recurrence: { freq: 'weekly', interval: 1, weekdays: [4] },
		});
		expect(taskDatesInRange(t, '2026-12-01', '2026-12-31')).toEqual(['2026-12-04']);
	});
	it('until 到点后不再展开', () => {
		const t = mk({
			due: '2026-12-04',
			recurrence: { freq: 'weekly', interval: 1, weekdays: [4], until: '2026-12-11' },
		});
		expect(taskDatesInRange(t, '2026-12-01', '2026-12-31')).toEqual(['2026-12-04', '2026-12-11']);
	});
	it('区间不从 due 开始时只返回区间内的周期点', () => {
		const t = mk({ due: '2026-12-04', recurrence: { freq: 'daily', interval: 1 } });
		expect(taskDatesInRange(t, '2026-12-10', '2026-12-12')).toEqual(['2026-12-10', '2026-12-11', '2026-12-12']);
	});
	it('无 due 的每周五任务以创建日为锚点铺到后续周五', () => {
		const t = mk({
			createdAt: new Date(2026, 10, 29, 12, 0).getTime(), // 2026-11-29 周日
			recurrence: { freq: 'weekly', interval: 1, weekdays: [4] },
		});
		expect(taskDatesInRange(t, '2026-12-01', '2026-12-31')).toEqual([
			'2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25',
		]);
	});
	it('无 due 且创建日命中周几时，创建日自身也是周期点', () => {
		const t = mk({
			createdAt: new Date(2026, 11, 4, 12, 0).getTime(), // 2026-12-04 周五
			recurrence: { freq: 'weekly', interval: 1, weekdays: [4] },
		});
		expect(taskDatesInRange(t, '2026-12-01', '2026-12-12')).toEqual(['2026-12-04', '2026-12-11']);
	});
	it('无 due 的每 N 天任务以创建日为第一个周期点', () => {
		const t = mk({
			createdAt: new Date(2026, 11, 1, 12, 0).getTime(),
			recurrence: { freq: 'daily', interval: 2 },
		});
		expect(taskDatesInRange(t, '2026-12-01', '2026-12-06')).toEqual([
			'2026-12-01', '2026-12-03', '2026-12-05',
		]);
	});
	it('无 due 且无重复规则的任务不出现在日历里', () => {
		expect(taskDatesInRange(mk(), '2026-12-01', '2026-12-31')).toEqual([]);
	});
	it('长历史每日任务（锚点 5 年前）不在 2000 次上限处截断', () => {
		const t = mk({ due: '2021-01-01', recurrence: { freq: 'daily', interval: 1 } });
		// 2021-01-01 → 2026-12-04 超 2100 天，旧实现 2000 次迭代达不到
		expect(taskDatesInRange(t, '2026-12-02', '2026-12-04')).toEqual([
			'2026-12-02', '2026-12-03', '2026-12-04',
		]);
	});
	it('跨年快进不改变每 2 周的周相位', () => {
		// 两个任务相位相同，仅锚点远近不同 → 同一区间结果必须一致
		const near = mk({ due: '2026-11-20', recurrence: { freq: 'weekly', interval: 2, weekdays: [4] } });
		const far = mk({ due: '2026-01-02', recurrence: { freq: 'weekly', interval: 2, weekdays: [4] } });
		const range = taskDatesInRange(near, '2026-12-01', '2027-01-31');
		expect(range.length).toBeGreaterThan(0);
		expect(taskDatesInRange(far, '2026-12-01', '2027-01-31')).toEqual(range);
	});
	it('月末钳制类规则（每月 31 号）长历史仍正确展开', () => {
		const t = mk({ due: '2021-01-31', recurrence: { freq: 'monthly', interval: 1, monthDays: [31] } });
		expect(taskDatesInRange(t, '2026-11-01', '2026-12-31')).toEqual([
			'2026-11-30', '2026-12-31',
		]);
	});
});

describe('openTasksDueOn 今日任务', () => {
	it('无 due 的每周五任务在周五命中', () => {
		const friday = mk({
			id: 'fri',
			createdAt: new Date(2026, 10, 29, 12, 0).getTime(),
			recurrence: { freq: 'weekly', interval: 1, weekdays: [4] },
		});
		expect(openTasksDueOn([friday], '2026-12-04').map((t) => t.id)).toEqual(['fri']);
		expect(openTasksDueOn([friday], '2026-12-05')).toEqual([]);
	});
	it('排除收件箱与已完成，保留 due 当天任务', () => {
		const inbox = mk({ id: 'inbox', inbox: true, due: '2026-12-04' });
		const done = mk({ id: 'done', done: true, due: '2026-12-04' });
		const due = mk({ id: 'due', due: '2026-12-04' });
		expect(openTasksDueOn([inbox, done, due], '2026-12-04').map((t) => t.id)).toEqual(['due']);
	});
});

describe('completeTask 完成与重复生成', () => {
	it('普通任务只切 done', () => {
		const tasks = [mk({ due: '2026-01-10' })];
		expect(completeTask(tasks, tasks[0].id).changed).toBe(true);
		expect(tasks).toHaveLength(1);
		expect(tasks[0].done).toBe(true);
	});
	it('重复任务完成 → 生成下一实例，继承字段', () => {
		const parent = mk({
			title: '周报',
			due: '2026-01-10',
			tags: ['工作'],
			note: '记得发群里',
			priority: 2,
			recurrence: { freq: 'weekly', interval: 1 },
			reminder: { time: '09:00' },
		});
		const tasks = [parent];
		const r = completeTask(tasks, parent.id);
		expect(r.changed).toBe(true);
		expect(r.next).toBeDefined();
		expect(tasks).toHaveLength(2);
		expect(tasks[0].done).toBe(true);
		expect(tasks[1]).toMatchObject({
			title: '周报',
			due: '2026-01-17',
			tags: ['工作'],
			note: '记得发群里',
			priority: 2,
			done: false,
		});
		expect(tasks[1].id).not.toBe(parent.id);
		expect(tasks[1].recurrence).toEqual({ freq: 'weekly', interval: 1 });
	});
	it('撤销完成 → 回收派生实例', () => {
		const parent = mk({ title: '喝水', due: '2026-01-10', recurrence: { freq: 'daily', interval: 1 } });
		const tasks = [parent];
		completeTask(tasks, parent.id);
		expect(tasks).toHaveLength(2);
		const removed: string[] = [];
		completeTask(tasks, parent.id, (ids) => removed.push(...ids));
		expect(removed).toHaveLength(1);
		expect(tasks[0].done).toBe(false);
	});
	it('日历勾选展开日：下一实例从该格推进，而非从原始 due', () => {
		const parent = mk({ due: '2026-12-04', recurrence: { freq: 'weekly', interval: 1, weekdays: [4] } });
		const tasks = [parent];
		const r = completeTask(tasks, parent.id, undefined, '2026-12-18');
		expect(r.next?.due).toBe('2026-12-25'); // 从 12/18 推进，不是 12/11
	});
	it('until 到点后不再生成', () => {
		const parent = mk({
			due: '2026-01-10',
			recurrence: { freq: 'daily', interval: 1, until: '2026-01-10' },
		});
		const tasks = [parent];
		completeTask(tasks, parent.id);
		expect(tasks).toHaveLength(1);
	});
});

describe('reminderDue 提醒到期', () => {
	it('当日过点且未提醒 → 到期', () => {
		const t = mk({ due: '2026-01-10', reminder: { time: '09:00' } });
		expect(reminderDue(t, new Date(2026, 0, 10, 10, 0))).toBe(true);
		expect(reminderDue(t, new Date(2026, 0, 10, 8, 0))).toBe(false);
		expect(reminderDue(t, new Date(2026, 0, 11, 10, 0))).toBe(false);
	});
	it('完成后 / 已提醒过不再响', () => {
		const t = mk({ due: '2026-01-10', reminder: { time: '09:00' }, done: true });
		expect(reminderDue(t, new Date(2026, 0, 10, 10, 0))).toBe(false);
		t.done = false;
		markReminderFired(t, '2026-01-10');
		expect(reminderDue(t, new Date(2026, 0, 10, 10, 0))).toBe(false);
	});
	it('非法时刻/无 due 且无规则不提醒', () => {
		expect(reminderDue(mk({ due: '2026-01-10', reminder: { time: '99:00' } }), new Date(2026, 0, 10, 10))).toBe(false);
		expect(reminderDue(mk({ reminder: { time: '09:00' } }), new Date(2026, 0, 10, 10))).toBe(false);
	});
	it('无 due 的每周五任务只在周五过点提醒，同日不重弹、下周五再响', () => {
		const t = mk({
			createdAt: new Date(2026, 10, 29, 12, 0).getTime(),
			recurrence: { freq: 'weekly', interval: 1, weekdays: [4] },
			reminder: { time: '21:00' },
		});
		const fri = new Date(2026, 11, 4, 21, 0); // 2026-12-04 周五
		expect(reminderDue(t, new Date(2026, 11, 3, 21, 0))).toBe(false);
		expect(reminderDue(t, new Date(2026, 11, 4, 20, 59))).toBe(false);
		expect(reminderDue(t, fri)).toBe(true);
		markReminderFired(t, taskReminderKey(t, fri));
		expect(reminderDue(t, fri)).toBe(false);
		expect(reminderDue(t, new Date(2026, 11, 11, 21, 0))).toBe(true);
	});
});

describe('父子任务与环路', () => {
	it('canSetParent 拒绝自己与后代', () => {
		const a = mk({ id: 'a' });
		const b = mk({ id: 'b', parentId: 'a' });
		const c = mk({ id: 'c', parentId: 'b' });
		const tasks = [a, b, c];
		expect(canSetParent(tasks, 'a', 'c')).toBe(false); // a 挂到自己的后代
		expect(canSetParent(tasks, 'a', 'a')).toBe(false);
		expect(canSetParent(tasks, 'b', 'b')).toBe(false);
		expect(canSetParent(tasks, 'c', 'a')).toBe(true);
		expect(canSetParent(tasks, 'c', 'not-exist')).toBe(false);
	});
	it('subtasksOf / rootTasks', () => {
		const a = mk({ id: 'a' });
		const b = mk({ id: 'b', parentId: 'a' });
		const orphan = mk({ id: 'o', parentId: 'gone' });
		const tasks = [a, b, orphan];
		expect(subtasksOf(tasks, 'a').map((t) => t.id)).toEqual(['b']);
		expect(rootTasks(tasks).map((t) => t.id)).toEqual(['a', 'o']);
	});
	it('deleteTask 删父提升子', () => {
		const a = mk({ id: 'a' });
		const b = mk({ id: 'b', parentId: 'a' });
		const tasks = [a, b];
		expect(deleteTask(tasks, 'a')).toEqual(['a']);
		expect(tasks).toHaveLength(1);
		expect(tasks[0].parentId).toBeUndefined();
	});
});

describe('groupTasks 分组', () => {
	it('date 分组按到期落格，子任务不单列', () => {
		const today = '2026-01-10';
		const tasks = [
			mk({ id: 'a', due: '2026-01-10' }),
			mk({ id: 'b', due: '2026-01-11' }),
			mk({ id: 'c', due: '' }),
			mk({ id: 'd', done: true }),
			mk({ id: 'e', parentId: 'a', due: '2026-01-10' }),
		];
		const groups = groupTasks(tasks, 'date', today);
		expect(groups.map((g) => g.items.length)).toEqual([1, 1, 0, 1, 1]);
	});
	it('tag 分组含无标签组', () => {
		const tasks = [mk({ tags: ['工作'] }), mk({ tags: ['工作', '紧急'] }), mk({ tags: [] })];
		const groups = groupTasks(tasks, 'tag');
		expect(groups.map((g) => g.label)).toEqual(['#工作', '#紧急', '无标签']);
		expect(groups[0].items).toHaveLength(2);
	});
	it('status 分组三列', () => {
		const tasks = [mk(), mk({ status: 'doing' }), mk({ done: true })];
		const groups = groupTasks(tasks, 'status');
		expect(groups.map((g) => g.label)).toEqual(['待办', '进行中', '已完成']);
		expect(groups.map((g) => g.items.length)).toEqual([1, 1, 1]);
	});
	it('无 due 的每周五任务按下一个周五落格，不再永远「稍后」', () => {
		const today = '2026-01-09'; // 周五
		const tasks = [
			mk({ id: 'fri', createdAt: new Date(2026, 0, 5, 12).getTime(), recurrence: { freq: 'weekly', interval: 1, weekdays: [4] } }),
			mk({ id: 'sat', createdAt: new Date(2026, 0, 5, 12).getTime(), recurrence: { freq: 'weekly', interval: 1, weekdays: [5] } }),
		];
		const groups = groupTasks(tasks, 'date', today);
		expect(groups.map((g) => g.items.map((t) => t.id))).toEqual([
			['fri'], ['sat'], [], [], [],
		]);
	});
});

describe('nextTaskDate 下一个周期点', () => {
	it('无 due 每周五任务返回今天之后的第一个周五', () => {
		const t = mk({
			createdAt: new Date(2026, 10, 29, 12).getTime(), // 周日
			recurrence: { freq: 'weekly', interval: 1, weekdays: [4] },
		});
		expect(nextTaskDate(t, '2026-12-04')).toBe('2026-12-04');
		expect(nextTaskDate(t, '2026-12-05')).toBe('2026-12-11');
	});
	it('有 due 的任务返回 due 本身，不改写分组语义', () => {
		const t = mk({ due: '2026-01-01', recurrence: { freq: 'weekly', interval: 1, weekdays: [4] } });
		expect(nextTaskDate(t, '2026-12-01')).toBe('2026-01-01');
	});
	it('无规则/已完成返回空或 due', () => {
		expect(nextTaskDate(mk(), '2026-12-01')).toBe('');
		const done = mk({ done: true, recurrence: { freq: 'daily', interval: 1 } });
		expect(nextTaskDate(done, '2026-12-01')).toBe('');
	});
});

describe('normalizeTask 旧数据兼容', () => {
	it('裸旧任务补齐新字段', () => {
		const t = normalizeTask({ id: 'x', title: '旧任务', due: '', priority: 1, done: false, createdAt: 1 });
		expect(t.status).toBe('todo');
		expect(t.tags).toBeUndefined();
		expect(t.done).toBe(false);
	});
	it('脏字段回落默认', () => {
		const t = normalizeTask({ id: '', title: 1, priority: 9, done: 'yes', tags: ['a', '', 3], reminder: { time: '99:00' } });
		expect(t.id).toBeTruthy();
		expect(t.title).toBe('');
		expect(t.priority).toBe(1);
		expect(t.done).toBe(false);
		expect(t.tags).toEqual(['a']);
		expect(t.reminder).toBeUndefined();
	});
});
