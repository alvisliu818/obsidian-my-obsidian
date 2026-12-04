import { describe, expect, it } from 'vitest';
import { buildIcs, foldLine, parseIcs, parseIcsDate, unfold } from '../src/ical';
import type { DDayItem, PlanItem } from '../src/types';

const plan = (over: Partial<PlanItem> = {}): PlanItem => ({
	id: 'p1',
	date: '2026-12-05',
	title: '评审会',
	done: false,
	...over,
});

const dday = (over: Partial<DDayItem> = {}): DDayItem => ({
	id: 'd1',
	date: '2027-01-01',
	title: '元旦',
	...over,
});

describe('iCalendar 读写', () => {
	it('带时间的计划导出 DTSTART/DURATION，全天计划用 VALUE=DATE', () => {
		const text = buildIcs([plan({ time: '09:30' }), plan({ id: 'p2', date: '2026-12-06', title: '读书' })], []);
		expect(text).toContain('DTSTART:20261205T093000');
		expect(text).toContain('DURATION:PT30M');
		expect(text).toContain('DTSTART;VALUE=DATE:20261206');
		expect(text.startsWith('BEGIN:VCALENDAR')).toBe(true);
		expect(text.trimEnd().endsWith('END:VCALENDAR')).toBe(true);
	});

	it('倒数日导出全天 + 每年重复 + 自定义标记', () => {
		const text = buildIcs([], [dday({ repeatYearly: true, emoji: '🎂' })]);
		expect(text).toContain('DTSTART;VALUE=DATE:20270101');
		expect(text).toContain('RRULE:FREQ=YEARLY');
		expect(text).toContain('SUMMARY:🎂元旦');
		expect(text).toContain('X-LIFE-DDAY:TRUE');
	});

	it('导出再解析能还原字段（计划带时间、倒数日每年重复）', () => {
		const text = buildIcs(
			[plan({ time: '09:30' }), plan({ id: 'p2', date: '2026-12-06', title: '读书' })],
			[dday({ repeatYearly: true })],
		);
		const events = parseIcs(text);
		expect(events).toHaveLength(3);
		const timed = events.find((e) => e.summary === '评审会')!;
		expect(timed.date).toBe('2026-12-05');
		expect(timed.time).toBe('09:30');
		const allDay = events.find((e) => e.summary === '读书')!;
		expect(allDay.time).toBe('');
		const yearly = events.find((e) => e.summary === '元旦')!;
		expect(yearly.yearly).toBe(true);
		expect(yearly.dday).toBe(true);
	});

	it('折行与展开：长行按 75 字节折开后再拼回', () => {
		const long = `SUMMARY:${'很长的标题'.repeat(20)}`;
		const folded = foldLine(long);
		expect(folded.length).toBeGreaterThan(1);
		expect(folded.slice(1).every((l) => l.startsWith(' '))).toBe(true);
		expect(unfold(folded.join('\r\n')).join('')).toBe(long);
	});

	it('解析带参数、UTC 与非法值的 DTSTART', () => {
		expect(parseIcsDate('20261204')).toEqual({ date: '2026-12-04', time: '' });
		expect(parseIcsDate('20261204T090000')).toEqual({ date: '2026-12-04', time: '09:00' });
		expect(parseIcsDate(';VALUE=DATE:20261204')?.date).toBe('2026-12-04');
		const utc = parseIcsDate('20261204T010000Z');
		expect(utc?.date).toMatch(/2026-12-0[34]/);
		expect(parseIcsDate('2026-12-04')).toBeNull();
	});

	it('解析第三方 ics：忽略未知属性，缺标题给占位', () => {
		const text = [
			'BEGIN:VCALENDAR',
			'BEGIN:VEVENT',
			'UID:abc@example.com',
			'DTSTART:20261210T140000',
			'END:VEVENT',
			'BEGIN:VEVENT',
			'DTSTART;VALUE=DATE:20261211',
			'SUMMARY:团队日',
			'END:VEVENT',
			'END:VCALENDAR',
		].join('\r\n');
		const events = parseIcs(text);
		expect(events).toHaveLength(2);
		expect(events[0].summary).toBe('（无标题）');
		expect(events[0].time).toBe('14:00');
		expect(events[1].summary).toBe('团队日');
		expect(events[1].uid).toMatch(/imported-/);
	});

	it('转义逗号分号换行', () => {
		const text = buildIcs([plan({ title: 'A,B;C', note: '第一行\n第二行' })], []);
		const parsed = parseIcs(text)[0];
		expect(parsed.summary).toBe('A,B;C');
	});
});
