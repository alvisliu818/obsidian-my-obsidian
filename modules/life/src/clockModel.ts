/**
 * 世界时钟纯逻辑（2026-12-04）：按 IANA 时区取当地时分/日期/UTC 偏移。
 * 不 import obsidian；时区数据由运行环境 ICU 提供。
 */
import type { ClockCity } from './types';
import { dateKey, daysBetween, genId } from './util';

export interface CityClockTime {
	/** HH:mm:ss */
	time: string;
	/** yyyy-mm-dd */
	date: string;
	/** 周几（周一…周日） */
	weekday: string;
	/** UTC+8 / UTC-5:30 */
	offset: string;
	/** 相对本地日期的天数差（-1 昨天,0 今天,1 明天） */
	dayDiff: number;
}

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function isValidTimeZone(tz: string): boolean {
	if (!tz) return false;
	try {
		new Intl.DateTimeFormat('zh-CN', { timeZone: tz }).format(new Date());
		return true;
	} catch {
		return false;
	}
}

/** 取某时区在 now 时刻的墙钟信息；非法时区返回 null。 */
export function cityClockTime(now: Date, tz: string): CityClockTime | null {
	if (!isValidTimeZone(tz)) return null;
	try {
		const parts = new Intl.DateTimeFormat('zh-CN', {
			timeZone: tz,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hourCycle: 'h23',
		}).formatToParts(now);
		const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '0';
		const year = Number(get('year'));
		const month = Number(get('month'));
		const day = Number(get('day'));
		const hour = Number(get('hour'));
		const minute = Number(get('minute'));
		const second = Number(get('second'));
		const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
		const py = new Date(year, month - 1, day);
		const weekday = WEEKDAYS[(py.getDay() + 6) % 7] ?? '';
		// 目标墙钟按 UTC 解释 - 真实 UTC 时刻 = 时区偏移
		const offsetMin = Math.round((Date.UTC(year, month - 1, day, hour, minute, second) - now.getTime()) / 60000);
		const sign = offsetMin >= 0 ? '+' : '-';
		const abs = Math.abs(offsetMin);
		const oh = Math.floor(abs / 60);
		const om = abs % 60;
		return {
			time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`,
			date,
			weekday,
			offset: `UTC${sign}${oh}${om ? ':' + String(om).padStart(2, '0') : ''}`,
			dayDiff: daysBetween(dateKey(now), date) ?? 0,
		};
	} catch {
		return null;
	}
}

/** 常用城市预设（可重复添加不同城市，同一时区允许）。 */
export const CLOCK_CITY_PRESETS: Array<{ name: string; tz: string }> = [
	{ name: '北京', tz: 'Asia/Shanghai' },
	{ name: '香港', tz: 'Asia/Hong_Kong' },
	{ name: '东京', tz: 'Asia/Tokyo' },
	{ name: '首尔', tz: 'Asia/Seoul' },
	{ name: '新加坡', tz: 'Asia/Singapore' },
	{ name: '曼谷', tz: 'Asia/Bangkok' },
	{ name: '迪拜', tz: 'Asia/Dubai' },
	{ name: '伦敦', tz: 'Europe/London' },
	{ name: '巴黎', tz: 'Europe/Paris' },
	{ name: '柏林', tz: 'Europe/Berlin' },
	{ name: '莫斯科', tz: 'Europe/Moscow' },
	{ name: '纽约', tz: 'America/New_York' },
	{ name: '芝加哥', tz: 'America/Chicago' },
	{ name: '洛杉矶', tz: 'America/Los_Angeles' },
	{ name: '悉尼', tz: 'Australia/Sydney' },
	{ name: '奥克兰', tz: 'Pacific/Auckland' },
];

export function normalizeClockCities(raw: unknown): ClockCity[] {
	if (!Array.isArray(raw)) return [];
	const out: ClockCity[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const o = item as Record<string, unknown>;
		const tz = typeof o.tz === 'string' ? o.tz : '';
		if (!isValidTimeZone(tz) || seen.has(tz)) continue;
		seen.add(tz);
		out.push({
			id: typeof o.id === 'string' && o.id ? o.id : genId(),
			name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 24) : tz.split('/').pop() || tz,
			tz,
		});
	}
	return out.slice(0, 12);
}
