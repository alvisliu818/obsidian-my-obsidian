/**
 * 计划面板（2026-12-04 完善）：带日期（可选时间）的事项条目。
 * 全部/今天/未来/过去筛选与计数；备注直接展示；支持「今天 +」快加；
 * 删除二次确认；大日历按 date 落格。
 */
import { ItemView, Menu, type App, type WorkspaceLeaf } from 'obsidian';
import type LifePlugin from '../main';
import { daysBetween, genId, parseDateKey, todayKey, WEEKDAY_LABELS } from '../util';
import { LifeConfirmModal, LifePromptModal, renderBar, renderEmpty } from './common';

export const VIEW_LIFE_PLANS = 'life-plans';

type PlanFilter = 'all' | 'today' | 'future' | 'past';

export class LifePlansView extends ItemView {
	private filter: PlanFilter = 'all';
	/** 标题可由宿主面板改写（日历 → 议程）。 */
	heading = '计划';

	constructor(leaf: WorkspaceLeaf, private plugin: LifePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_LIFE_PLANS;
	}

	getDisplayText(): string {
		return '计划';
	}

	getIcon(): string {
		return 'calendar-range';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('life-plans');
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const today = todayKey();
		const all = this.plugin.store.settings.plans;
		const count = (f: PlanFilter): number => {
			if (f === 'today') return all.filter((p) => p.date === today).length;
			if (f === 'future') return all.filter((p) => p.date > today).length;
			if (f === 'past') return all.filter((p) => p.date < today).length;
			return all.length;
		};

		const bar = renderBar(contentEl, `${this.heading} ${all.length}`);
		const actions = bar.createDiv({ cls: 'life-plans__bar-actions' });
		const seg = actions.createDiv({ cls: 'life-seg' });
		for (const [value, label] of [
			['all', '全部'],
			['today', '今天'],
			['future', '未来'],
			['past', '过去'],
		] as const) {
			const b = seg.createEl('button', {
				text: `${label} ${count(value)}`,
				cls: 'life-seg__btn' + (this.filter === value ? ' is-active' : ''),
			});
			b.type = 'button';
			b.addEventListener('click', () => {
				this.filter = value;
				this.render();
			});
		}
		const quick = actions.createEl('button', { text: '今天 +' });
		quick.type = 'button';
		quick.setAttribute('title', '新建今天的计划');
		quick.addEventListener('click', () => this.promptAdd(today));
		const add = actions.createEl('button', { text: '新建计划', cls: 'mod-cta' });
		add.type = 'button';
		add.addEventListener('click', () => this.promptAdd());

		const plans = all.filter((p) => {
			if (this.filter === 'today') return p.date === today;
			if (this.filter === 'future') return p.date > today;
			if (this.filter === 'past') return p.date < today;
			return true;
		});
		if (!plans.length) {
			const hints: Record<PlanFilter, string> = {
				all: '还没有计划。建一个带日期的事项，大日历会显示它。',
				today: '今天没有计划。',
				future: '未来没有计划。',
				past: '过去没有计划。',
			};
			renderEmpty(contentEl, hints[this.filter]);
			return;
		}

		const byDate = new Map<string, typeof plans>();
		for (const p of [...plans].sort(
			(a, b) =>
				(a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')) ||
				Number(a.done) - Number(b.done),
		)) {
			if (!byDate.has(p.date)) byDate.set(p.date, []);
			byDate.get(p.date)?.push(p);
		}
		const dates = [...byDate.keys()].sort((a, b) => {
			const da = daysBetween(today, a) ?? 0;
			const db = daysBetween(today, b) ?? 0;
			if (da >= 0 && db >= 0) return da - db;
			if (da < 0 && db < 0) return db - da;
			return da >= 0 ? -1 : 1;
		});
		const wrap = contentEl.createDiv({ cls: 'life-plans__groups' });
		for (const date of dates) {
			const diff = daysBetween(today, date) ?? 0;
			const group = wrap.createDiv({
				cls: 'life-plans__group' + (diff < 0 ? ' is-past' : diff === 0 ? ' is-today' : ''),
			});
			group.createDiv({ cls: 'life-plans__group-title', text: planDateLabel(date, today) });
			for (const p of byDate.get(date) ?? []) this.renderRow(group, p);
		}
	}

	private renderRow(host: HTMLElement, p: (typeof this.plugin.store.settings.plans)[number]): void {
		const row = host.createDiv({ cls: 'life-plans__row' + (p.done ? ' is-done' : '') });
		const box = row.createDiv({ cls: 'life-plans__box', text: p.done ? '☑' : '☐' });
		box.addEventListener('click', (ev) => {
			ev.stopPropagation();
			p.done = !p.done;
			this.plugin.store.scheduleSave();
			this.render();
		});
		row.createSpan({ cls: 'life-plans__time', text: p.time ?? '' });
		const body = row.createDiv({ cls: 'life-plans__body' });
		body.createSpan({ cls: 'life-plans__title', text: p.title });
		if (p.note) body.createSpan({ cls: 'life-plans__note', text: p.note });
		row.addEventListener('click', () => this.promptEdit(p.id));
		row.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			this.showRowMenu(ev, p.id);
		});
	}

	private showRowMenu(ev: MouseEvent, id: string): void {
		const p = this.plugin.store.settings.plans.find((x) => x.id === id);
		if (!p) return;
		const menu = new Menu();
		menu.addItem((item) => item.setTitle('编辑').setIcon('pencil').onClick(() => this.promptEdit(id)));
		menu.addItem((item) =>
			item
				.setTitle(p.done ? '标记未完成' : '标记完成')
				.setIcon(p.done ? 'circle' : 'check')
				.onClick(() => {
					p.done = !p.done;
					this.plugin.store.scheduleSave();
					this.render();
				}),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle('删除')
				.setIcon('trash')
				.onClick(() => {
					new LifeConfirmModal(this.app, '删除计划', `确定删除「${p.title}」？`, '删除', () => {
						const s = this.plugin.store.settings;
						s.plans = s.plans.filter((x) => x.id !== id);
						this.plugin.store.scheduleSave();
						this.render();
					}).open();
				}),
		);
		menu.showAtMouseEvent(ev);
	}

	private promptAdd(defaultDate?: string): void {
		new LifePromptModal(
			this.app,
			'新建计划',
			[
				{ key: 'title', label: '事项', placeholder: '做什么', validate: (v) => (v ? null : '请填标题') },
				{ key: 'date', label: '日期', type: 'date', value: defaultDate ?? todayKey(), validate: (v) => (v ? null : '请选日期') },
				{ key: 'time', label: '时间（可选）', type: 'time' },
				{ key: 'note', label: '备注（可选）', type: 'textarea' },
			],
			(values) => {
				const s = this.plugin.store.settings;
				s.plans.push({
					id: genId(),
					date: values.date,
					time: values.time || undefined,
					title: values.title,
					note: values.note || undefined,
					done: false,
				});
				this.plugin.store.scheduleSave();
				this.render();
			},
		).open();
	}

	private promptEdit(id: string): void {
		const p = this.plugin.store.settings.plans.find((x) => x.id === id);
		if (!p) return;
		new LifePromptModal(
			this.app,
			'编辑计划',
			[
				{ key: 'title', label: '事项', value: p.title, validate: (v) => (v ? null : '请填标题') },
				{ key: 'date', label: '日期', type: 'date', value: p.date },
				{ key: 'time', label: '时间（可选）', type: 'time', value: p.time ?? '' },
				{ key: 'note', label: '备注（可选）', type: 'textarea', value: p.note ?? '' },
			],
			(values) => {
				p.title = values.title;
				p.date = values.date;
				p.time = values.time || undefined;
				p.note = values.note || undefined;
				this.plugin.store.scheduleSave();
				this.render();
			},
		).open();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}

	/** 大日历快捷加计划（calendar.ts 复用）。 */
	static quickAdd(plugin: LifePlugin, app: App, date: string, onDone: () => void): void {
		new LifePromptModal(
			app,
			`新建计划 · ${date}`,
			[
				{ key: 'title', label: '事项', validate: (v) => (v ? null : '请填标题') },
				{ key: 'time', label: '时间（可选）', type: 'time' },
				{ key: 'note', label: '备注（可选）', type: 'textarea' },
			],
			(values) => {
				const s = plugin.store.settings;
				s.plans.push({
					id: genId(),
					date,
					time: values.time || undefined,
					title: values.title,
					note: values.note || undefined,
					done: false,
				});
				plugin.store.scheduleSave();
				onDone();
			},
		).open();
	}
}

/** 计划分组标题：今天/明天/昨天/月日+周几。 */
function planDateLabel(date: string, today: string): string {
	const diff = daysBetween(today, date) ?? 0;
	if (diff === 0) return '今天';
	if (diff === 1) return '明天';
	if (diff === -1) return '昨天';
	const d = parseDateKey(date);
	if (!d) return date;
	return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · 周${WEEKDAY_LABELS[(d.getDay() + 6) % 7]}`;
}
