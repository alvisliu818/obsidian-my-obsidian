import { describe, expect, it } from 'vitest';
import {
	habitBestStreak,
	habitCount,
	habitDueOn,
	habitHeatmap,
	habitIsDone,
	habitMilestoneCrossed,
	habitNextMilestone,
	habitScheduleLabel,
	habitStats,
	habitStreak,
	habitTarget,
	habitTodayState,
	habitWeekMet,
	incrementHabit,
	normalizeHabit,
	setHabitCount,
	setHabitSkipped,
	toggleHabit,
	decrementHabit,
} from '../src/habitModel';
import type { HabitItem } from '../src/types';

function mk(patch: Partial<HabitItem> = {}): HabitItem {
	return {
		id: 'h1',
		name: '喝水',
		start: '2026-11-01',
		logs: {},
		...patch,
	};
}

/** 2026-12-04 是周五；2026-11-30 是周一。 */
const TODAY = '2026-12-04';

describe('normalizeHabit', () => {
	it('旧数据（只有 name/start/logs）补齐默认值', () => {
		const h = normalizeHabit({ id: 'a', name: ' 背单词 ', start: '2026-11-20', logs: { '2026-11-20': true, bad: true } });
		expect(h.id).toBe('a');
		expect(h.name).toBe('背单词');
		expect(h.start).toBe('2026-11-20');
		expect(h.logs).toEqual({ '2026-11-20': true });
		expect(h.target).toBeUndefined();
		expect(h.archived).toBeUndefined();
	});

	it('非法字段被夹紧/丢弃', () => {
		const h = normalizeHabit({
			name: 'x',
			start: 'nope',
			target: 0,
			schedule: { kind: 'weekdays', weekdays: [0, 9, 2, 2] },
			counts: { '2026-12-01': '3', '2026-12-02': -1, bad: 4 },
			skips: { '2026-12-03': true, bad: true },
			archived: true,
			archivedAt: '2026-12-04',
		});
		expect(h.start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(h.target).toBeUndefined();
		expect(h.schedule).toEqual({ kind: 'weekdays', weekdays: [0, 2] });
		expect(h.counts).toEqual({ '2026-12-01': 3 });
		expect(h.skips).toEqual({ '2026-12-03': true });
		expect(h.archived).toBe(true);
		expect(h.archivedAt).toBe('2026-12-04');
	});

	it('weekly 次数夹到 1–7；空 weekdays 视为每天', () => {
		expect(normalizeHabit({ schedule: { kind: 'weekly', perWeek: 99 } }).schedule).toEqual({ kind: 'weekly', perWeek: 7 });
		expect(normalizeHabit({ schedule: { kind: 'weekdays', weekdays: [] } }).schedule).toBeUndefined();
	});
});

describe('目标次数与打卡', () => {
	it('target 缺省 1；多目标逐次 +1，达标写 logs', () => {
		const h = mk({ target: 4 });
		expect(habitTarget(h)).toBe(4);
		incrementHabit(h, TODAY);
		expect(h.counts?.[TODAY]).toBe(1);
		expect(habitIsDone(h, TODAY)).toBe(false);
		expect(habitTodayState(h, TODAY)).toBe('partial');
		incrementHabit(h, TODAY);
		incrementHabit(h, TODAY);
		expect(h.logs[TODAY]).toBeUndefined();
		incrementHabit(h, TODAY);
		expect(h.counts?.[TODAY]).toBe(4);
		expect(h.logs[TODAY]).toBe(true);
		expect(habitTodayState(h, TODAY)).toBe('done');
	});

	it('达标后再点清零；Shift 递减', () => {
		const h = mk({ target: 3 });
		toggleHabit(h, TODAY);
		expect(habitCount(h, TODAY)).toBe(3);
		toggleHabit(h, TODAY);
		expect(habitCount(h, TODAY)).toBe(0);
		expect(h.logs[TODAY]).toBeUndefined();
		incrementHabit(h, TODAY);
		incrementHabit(h, TODAY);
		decrementHabit(h, TODAY);
		expect(habitCount(h, TODAY)).toBe(1);
	});

	it('旧 logs=true 视为达标（即使没有 counts）', () => {
		const h = mk({ logs: { [TODAY]: true } });
		expect(habitIsDone(h, TODAY)).toBe(true);
		expect(habitCount(h, TODAY)).toBe(1);
	});

	it('目标调低后次数展示按新目标封顶', () => {
		const h = mk({ target: 4, logs: { [TODAY]: true }, counts: { [TODAY]: 8 } });
		expect(habitIsDone(h, TODAY)).toBe(true);
		expect(habitCount(h, TODAY)).toBe(4);
	});

	it('setHabitCount 0 同时清掉 logs 与 counts', () => {
		const h = mk();
		setHabitCount(h, TODAY, 2);
		setHabitCount(h, TODAY, 0);
		expect(h.logs[TODAY]).toBeUndefined();
		expect(h.counts?.[TODAY]).toBeUndefined();
	});
});

describe('频率与到期', () => {
	it('指定星期只在该星期到期', () => {
		const h = mk({ start: '2026-11-30', schedule: { kind: 'weekdays', weekdays: [0, 2, 4] } });
		expect(habitDueOn(h, '2026-11-30')).toBe(true); // 周一
		expect(habitDueOn(h, '2026-12-01')).toBe(false); // 周二
		expect(habitDueOn(h, '2026-12-02')).toBe(true); // 周三
		expect(habitDueOn(h, '2026-12-04')).toBe(true); // 周五
		expect(habitDueOn(h, '2026-11-29')).toBe(false); // 建立日前
	});

	it('每周 N 次每天都可打卡', () => {
		const h = mk({ schedule: { kind: 'weekly', perWeek: 3 } });
		expect(habitDueOn(h, TODAY)).toBe(true);
	});

	it('频率文案', () => {
		expect(habitScheduleLabel(mk())).toBe('每天');
		expect(habitScheduleLabel(mk({ schedule: { kind: 'weekdays', weekdays: [0, 2, 4] } }))).toBe('每周一三五');
		expect(habitScheduleLabel(mk({ schedule: { kind: 'weekdays', weekdays: [0, 1, 2, 3, 4] } }))).toBe('工作日');
		expect(habitScheduleLabel(mk({ schedule: { kind: 'weekdays', weekdays: [5, 6] } }))).toBe('周末');
		expect(habitScheduleLabel(mk({ schedule: { kind: 'weekly', perWeek: 3 } }))).toBe('每周 3 次');
	});
});

describe('连续与统计', () => {
	it('每天：跳过不断签，今天未打卡不算断', () => {
		const h = mk({
			start: '2026-12-01',
			logs: { '2026-12-01': true, '2026-12-02': true },
			skips: { '2026-12-03': true },
		});
		expect(habitStreak(h, TODAY)).toBe(2);
		setHabitCount(h, TODAY, 1);
		expect(habitStreak(h, TODAY)).toBe(3);
	});

	it('指定星期：非安排日不断签，只数到期日', () => {
		const h = mk({
			start: '2026-11-30',
			schedule: { kind: 'weekdays', weekdays: [0, 2, 4] },
			logs: { '2026-11-30': true, '2026-12-02': true, '2026-12-04': true },
		});
		expect(habitStreak(h, TODAY)).toBe(3);
	});

	it('每周 N 次：按周计连续，本周未达标不算断', () => {
		const h = mk({
			start: '2026-11-16',
			schedule: { kind: 'weekly', perWeek: 3 },
			logs: {
				'2026-11-16': true,
				'2026-11-17': true,
				'2026-11-18': true,
				'2026-11-23': true,
				'2026-11-24': true,
				'2026-11-25': true,
				'2026-11-30': true,
				'2026-12-01': true,
			},
		});
		expect(habitStreak(h, TODAY)).toBe(2);
		expect(habitStats(h, TODAY, 4 * 7).windowLabel).toBe('近 4 周');
		expect(habitStats(h, TODAY, 4 * 7).windowDue).toBe(9);
		expect(habitStats(h, TODAY, 4 * 7).windowDone).toBe(8);
	});

	it('本周目标已达成：状态 week-met，不再催打卡', () => {
		const h = mk({
			start: '2026-11-30',
			schedule: { kind: 'weekly', perWeek: 3 },
			logs: { '2026-11-30': true, '2026-12-01': true, '2026-12-02': true },
		});
		expect(habitWeekMet(h, TODAY)).toBe(true);
		expect(habitTodayState(h, TODAY)).toBe('week-met');
		expect(habitStreak(h, TODAY)).toBe(1);
		expect(habitWeekMet(mk({ schedule: { kind: 'daily' } }), TODAY)).toBe(false);
	});

	it('最长连续跨过跳过日', () => {
		const h = mk({
			start: '2026-11-29',
			logs: { '2026-11-30': true, '2026-12-01': true, '2026-12-02': true, '2026-12-04': true },
			skips: { '2026-12-03': true },
		});
		expect(habitBestStreak(h, TODAY)).toBe(4);
	});

	it('完成率分母排除跳过与非安排日', () => {
		const h = mk({
			start: '2026-12-01',
			logs: { '2026-12-01': true, '2026-12-02': true },
			skips: { '2026-12-03': true },
		});
		const s = habitStats(h, TODAY);
		expect(s.windowLabel).toBe('近 4 天');
		expect(s.windowDue).toBe(3);
		expect(s.windowDone).toBe(2);
		expect(s.rate).toBeCloseTo(2 / 3);
		expect(s.totalDays).toBe(2);
	});
});

describe('热力图与里程碑', () => {
	it('18 周 × 7 天，等级按次数比例', () => {
		const h = mk({
			start: '2026-11-01',
			target: 4,
			logs: { '2026-12-02': true },
			counts: { '2026-12-01': 2 },
			skips: { '2026-12-03': true },
		});
		const weeks = habitHeatmap(h, TODAY, 18);
		expect(weeks).toHaveLength(18);
		expect(weeks.every((w) => w.cells.length === 7)).toBe(true);
		const find = (key: string) => weeks.flatMap((w) => w.cells).find((c) => c.key === key)!;
		expect(find('2026-12-02').level).toBe(4);
		expect(find('2026-12-01').level).toBe(2);
		expect(find('2026-12-03').skipped).toBe(true);
		expect(find('2026-12-03').level).toBe(0);
		expect(find('2026-12-05').future).toBe(true);
	});

	it('跨里程碑返回最高值；没跨过返回 null', () => {
		expect(habitMilestoneCrossed(6, 7, 'day')).toBe(7);
		expect(habitMilestoneCrossed(6, 10, 'day')).toBe(7);
		expect(habitMilestoneCrossed(0, 3, 'week')).toBe(2);
		expect(habitMilestoneCrossed(8, 9, 'day')).toBeNull();
	});

	it('下一个里程碑按天/周推进', () => {
		expect(habitNextMilestone(0, 'day')).toBe(3);
		expect(habitNextMilestone(7, 'day')).toBe(14);
		expect(habitNextMilestone(0, 'week')).toBe(2);
		expect(habitNextMilestone(365, 'day')).toBeNull();
	});
});
