import { describe, expect, it } from 'vitest';
import { entriesToCsv, parseCsvAmount, parseLedgerCsv, splitCsvLine } from '../src/ledgerCsv';
import type { LedgerEntry } from '../src/types';

const entry = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({
	id: 'e1',
	date: '2026-12-01',
	kind: 'out',
	amount: 25.5,
	category: '餐饮',
	...over,
});

describe('记账 CSV', () => {
	it('导出带表头，金额不丢小数', () => {
		const csv = entriesToCsv([entry()]);
		const lines = csv.trim().split('\r\n');
		expect(lines[0]).toBe('日期,收支,分类,金额,备注');
		expect(lines[1]).toBe('2026-12-01,支出,餐饮,25.5,');
	});

	it('含逗号/引号的备注被正确引用与还原', () => {
		const csv = entriesToCsv([entry({ note: '和同事,AA "拼单"' })]);
		const parsed = parseLedgerCsv(csv);
		expect(parsed.entries[0].note).toBe('和同事,AA "拼单"');
	});

	it('导出再导入是同一条数据', () => {
		const csv = entriesToCsv([entry(), entry({ id: 'e2', kind: 'in', amount: 8000, category: '工资', date: '2026-12-05' })]);
		const parsed = parseLedgerCsv(csv);
		expect(parsed.entries).toEqual([
			{ date: '2026-12-01', kind: 'out', amount: 25.5, category: '餐饮', note: undefined },
			{ date: '2026-12-05', kind: 'in', amount: 8000, category: '工资', note: undefined },
		]);
		expect(parsed.skipped).toHaveLength(0);
	});

	it('无表头 + 英文 kind + 带货币符号都能吃下', () => {
		const parsed = parseLedgerCsv('2026-12-02,out,交通,"¥ 12.00",地铁\n2026-12-03,in,other,100,');
		expect(parsed.entries).toHaveLength(2);
		expect(parsed.entries[0].amount).toBe(12);
		expect(parsed.entries[1].kind).toBe('in');
	});

	it('异常行进 skipped，不阻断其它行', () => {
		const parsed = parseLedgerCsv('2026/12/02,支出,餐饮,20,\n2026-12-03,支出,餐饮,abc,\n2026-12-04,支出,餐饮,30,');
		expect(parsed.entries).toHaveLength(1);
		expect(parsed.skipped).toHaveLength(2);
		expect(parsed.skipped[0].reason).toContain('日期');
		expect(parsed.skipped[1].reason).toContain('金额');
	});

	it('splitCsvLine 处理引号内的逗号', () => {
		expect(splitCsvLine('a,"b,c",d')).toEqual(['a', 'b,c', 'd']);
		expect(splitCsvLine('"say ""hi""",x')).toEqual(['say "hi"', 'x']);
	});

	it('parseCsvAmount 去掉千分位与元', () => {
		expect(parseCsvAmount('1,234.56')).toBe(1234.56);
		expect(parseCsvAmount('-30')).toBe(30);
		expect(parseCsvAmount('abc')).toBeNull();
		expect(parseCsvAmount('')).toBeNull();
	});
});
