/**
 * 大日历面板：月视图网格（周一开头）聚合全部域 —— 任务(due)/计划(date)/
 * 习惯打卡/倒数日/记账(收支额)。点月份切换、点「今天」回当月、点格子展开
 * 当日明细（列表 + 快捷加任务/计划）。
 */
import { ItemView, Notice, TFile, TFolder, type WorkspaceLeaf } from 'obsidian';
import type LifePlugin from '../main';
import { genId, monthGrid, sumLedgerMonth, todayKey, WEEKDAY_LABELS } from '../util';
import { completeTask, taskOccursOn } from '../taskModel';
import { LifeTasksView, installTabKeys } from './tasks';
import { LifePlansView } from './plans';
import { EmbeddedViewHost } from './embeddedViewHost';
import { buildIcs, parseIcs } from '../ical';
import { pickVaultFile } from './filePick';

export const VIEW_LIFE_CALENDAR = 'life-calendar';

interface DayDots {
	tasks: number;
	plans: number;
	habits: number;
	dday: boolean;
	ledger: number;
}

type CalendarMode = 'month' | 'agenda';

export class LifeCalendarView extends ItemView {
	private year: number;
	private month0: number;
	private detailDate: string | null = null;
	/** 月视图 / 议程：议程复用独立计划视图，数据仍是 settings.plans。 */
	private mode: CalendarMode = 'month';
	private readonly agendaHost: EmbeddedViewHost;

	constructor(leaf: WorkspaceLeaf, private plugin: LifePlugin) {
		super(leaf);
		this.plugin = plugin;
		this.agendaHost = new EmbeddedViewHost(() => {
			const view = new LifePlansView(this.leaf, this.plugin);
			view.heading = '议程';
			return view;
		}, 'life-cal__agenda-host');
		const now = new Date();
		this.year = now.getFullYear();
		this.month0 = now.getMonth();
	}

	getViewType(): string {
		return VIEW_LIFE_CALENDAR;
	}

	getDisplayText(): string {
		return '大日历';
	}

	getIcon(): string {
		return 'calendar-days';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('life-calendar');
		this.render();
	}

	getState(): Record<string, unknown> {
		return { mode: this.mode };
	}

	async setState(state: Record<string, unknown> | null): Promise<void> {
		const mode = state?.mode;
		if (mode === 'month' || mode === 'agenda') this.mode = mode;
		if (this.contentEl.querySelector('.life-panel-tabs')) this.render();
	}

	/** 当天任务：due 精确命中 + 重复任务展开到该日（2026-11-29 用户报每周五不显示）。 */
	private tasksOn(key: string): import('../types').TaskItem[] {
		return this.plugin.store.settings.tasks.filter((t) => !t.inbox && taskOccursOn(t, key));
	}

	private collect(key: string): DayDots {
		const s = this.plugin.store.settings;
		return {
			tasks: s.tasks.filter((t) => !t.inbox && !t.done && taskOccursOn(t, key)).length,
			plans: s.plans.filter((p) => p.date === key).length,
			habits: s.habits.filter((h) => !h.archived && h.logs[key]).length,
			dday: s.ddays.some((d) => d.date === key),
			ledger: sumLedgerMonth(
				s.ledger.filter((e) => e.date === key),
				key.slice(0, 7),
			).expense,
		};
	}

