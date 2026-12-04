import { describe, expect, it } from 'vitest';
import { cityClockTime, isValidTimeZone, normalizeClockCities } from '../src/clockModel';
import { dateKey, daysBetween } from '../src/util';

const NOW = new Date('2026-12-04T00:00:00Z');

describe('cityClockTime', () => {
	it('东京 UTC+9', () => {
		const t = cityClockTime(NOW, 'Asia/Tokyo');
		expect(t?.time).toBe('09:00:00');
		expect(t?.date).toBe('2026-12-04');
		expect(t?.offset).toBe('UTC+9');
		expect(t?.weekday).toBe('周五');
	});

	it('纽约 UTC-5 且日期回退一天', () => {
		const t = cityClockTime(NOW, 'America/New_York');
		expect(t?.time).toBe('19:00:00');
		expect(t?.date).toBe('2026-12-03');
		expect(t?.offset).toBe('UTC-5');
		expect(t?.dayDiff).toBe(daysBetween(dateKey(NOW), '2026-12-03'));
	});

	it('非法时区返回 null', () => {
		expect(cityClockTime(NOW, 'Bad/Zone')).toBeNull();
		expect(isValidTimeZone('Asia/Shanghai')).toBe(true);
		expect(isValidTimeZone('')).toBe(false);
	});
});

describe('normalizeClockCities', () => {
	it('过滤非法/重复时区，补名称与 id', () => {
		const list = normalizeClockCities([
			{ name: '东京', tz: 'Asia/Tokyo' },
			{ name: '重复东京', tz: 'Asia/Tokyo' },
			{ name: '', tz: 'Europe/London' },
			{ name: '坏', tz: 'Bad/Zone' },
			null,
		]);
		expect(list).toHaveLength(2);
		expect(list[0]).toMatchObject({ name: '东京', tz: 'Asia/Tokyo' });
		expect(list[1].name).toBe('London');
		expect(list[0].id).toBeTruthy();
	});
});
