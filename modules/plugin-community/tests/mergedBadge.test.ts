// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { renderCloneRow } from '../src/community';

type AnyRecord = Record<string, any>;

beforeEach(() => {
	const proto = HTMLElement.prototype as AnyRecord;
	if (!proto.empty) {
		proto.empty = function (this: HTMLElement): void {
			while (this.firstChild) this.removeChild(this.firstChild);
		};
	}
});

function makeCtx(id: string | null, cloneDir = 'E:/tmp'): AnyRecord {
	return {
		store: {
			data: { cloneDir, template: '{dir}' },
			byRepoUrl: () => (id ? { id } : undefined),
		},
		getProxy: () => '',
	};
}

function render(id: string | null, cloneDir = 'E:/tmp'): HTMLElement {
	const row = document.createElement('div');
	row.className = 'lgp-pc-actions';
	renderCloneRow(row, 'silentvoid13/templater-obsidian', makeCtx(id, cloneDir));
	return row;
}

describe('社区插件详情：已合并标记', () => {
	it('已合并插件在克隆/复制旁显示「✓ 已合并」', () => {
		const row = render('templater-obsidian');
		expect(row.querySelectorAll('.lgp-pc-btn')).toHaveLength(2);
		const badge = row.querySelector('.lgp-pc-merged');
		expect(badge?.textContent).toBe('✓ 已合并');
		expect(badge?.getAttribute('title')).toContain('已并入');
	});

	it('未合并插件不显示标记', () => {
		const row = render('some-random-plugin');
		expect(row.querySelector('.lgp-pc-merged')).toBeNull();
	});

	it('未配置克隆位置时仍显示标记，并保留指引文字', () => {
		const row = render('templater-obsidian', '');
		expect(row.querySelector('.lgp-pc-merged')?.textContent).toBe('✓ 已合并');
		expect(row.querySelector('.lgp-pc-hint')?.textContent).toContain('未配置克隆位置');
		expect(row.querySelectorAll('.lgp-pc-btn')).toHaveLength(0);
	});
});
