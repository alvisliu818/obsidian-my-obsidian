// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LifeHomeView } from '../src/views/home';

const KEY = '2026-12-04';

type AnyRecord = Record<string, any>;

function installObsidianDomHelpers(): void {
	const proto = HTMLElement.prototype as AnyRecord;
	if (proto.createDiv) return;
	const apply = (el: HTMLElement, opts?: AnyRecord): void => {
		if (opts?.cls) el.className = String(opts.cls);
		if (opts?.text !== undefined) el.textContent = String(opts.text);
	};
	proto.createDiv = function (this: HTMLElement, opts?: AnyRecord): HTMLElement {
		const el = document.createElement('div');
		apply(el, opts);
		this.appendChild(el);
		return el;
	};
	proto.createSpan = function (this: HTMLElement, opts?: AnyRecord): HTMLElement {
		const el = document.createElement('span');
		apply(el, opts);
		this.appendChild(el);
		return el;
	};
	proto.setAttr = function (this: HTMLElement, name: string, value: string): void {
		this.setAttribute(name, value);
	};
}

function makeView(settings: AnyRecord): { view: AnyRecord; save: ReturnType<typeof vi.fn>; render: ReturnType<typeof vi.fn> } {
	const save = vi.fn();
	const render = vi.fn();
	const view: AnyRecord = Object.create(LifeHomeView.prototype);
	view.calSelectedKey = KEY;
	view.plugin = { store: { settings, scheduleSave: save } };
	view.render = render;
	// 明细末尾会渲染库变化文件;本测试只关心任务/计划行交互,隔离掉 host API。
	view.renderMiniCalendarFiles = vi.fn();
	return { view, save, render };
}

function renderDetail(view: AnyRecord): HTMLElement {
	const container = document.createElement('div');
	view.renderMiniCalendarDetail(container);
	return container;
}

beforeEach(() => {
	installObsidianDomHelpers();
});

describe('HOME day detail interactions', () => {
	it('clicking a task row completes it and clicking again undoes it', () => {
		const task = { id: 't1', title: '每周五领zcode', due: KEY, priority: 'normal', done: false, createdAt: 0 };
		const settings = { tasks: [task], plans: [] };
		const { view, save, render } = makeView(settings);

		const container = renderDetail(view);
		const row = container.querySelector('.life-home-cal-item') as HTMLElement;
		expect(row).toBeTruthy();
		expect(row.getAttribute('role')).toBe('checkbox');
		expect(row.getAttribute('aria-checked')).toBe('false');
		expect(row.querySelector('.life-tasks__box')?.textContent).toBe('☐');

		row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(task.done).toBe(true);
		expect(save).toHaveBeenCalledTimes(1);
		expect(render).toHaveBeenCalledTimes(1);

		row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(task.done).toBe(false);
		expect(save).toHaveBeenCalledTimes(2);
	});

	it('clicking a plan row toggles its done state', () => {
		const plan = { id: 'p1', date: KEY, time: '09:00', title: '晨会', done: false };
		const settings = { tasks: [], plans: [plan] };
		const { view, save } = makeView(settings);

		const row = renderDetail(view).querySelector('.life-home-cal-item') as HTMLElement;
		expect(row.querySelector('.life-tasks__box')?.textContent).toBe('☐');
		row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(plan.done).toBe(true);
		expect(save).toHaveBeenCalledTimes(1);
	});

	it('completing a weekly task from a past detail date anchors the next instance to that date', () => {
		const task = {
			id: 't1',
			title: '每周五领zcode',
			due: KEY,
			priority: 'normal',
			done: false,
			createdAt: 0,
			recurrence: { freq: 'weekly', weekdays: [4] },
		};
		const settings = { tasks: [task], plans: [] };
		const { view } = makeView(settings);

		const row = renderDetail(view).querySelector('.life-home-cal-item') as HTMLElement;
		row.dispatchEvent(new MouseEvent('click', { bubbles: true }));

		expect(task.done).toBe(true);
		expect(settings.tasks).toHaveLength(2);
		expect(settings.tasks[1].due).toBe('2026-12-11');
		expect(settings.tasks[1].done).toBe(false);

		row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(task.done).toBe(false);
		expect(settings.tasks).toHaveLength(1);
	});

	it('supports keyboard activation with Enter and Space', () => {
		const task = { id: 't1', title: '键盘任务', due: KEY, priority: 'normal', done: false, createdAt: 0 };
		const settings = { tasks: [task], plans: [] };
		const { view } = makeView(settings);

		const row = renderDetail(view).querySelector('.life-home-cal-item') as HTMLElement;
		row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		expect(task.done).toBe(true);
		row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
		expect(task.done).toBe(false);
	});
});