	private render(): void {
		const { contentEl } = this;
		// 只摘下议程内容，不销毁视图——切回议程时保留它的筛选状态。
		this.agendaHost.detach();
		contentEl.empty();
		const today = todayKey();

		const tabs = contentEl.createDiv({ cls: 'life-panel-tabs', attr: { role: 'tablist', 'aria-label': '日历视图' } });
		for (const [value, label] of [
			['month', '月视图'],
			['agenda', '议程'],
		] as const) {
			const b = tabs.createEl('button', {
				text: label,
				cls: 'life-panel-tab' + (this.mode === value ? ' is-active' : ''),
				attr: { role: 'tab', 'aria-selected': String(this.mode === value) },
			});
			b.type = 'button';
			b.tabIndex = this.mode === value ? 0 : -1;
			b.addEventListener('click', () => {
				if (this.mode === value) return;
				this.mode = value;
				this.render();
			});
		}
		installTabKeys(tabs, '.life-calendar .life-panel-tabs');

		// ICS 导入导出：两种视图下都要能用，所以放在标签栏下方而不是月视图工具栏里
		const toolbar = contentEl.createDiv({ cls: 'life-cal__toolbar' });
		const exp = toolbar.createEl('button', { text: '导出 ICS' });
		exp.type = 'button';
		exp.addEventListener('click', () => void this.exportIcs());
		const imp = toolbar.createEl('button', { text: '导入 ICS' });
		imp.type = 'button';
		imp.addEventListener('click', () => this.importIcs());

		if (this.mode === 'agenda') {
			this.mountAgenda(contentEl);
			return;
		}

		const bar = contentEl.createDiv({ cls: 'life-cal__bar' });
		const prev = bar.createEl('button', { text: '‹' });
		prev.addEventListener('click', () => this.shift(-1));
		bar.createSpan({ cls: 'life-cal__title', text: `${this.year} 年 ${this.month0 + 1} 月` });
		const next = bar.createEl('button', { text: '›' });
		next.addEventListener('click', () => this.shift(1));
		const todayBtn = bar.createEl('button', { text: '今天' });
		todayBtn.addEventListener('click', () => {
			const now = new Date();
			this.year = now.getFullYear();
			this.month0 = now.getMonth();
			this.detailDate = today;
			this.render();
		});

		const gridWrap = contentEl.createDiv({ cls: 'life-cal__grid' });
		for (const w of WEEKDAY_LABELS) gridWrap.createDiv({ cls: 'life-cal__weekday', text: w });

		const cells = monthGrid(this.year, this.month0, today);
		for (const cell of cells) {
			const dots = this.collect(cell.key);
			const el = gridWrap.createDiv({
				cls:
					'life-cal__cell' +
					(cell.inMonth ? '' : ' is-out') +
					(cell.key === today ? ' is-today' : '') +
					(cell.key === this.detailDate ? ' is-selected' : ''),
			});
			el.createDiv({ cls: 'life-cal__day', text: String(cell.day) });
			const badge = el.createDiv({ cls: 'life-cal__dots' });
			if (dots.tasks) badge.createSpan({ cls: 'life-cal__dot life-cal__dot--task', text: String(dots.tasks) });
			if (dots.plans) badge.createSpan({ cls: 'life-cal__dot life-cal__dot--plan', text: String(dots.plans) });
			if (dots.habits) badge.createSpan({ cls: 'life-cal__dot life-cal__dot--habit', text: '🔥' });
			if (dots.dday) badge.createSpan({ cls: 'life-cal__dot life-cal__dot--dday', text: '📌' });
			if (dots.ledger) badge.createSpan({ cls: 'life-cal__dot life-cal__dot--ledger', text: '¥' });
			el.addEventListener('click', () => {
				this.detailDate = cell.key;
				this.render();
			});
		}

		this.renderDetail();
	}

	/** 当日明细：勾掉任务/计划,快捷加任务/计划/记账。 */
	private renderDetail(): void {
		const { contentEl } = this;
		contentEl.querySelectorAll('.life-cal__detail').forEach((el) => el.remove());
		if (!this.detailDate) return;
		const key = this.detailDate;
		const s = this.plugin.store.settings;
		const detail = contentEl.createDiv({ cls: 'life-cal__detail' });
		detail.createDiv({ cls: 'life-cal__detail-title', text: `${key} 明细` });

		const tasks = this.tasksOn(key);
		const plans = s.plans.filter((p) => p.date === key);
		if (!tasks.length && !plans.length) {
			detail.createDiv({ cls: 'life-empty', text: '当天没有任务/计划。下面快捷添加。' });
		} else {
			for (const t of tasks) {
				const row = detail.createDiv({ cls: 'life-cal__row' + (t.done ? ' is-done' : '') });
				const box = row.createDiv({ cls: 'life-tasks__box' });
				box.setText(t.done ? '☑' : '☐');
				box.addEventListener('click', (ev) => {
					ev.stopPropagation();
					const s = this.plugin.store.settings;
					completeTask(s.tasks, t.id, (ids) => {
						s.tasks = s.tasks.filter((x) => !ids.includes(x.id));
					}, key);
					this.plugin.store.scheduleSave();
					this.render();
				});
				row.createSpan({ cls: 'life-cal__row-text', text: `[任务] ${t.title}` });
			}
			for (const p of plans) {
				const row = detail.createDiv({ cls: 'life-cal__row' + (p.done ? ' is-done' : '') });
				const box = row.createDiv({ cls: 'life-tasks__box' });
				box.setText(p.done ? '☑' : '☐');
				box.addEventListener('click', (ev) => {
					ev.stopPropagation();
					p.done = !p.done;
					this.plugin.store.scheduleSave();
					this.render();
				});
				row.createSpan({ cls: 'life-cal__row-text', text: `${p.time ? p.time + ' ' : ''}[计划] ${p.title}` });
			}
		}
		const actions = detail.createDiv({ cls: 'life-cal__actions' });
		const addTask = actions.createEl('button', { text: '+ 任务' });
		addTask.addEventListener('click', () =>
			LifeTasksView.quickAdd(this.plugin, this.app, key, () => this.render()),
		);
		const addPlan = actions.createEl('button', { text: '+ 计划' });
		addPlan.addEventListener('click', () =>
			LifePlansView.quickAdd(this.plugin, this.app, key, () => this.render()),
		);
	}

