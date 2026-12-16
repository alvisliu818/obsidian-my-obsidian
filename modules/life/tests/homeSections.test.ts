import { describe, expect, it } from 'vitest';
import {
	DEFAULT_HOME_SECTION_ORDER,
	normalizeHomeSectionOrder,
	type HomeSectionId,
} from '../src/homeSections';

describe('HOME 区块顺序', () => {
	it('默认顺序包含最近文件', () => {
		expect(DEFAULT_HOME_SECTION_ORDER).toContain('recentFiles');
		expect(normalizeHomeSectionOrder(null)).toEqual(DEFAULT_HOME_SECTION_ORDER);
	});

	it('旧配置缺少最近文件时插到今日库变化后面，不打乱原有顺序', () => {
		const legacy: HomeSectionId[] = [
			'todayChanges',
			'vaultLog',
			'gitHistory',
			'saveHistory',
			'calendar',
			'diary',
			'overview',
		];
		expect(normalizeHomeSectionOrder(legacy)).toEqual([
			'todayChanges',
			'recentFiles',
			'vaultLog',
			'gitHistory',
			'saveHistory',
			'calendar',
			'diary',
			'overview',
		]);
	});

	it('自定义顺序保持相对位置，非法/重复项被清掉', () => {
		const custom = ['overview', 'calendar', 'overview', 'bogus', 'todayChanges'];
		const out = normalizeHomeSectionOrder(custom);
		expect(out.filter((id) => id === 'overview')).toHaveLength(1);
		expect(out).not.toContain('bogus');
		expect(out.indexOf('overview')).toBeLessThan(out.indexOf('calendar'));
		expect(out.indexOf('todayChanges')).toBeLessThan(out.indexOf('recentFiles'));
	});
});