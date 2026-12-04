/**
 * iCalendar(.ics) 读写（2026-12-04）。
 *
 * 只覆盖 life 用得到的那一小块：VEVENT + DTSTART(全天/带时间) + SUMMARY +
 * UID + RRULE:FREQ=YEARLY（倒数日每年重复）。不做时区、不做提醒（VALARM），
 * 因为 life 自己的提醒是独立的。
 *
 * 解析侧对第三方日历宽容一些：丢掉不认识的属性，只取四个字段；折行
 * （RFC 5545 的 75 字节续行）按规范展开。
 */
import type { DDayItem, PlanItem } from './types';

export interface IcsEvent {
	uid: string;
	summary: string;
	/** yyyy-mm-dd */
	date: string;
	/** HH:MM；空 = 全天 */
	time: string;
	/** 每年重复 */
	yearly: boolean;
	/** 我们自己导出的倒数日会带这个标记，用来区分计划与倒数日 */
	dday: boolean;
}

const CRLF = '\r\n';

function pad(n: number): string {
	return String(n).padStart(2, '0');
}

/** yyyy-mm-dd → 20261204 */
function icsDate(date: string): string {
	return date.replace(/-/g, '');
}

/** HH:MM → 20261204T090000（本地时间，不带 Z，避免时区偏移） */
function icsDateTime(date: string, time: string): string {
	const [h, m] = time.split(':').map(Number);
	return `${icsDate(date)}T${pad(h || 0)}${pad(m || 0)}00`;
}

export function escapeIcsText(text: string): string {
	return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

export function unescapeIcsText(text: string): string {
	return text.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}

/** 按 RFC 5545 折行（75 字节以内；中文按字折，不追求精确字节数但保证可读）。 */
export function foldLine(line: string): string[] {
	if (line.length <= 74) return [line];
	const out: string[] = [];
	let rest = line;
	out.push(rest.slice(0, 74));
	rest = rest.slice(74);
	while (rest.length) {
		out.push(' ' + rest.slice(0, 73));
		rest = rest.slice(73);
	}
	return out;
}

export interface BuildIcsOptions {
	/** 日程 DURATION（分钟），默认 30 */
	durationMinutes?: number;
	calendarName?: string;
}

/** 计划 → 带时间的 VEVENT；倒数日 → 全天（可每年重复）的 VEVENT。 */
export function buildIcs(plans: PlanItem[], ddys: DDayItem[], options: BuildIcsOptions = {}): string {
	const duration = options.durationMinutes ?? 30;
	const lines: string[] = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'PRODID:-//obsidian-my-obsidian//life//CN',
		'CALSCALE:GREGORIAN',
		`X-WR-CALNAME:${escapeIcsText(options.calendarName ?? 'Life')}`,
	];
	const stamp = new Date();
	const stampText = `${stamp.getUTCFullYear()}${pad(stamp.getUTCMonth() + 1)}${pad(stamp.getUTCDate())}T${pad(stamp.getUTCHours())}${pad(stamp.getUTCMinutes())}${pad(stamp.getUTCSeconds())}Z`;

	for (const plan of plans) {
		if (!plan.date) continue;
		lines.push('BEGIN:VEVENT');
		lines.push(foldLine(`UID:life-plan-${plan.id}@obsidian-my-obsidian`).join(CRLF));
		lines.push(`DTSTAMP:${stampText}`);
		if (plan.time) {
			lines.push(`DTSTART:${icsDateTime(plan.date, plan.time)}`);
			lines.push(`DURATION:PT${Math.max(1, duration)}M`);
		} else {
			lines.push(`DTSTART;VALUE=DATE:${icsDate(plan.date)}`);
			lines.push(`DTEND;VALUE=DATE:${icsDate(plan.date)}`);
		}
		lines.push(foldLine(`SUMMARY:${escapeIcsText(plan.title)}`).join(CRLF));
		if (plan.note) lines.push(foldLine(`DESCRIPTION:${escapeIcsText(plan.note)}`).join(CRLF));
		if (plan.done) lines.push('STATUS:COMPLETED');
		lines.push('END:VEVENT');
	}

	for (const dday of ddys) {
		if (!dday.date) continue;
		lines.push('BEGIN:VEVENT');
		lines.push(`UID:life-dday-${dday.id}@obsidian-my-obsidian`);
		lines.push(`DTSTAMP:${stampText}`);
		lines.push(`DTSTART;VALUE=DATE:${icsDate(dday.date)}`);
		lines.push(`DTEND;VALUE=DATE:${icsDate(dday.date)}`);
		lines.push(foldLine(`SUMMARY:${escapeIcsText(`${dday.emoji ?? ''}${dday.title}`.trim())}`).join(CRLF));
		if (dday.note) lines.push(foldLine(`DESCRIPTION:${escapeIcsText(dday.note)}`).join(CRLF));
		if (dday.repeatYearly) lines.push('RRULE:FREQ=YEARLY');
		lines.push('X-LIFE-DDAY:TRUE');
		lines.push('END:VEVENT');
	}

	lines.push('END:VCALENDAR');
	return lines.join(CRLF) + CRLF;
}