	/** 议程视图常驻：切回月视图只摘下内容，不销毁，筛选状态得以保留。 */
	private mountAgenda(host: HTMLElement): void {
		this.agendaHost.attach(host);
	}

	// ------------------------------------------------------------ ICS

	/** 计划 + 倒数日导出成一个 .ics，落在库内 `Life/导出/`，方便被日历/手机订阅。 */
	private async exportIcs(): Promise<void> {
		const s = this.plugin.store.settings;
		if (!s.plans.length && !s.ddays.length) {
			new Notice('还没有计划和倒数日可导出');
			return;
		}
		const text = buildIcs(s.plans, s.ddays, { calendarName: 'Life' });
		const folder = 'Life/导出';
		try {
			const existing = this.app.vault.getAbstractFileByPath(folder);
			if (!existing) await this.app.vault.createFolder(folder);
			else if (!(existing instanceof TFolder)) throw new Error('同名文件已存在，无法建文件夹');
			let path = `${folder}/life-${todayKey()}.ics`;
			let n = 2;
			while (await this.app.vault.adapter.exists(path)) {
				path = `${folder}/life-${todayKey()}-${n}.ics`;
				n++;
			}
			await this.app.vault.create(path, text);
			new Notice(`已导出 ${s.plans.length} 个计划、${s.ddays.length} 个倒数日：${path}`);
		} catch (e) {
			new Notice(`导出失败：${(e as Error).message}`);
		}
	}

	private importIcs(): void {
		pickVaultFile(this.app, ['ics'], '选择要导入的 .ics', (file) => void this.doImportIcs(file));
	}

	private async doImportIcs(file: TFile): Promise<void> {
		let text = '';
		try {
			text = await this.app.vault.cachedRead(file);
		} catch (e) {
			new Notice(`读取失败：${(e as Error).message}`);
			return;
		}
		const events = parseIcs(text);
		if (!events.length) {
			new Notice('这个 .ics 里没有读到事件（只支持 VEVENT）');
			return;
		}
		const s = this.plugin.store.settings;
		const seen = new Set(s.plans.map((p) => `${p.date}|${p.time ?? ''}|${p.title}`));
		const seenDday = new Set(s.ddays.map((d) => `${d.date}|${d.title}`));
		let plans = 0;
		let ddys = 0;
		let dup = 0;
		for (const ev of events) {
			if (ev.dday || ev.yearly) {
				const key = `${ev.date}|${ev.summary}`;
				if (seenDday.has(key)) {
					dup++;
					continue;
				}
				seenDday.add(key);
				s.ddays.push({
					id: genId(),
					title: ev.summary,
					date: ev.date,
					repeatYearly: ev.yearly,
				});
				ddys++;
			} else {
				const key = `${ev.date}|${ev.time}|${ev.summary}`;
				if (seen.has(key)) {
					dup++;
					continue;
				}
				seen.add(key);
				s.plans.push({
					id: genId(),
					date: ev.date,
					time: ev.time || undefined,
					title: ev.summary,
					done: false,
				});
				plans++;
			}
		}
		if (plans || ddys) {
			this.plugin.store.scheduleSave();
			this.plugin.refreshHomeViews();
			this.render();
		}
		new Notice(
			`导入完成：计划 ${plans}、倒数日 ${ddys}${dup ? `，跳过重复 ${dup}` : ''}`,
		);
	}

	private closeAgenda(): void {
		this.agendaHost.close();
	}

	async onClose(): Promise<void> {
		this.closeAgenda();
		await super.onClose();
	}

	private shift(delta: number): void {
		this.month0 += delta;
		if (this.month0 < 0) {
			this.month0 = 11;
			this.year--;
		} else if (this.month0 > 11) {
			this.month0 = 0;
			this.year++;
		}
		this.detailDate = null;
		this.render();
	}
}
