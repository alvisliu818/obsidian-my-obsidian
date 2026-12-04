/**
 * 记账 CSV 读写（2026-12-04）。
 *
 * 列固定为 日期/收支/分类/金额/备注，表头可有可无：
 * 导出时带表头，给人看；导入时容忍无表头、Excel 另存出来的引号与 CRLF、
 * 中英文两种「收入/支出」写法。
 */
import type { LedgerEntry } from './types';

export const LEDGER_CSV_HEADER = ['日期', '收支', '分类', '金额', '备注'] as const;

function quote(text: string): string {
	if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
	return text;
}

export function entriesToCsv(entries: LedgerEntry[]): string {
	const rows: string[][] = [[...LEDGER_CSV_HEADER]];
	const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
	for (const e of sorted) {
		rows.push([
			e.date,
			e.kind === 'in' ? '收入' : '支出',
			e.category,
			String(e.amount),
			e.note ?? '',
		]);
	}
	return rows.map((cells) => cells.map(quote).join(',')).join('\r\n') + '\r\n';
}

/** 拆一行 CSV（支持双引号内的逗号与 "" 转义）。 */
export function splitCsvLine(line: string): string[] {
	const cells: string[] = [];
	let cell = '';
	let inQuotes = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (inQuotes) {
			if (ch === '"') {
				if (line[i + 1] === '"') {
					cell += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				cell += ch;
			}
			continue;
		}
		if (ch === '"') {
			inQuotes = true;
		} else if (ch === ',') {
			cells.push(cell);
			cell = '';
		} else {
			cell += ch;
		}
	}
	cells.push(cell);
	return cells;
}

export interface CsvParseResult {
	entries: Array<Omit<LedgerEntry, 'id'>>;
	/** 跳过的行：行号 + 原因 */
	skipped: Array<{ line: number; reason: string }>;
}

const KIND_IN = /^(in|收入|收|income|\+)$/i;
const KIND_OUT = /^(out|支出|支|expense|-)$/i;

/** 解析金额：去掉货币符号、千分位；负号在「支出」列时不算错。 */
export function parseCsvAmount(raw: string): number | null {
	const cleaned = raw.replace(/[¥$€£,\s]/g, '').replace(/元$/, '');
	if (!cleaned) return null;
	const n = Number(cleaned);
	if (!Number.isFinite(n)) return null;
	return Math.abs(n);
}

export function parseLedgerCsv(text: string): CsvParseResult {
	const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
	const entries: CsvParseResult['entries'] = [];
	const skipped: CsvParseResult['skipped'] = [];
	let start = 0;
	if (lines.length && /日期|date/i.test(lines[0]) && /金额|amount/i.test(lines[0])) start = 1;
	for (let i = start; i < lines.length; i++) {
		const cells = splitCsvLine(lines[i]).map((c) => c.trim());
		if (cells.length < 4) {
			skipped.push({ line: i + 1, reason: '列数不足 4' });
			continue;
		}
		const [date, kindRaw, category, amountRaw, note] = cells;
		if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
			skipped.push({ line: i + 1, reason: `日期格式不对：${date}` });
			continue;
		}
		const kind = KIND_IN.test(kindRaw.trim()) ? 'in' : KIND_OUT.test(kindRaw.trim()) ? 'out' : null;
		if (!kind) {
			skipped.push({ line: i + 1, reason: `收支只能写 收入/支出：${kindRaw}` });
			continue;
		}
		const amount = parseCsvAmount(amountRaw);
		if (amount === null) {
			skipped.push({ line: i + 1, reason: `金额不是数字：${amountRaw}` });
			continue;
		}
		entries.push({ date, kind, category: category || '其他', amount, note: note || undefined });
	}
	return { entries, skipped };
}