// ---------------------------------------------------------------- 解析

/** 展开折行：以空格或制表符开头的行接到上一行。 */
export function unfold(text: string): string[] {
	const raw = text.split(/\r?\n/);
	const out: string[] = [];
	for (const line of raw) {
		if ((line.startsWith(' ') || line.startsWith('\t')) && out.length) {
			out[out.length - 1] += line.slice(1);
		} else {
			out.push(line);
		}
	}
	return out;
}

/** DTSTART 值 → { date, time }；支持 20261204 / 20261204T090000 / 带 Z 的 UTC。 */
export function parseIcsDate(value: string): { date: string; time: string } | null {
	const v = value.trim().replace(/^;.*?:/, '');
	const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?(Z)?$/.exec(v);
	if (!m) return null;
	const date = `${m[1]}-${m[2]}-${m[3]}`;
	if (!m[4]) return { date, time: '' };
	let hh = Number(m[4]);
	let mm = Number(m[5]);
	if (m[7] === 'Z') {
		// UTC 转本地
		const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hh, mm));
		return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
	}
	return { date, time: `${pad(hh)}:${pad(mm)}` };
}

export function parseIcs(text: string): IcsEvent[] {
	const lines = unfold(text);
	const events: IcsEvent[] = [];
	let current: Partial<IcsEvent> | null = null;
	for (const line of lines) {
		if (line === 'BEGIN:VEVENT') {
			current = { yearly: false, dday: false, time: '', summary: '', uid: '' };
			continue;
		}
		if (line === 'END:VEVENT') {
			if (current?.date) {
				events.push({
					uid: current.uid || `imported-${events.length}`,
					summary: current.summary || '（无标题）',
					date: current.date,
					time: current.time ?? '',
					yearly: current.yearly === true,
					dday: current.dday === true,
				});
			}
			current = null;
			continue;
		}
		if (!current) continue;
		const idx = line.indexOf(':');
		if (idx < 0) continue;
		const rawName = line.slice(0, idx);
		const name = rawName.split(';')[0].toUpperCase();
		const value = line.slice(idx + 1);
		if (name === 'UID') current.uid = value.trim();
		else if (name === 'SUMMARY') current.summary = unescapeIcsText(value);
		else if (name === 'DTSTART') {
			const parsed = parseIcsDate(value);
			if (parsed) {
				current.date = parsed.date;
				current.time = parsed.time;
			}
		} else if (name === 'RRULE' && /FREQ=YEARLY/i.test(value)) current.yearly = true;
		else if (name === 'X-LIFE-DDAY' && /TRUE/i.test(value)) current.dday = true;
	}
	return events.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}
