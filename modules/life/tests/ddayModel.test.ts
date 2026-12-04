import { describe, expect, it } from 'vitest';
import { compareDDay, ddayDateLabel, ddayDays, ddayOccurrence, normalizeDDay } from '../src/ddayModel';
import type { DDayItem } from '../src/types';

function mk(patch: Partial<DDayItem> = {}): DDayItem {
	return { id: 'd1', title: '纪念日', date: '2026-03-15', ...patch };
}

const TODAY = '2026-12-04';

describe('ddayOccurrence', () => {
	it('普通条目保持原日期', () => {
		expect(ddayOccurrence(mk({ date: '2026-01-01' }), TODAY)).toBe('2026-01-01');
	});

	it('每年重复：今天/未到用今年，已过用明年', () => {
		expect(ddayOccurrence(mk({ repeatYearly: true, date: '2000-03-15' }), TODAY)).toBe('2027-03-15');
		expect(ddayOccurrence(mk({ repeatYearly: true, date: '2000-03-15' }), '2026-03-15')).toBe('2026-03-15');
		expect(ddayOccurrence(mk({ repeatYearly: true, date: '2000-03-15' }), '2026-01-01')).toBe('2026-03-15');
	});

	it('2/29 在平年落到 2/28', () => {
		expect(ddayOccurrence(mk({ repeatYearly: true, date: '2000-02-29' }), TODAY)).toBe('2027-02-28');
	});
});

describe('ddayDays / label', () => {
	it('下一次到期日天数', () => {
		expect(ddayDays(mk({ repeatYearly: true, date: '2000-03-15' }), TODAY)).toBe(101);
		expect(ddayDays(mk({ date: TODAY }), TODAY)).toBe(0);
	});

	it('每年重复的原始日期文案', () => {
		expect(ddayDateLabel(mk({ repeatYearly: true, date: '2000-03-05' }))).toBe('每年 3 月 5 日');
		expect(ddayDateLabel(mk({ date: '2026-12-31' }))).toBe('2026-12-31');
	});
});

describe('compareDDay', () => {
	it('置顶优先，然后未来近→远、过去近→远', () => {
		const today = mk({ id: 'a', title: '今天', date: TODAY });
		const tomorrow = mk({ id: 'b', title: '明天', date: '2026-12-05' });
		const past = mk({ id: 'c', title: '昨天', date: '2026-12-03' });
		const pinned = mk({ id: 'd', title: '置顶', date: '2027-01-01', pinned: true });
		const sorted = [past, tomorrow, pinned, today].sort((a, b) => compareDDay(a, b, TODAY));
		expect(sorted.map((x) => x.id)).toEqual(['d', 'a', 'b', 'c']);
	});
});

describe('normalizeDDay', () => {
	it('清洗非法日期/空标题，保留新字段', () => {
		const d = normalizeDDay({
			id: 'x',
			title: ' 生日 ',
			date: 'bad',
			emoji: '🎂',
			note: ' 记得买蛋糕 ',
			repeatYearly: true,
			pinned: true,
		});
		expect(d.id).toBe('x');
		expect(d.title).toBe('生日');
		expect(d.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(d.emoji).toBe('🎂');
		expect(d.note).toBe('记得买蛋糕');
		expect(d.repeatYearly).toBe(true);
		expect(d.pinned).toBe(true);
	});
});
