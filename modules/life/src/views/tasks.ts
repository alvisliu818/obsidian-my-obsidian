/**
 * 任务面板（2026-11-29 七件套）：重复 / 提醒 / 看板 / 列表 / 子任务 / 备注 / 标签分组筛选。
 *
 * - 列表视图：date / tag / status 三种分组，顶栏标签 chips 做子集筛选；
 *   子任务缩进挂在父行下，可折叠，父行显示 n/m 进度。
 * - 看板视图：待办 / 进行中 / 已完成三列，卡片 HTML5 拖拽换列（setTaskStatus）。
 * - 完成走 completeTask（重复任务自动生成下一实例，撤销精确回收）；
 *   勾选/删除/换列一律经 taskModel 的同步函数，done↔status 不直接手写。
 * - 表单（LifePromptModal）一次给出全部字段；提醒 HH:mm 校验、父任务环路防护。
 */
import { ItemView, Menu, Notice, type WorkspaceLeaf } from 'obsidian';
import type LifePlugin from '../main';
import type { PromptField } from './common';
import { daysBetween, genId, todayKey } from '../util';
import { LifeConfirmModal, LifePromptModal, renderBar, renderEmpty } from './common';
import type {
	TaskItem,
	TaskPriority,
	TaskRecurrence,
	TaskStatus,
	TasksGroupBy,
	TasksViewMode,
} from '../types';
import {
	STATUS_LABELS,
	STATUS_ORDER,
	canSetParent,
	collectTags,
	formatYearDates,
	parseMonthDaysInput,
	completeTask,
	deleteTask,
	groupTasks,
	matchTagFilter,
	nextTaskDate,
	parseHHmm,
	parseTags,
	parseWeekdaysInput,
	parseYearDatesInput,
	rootTasks,
	setTaskDone,
	setTaskStatus,
	subtasksOf,
	taskStatus,
} from '../taskModel';

export const VIEW_LIFE_TASKS = 'life-tasks';

const PRIORITY_LABELS: Record<number, string> = { 0: '低', 1: '中', 2: '高' };
const GROUP_LABELS: Record<TasksGroupBy, string> = { date: '按日期', tag: '按标签', status: '按状态' };
const VIEW_LABELS: Record<TasksViewMode, string> = { list: '列表', kanban: '看板' };
const FREQ_OPTIONS: PromptField['options'] = [
	{ value: '', label: '不重复' },
	{ value: 'daily', label: '每天' },
	{ value: 'weekly', label: '每周' },
	{ value: 'monthly', label: '每月' },
	{ value: 'yearly', label: '每年' },
];
/** 周几 chips：0=周一 … 6=周日（与 TaskRecurrence.weekdays 同口径） */
const WEEKDAY_CHIPS: PromptField['options'] = ['一', '二', '三', '四', '五', '六', '日'].map((label, i) => ({
	value: String(i),
	label,
}));
const MONTHDAY_CHIPS: PromptField['options'] = Array.from({ length: 31 }, (_, i) => ({
	value: String(i + 1),
	label: String(i + 1),
}));

const cmp = (a: TaskItem, b: TaskItem) =>
	b.priority - a.priority || (a.due || '9999').localeCompare(b.due || '9999');

export class LifeTasksView extends ItemView {
	/** 瞬态 UI 状态（不落盘）：标签筛选 / 折叠的父任务 / 展开的备注 / 拖拽中的 id */
	private tagFilter = '';
	private collapsed = new Set<string>();
	private expandedNotes = new Set<string>();
	private dragId: string | null = null;
	/** 任务 / 收件箱：收件箱与任务同源，直接渲染 settings.tasks 中 inbox=true 的条目。 */
	private tab: 'tasks' | 'inbox' = 'tasks';
	private inboxFilter: 'all' | 'open' = 'all';
	private inboxDraft = '';
	private inboxInputEl: HTMLInputElement | null = null;

	constructor(leaf: WorkspaceLeaf, private plugin: LifePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_LIFE_TASKS;
	}

	getDisplayText(): string {
		return '任务';
	}

	getIcon(): string {
		return 'square-check-big';
	}

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.addClass('life-tasks');
		this.render();
	}

	getState(): Record<string, unknown> {
		return { tab: this.tab };
	}

	async setState(state: Record<string, unknown> | null): Promise<void> {
		const tab = state?.tab;
		if (tab === 'tasks' || tab === 'inbox') this.tab = tab;
		if (this.contentEl.querySelector('.life-panel-tabs')) this.render();
	}

	/** 整块重建（面板小、状态全在 settings + 上面的瞬态字段）。 */
	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const s = this.plugin.store.settings;
		const mode: TasksViewMode = s.tasksViewMode ?? 'list';
		const groupBy: TasksGroupBy = s.tasksGroupBy ?? 'date';

		// ---- 面板切换：任务 / 收件箱 ----
		const tabs = contentEl.createDiv({ cls: 'life-panel-tabs', attr: { role: 'tablist', 'aria-label': '任务视图' } });
		for (const [value, label] of [
			['tasks', '任务'],
			['inbox', '收件箱'],
		] as const) {
			const b = tabs.createEl('button', {
				text: label,
				cls: 'life-panel-tab' + (this.tab === value ? ' is-active' : ''),
				attr: { role: 'tab', 'aria-selected': String(this.tab === value) },
			});
			b.type = 'button';
			b.tabIndex = this.tab === value ? 0 : -1;
			b.addEventListener('click', () => {
				if (this.tab === value) return;
				this.tab = value;
				this.render();
			});
		}
		installTabKeys(tabs, '.life-tasks .life-panel-tabs');
		if (this.tab === 'inbox') {
			this.renderInbox(contentEl);
			return;
		}

		// ---- 顶栏：标题 / 视图切换 / 分组 / 新建 ----
		const bar = renderBar(contentEl, '任务');
		const actions = bar.createDiv({ cls: 'life-tasks__actions' });
		const seg = actions.createDiv({ cls: 'life-tasks__seg' });
		for (const m of ['list', 'kanban'] as TasksViewMode[]) {
			const b = seg.createEl('button', {
				text: VIEW_LABELS[m],
				cls: 'life-tasks__seg-btn' + (m === mode ? ' is-active' : ''),
			});
			b.addEventListener('click', () => {
				s.tasksViewMode = m;
				this.plugin.store.scheduleSave();
				this.render();
			});
		}
		if (mode === 'list') {
			const select = actions.createEl('select', { cls: 'life-tasks__group-select' });
			for (const g of ['date', 'tag', 'status'] as TasksGroupBy[]) {
				const opt = select.createEl('option', { text: GROUP_LABELS[g] });
				opt.value = g;
			}
			select.value = groupBy;
			select.addEventListener('change', () => {
				s.tasksGroupBy = select.value as TasksGroupBy;
				this.plugin.store.scheduleSave();
				this.render();
			});
		}
		const add = actions.createEl('button', { text: '新建任务', cls: 'mod-cta' });
		add.addEventListener('click', () => this.promptAdd());

		// ---- 标签筛选 chips ----
		const taskItems = s.tasks.filter((t) => !t.inbox);
		const allTags = collectTags(taskItems);
		if (allTags.length) {
			const filters = contentEl.createDiv({ cls: 'life-tasks__filters' });
			const chip = (label: string, value: string, active: boolean) => {
				const el = filters.createEl('button', {
					text: label,
					cls: 'life-tasks__filter' + (active ? ' is-active' : ''),
				});
				el.addEventListener('click', () => {
					this.tagFilter = value;
					this.render();
				});
			};
			chip('全部', '', this.tagFilter === '');
			for (const tag of allTags) chip(`#${tag}`, tag, this.tagFilter === tag);
		}

		// ---- 主体 ----
		if (!taskItems.length) {
			renderEmpty(contentEl, '还没有任务。点右上「新建任务」。');
			return;
		}
		const visible = taskItems.filter((t) => matchTagFilter(t, this.tagFilter));
		if (!visible.length) {
			renderEmpty(contentEl, `「${this.tagFilter}」下没有任务。`);
			return;
		}
		if (mode === 'kanban') this.renderBoard(visible);
		else this.renderList(visible, groupBy);
	}

	// ---------------------------------------------------------------- 列表视图

	private renderList(tasks: TaskItem[], groupBy: TasksGroupBy): void {
		const wrap = this.contentEl.createDiv({ cls: 'life-tasks__groups' });
		for (const g of groupTasks(tasks, groupBy, todayKey())) {
			if (!g.items.length) continue;
			wrap.createDiv({ cls: 'life-tasks__group-title', text: `${g.label} · ${g.items.length}` });
			for (const t of g.items) this.renderNode(wrap, t, 0);
		}
	}

	/** 一行任务 + 递归子任务（depth>0 加 is-sub 缩进）。 */
	private renderNode(host: HTMLElement, t: TaskItem, depth: number): void {
		const row = host.createDiv({
			cls: 'life-tasks__row' + (t.done ? ' is-done' : '') + (depth > 0 ? ' is-sub' : ''),
		});
		const children = subtasksOf(this.plugin.store.settings.tasks, t.id).filter((x) => !x.inbox);
		if (children.length) {
			const fold = row.createSpan({ cls: 'life-tasks__fold', text: this.collapsed.has(t.id) ? '▸' : '▾' });
			fold.addEventListener('click', (ev) => {
				ev.stopPropagation();
				if (this.collapsed.has(t.id)) this.collapsed.delete(t.id);
				else this.collapsed.add(t.id);
				this.render();
			});
		}
		this.renderBox(row, t);
		row.createDiv({ cls: `life-tasks__pri is-p${t.priority}`, text: PRIORITY_LABELS[t.priority] });
		row.createSpan({ cls: 'life-tasks__title', text: t.title });
		this.renderBadges(row, t, children.length);
		row.addEventListener('click', () => this.promptEdit(t.id));
		this.attachMenu(row, t);

		if (t.note) {
			const noteEl = row.createDiv({
				cls: 'life-tasks__note' + (this.expandedNotes.has(t.id) ? ' is-open' : ''),
				text: this.expandedNotes.has(t.id) ? t.note : '📝 备注（点击展开）',
			});
			noteEl.addEventListener('click', (ev) => {
				ev.stopPropagation();
				if (this.expandedNotes.has(t.id)) this.expandedNotes.delete(t.id);
				else this.expandedNotes.add(t.id);
				this.render();
			});
		}
		if (children.length && !this.collapsed.has(t.id)) {
			for (const child of children) this.renderNode(host, child, depth + 1);
		}
	}

	// ---------------------------------------------------------------- 看板视图

	private renderBoard(tasks: TaskItem[]): void {
		const roots = rootTasks(tasks);
		const board = this.contentEl.createDiv({ cls: 'life-tasks__board' });
		for (const status of STATUS_ORDER) {
			const col = board.createDiv({ cls: `life-tasks__col is-${status}` });
			const cards = roots.filter((t) => taskStatus(t) === status).sort(cmp);
			const head = col.createDiv({ cls: 'life-tasks__col-head' });
			head.createSpan({ cls: 'life-tasks__col-title', text: STATUS_LABELS[status] });
			head.createSpan({ cls: 'life-tasks__col-count', text: String(cards.length) });
			const plus = head.createEl('button', { text: '+', cls: 'life-tasks__col-add' });
			plus.addEventListener('click', () => this.promptAdd(status));

			const body = col.createDiv({ cls: 'life-tasks__col-body' });
			for (const t of cards) this.renderCard(body, t);
			body.addEventListener('dragover', (ev) => {
				ev.preventDefault();
				body.addClass('is-dragover');
			});
			body.addEventListener('dragleave', () => body.removeClass('is-dragover'));
			body.addEventListener('drop', (ev) => {
				ev.preventDefault();
				body.removeClass('is-dragover');
				const id = ev.dataTransfer?.getData('text/plain') || this.dragId;
				this.dragId = null;
				if (!id) return;
				const t = this.plugin.store.settings.tasks.find((x) => x.id === id);
				if (!t || taskStatus(t) === status) return;
				setTaskStatus(t, status);
				this.plugin.store.scheduleSave();
				this.render();
			});
		}
	}

	private renderCard(host: HTMLElement, t: TaskItem): void {
		const card = host.createDiv({
			cls: 'life-tasks__card' + (t.done ? ' is-done' : ''),
			attr: { draggable: 'true' },
		});
		card.addEventListener('dragstart', (ev) => {
			this.dragId = t.id;
			ev.dataTransfer?.setData('text/plain', t.id);
			card.addClass('is-dragging');
		});
		card.addEventListener('dragend', () => {
			this.dragId = null;
			card.removeClass('is-dragging');
		});
		const top = card.createDiv({ cls: 'life-tasks__card-top' });
		this.renderBox(top, t);
		top.createSpan({ cls: 'life-tasks__card-title', text: t.title });
		const children = subtasksOf(this.plugin.store.settings.tasks, t.id).filter((x) => !x.inbox);
		if (children.length) {
			card.createDiv({
				cls: 'life-tasks__card-sub',
				text: `子任务 ${children.filter((c) => c.done).length}/${children.length}`,
			});
		}
		const meta = card.createDiv({ cls: 'life-tasks__card-meta' });
		this.renderBadges(meta, t, children.length);
		card.addEventListener('click', () => this.promptEdit(t.id));
		this.attachMenu(card, t);
	}

	// ---------------------------------------------------------------- 公共行件

	private renderBox(host: HTMLElement, t: TaskItem): void {
		const box = host.createDiv({ cls: 'life-tasks__box', text: t.done ? '☑' : '☐' });
		box.addEventListener('click', (ev) => {
			ev.stopPropagation();
			const s = this.plugin.store.settings;
			const r = completeTask(s.tasks, t.id, (ids) => {
				s.tasks = s.tasks.filter((x) => !ids.includes(x.id));
			});
			if (!r.changed) return;
			this.plugin.store.scheduleSave();
			if (r.next) new Notice(`↻ 已生成下一次：${r.next.due || '无日期'}`);
			this.render();
		});
	}

	/** 标签 chip（点击=按该标签筛选）+ 日期/重复/提醒/状态等小徽标。 */
	private renderBadges(host: HTMLElement, t: TaskItem, childCount: number): void {
		for (const tag of t.tags ?? []) {
			const chip = host.createSpan({ cls: 'life-tasks__tag', text: `#${tag}` });
			chip.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.tagFilter = tag;
				this.render();
			});
		}
		if (t.due) {
			const diff = daysBetween(todayKey(), t.due);
			const overdue = !t.done && diff !== null && diff < 0;
			host.createSpan({ cls: 'life-tasks__due' + (overdue ? ' is-overdue' : ''), text: t.due });
		}
		if (t.recurrence) {
			host.createSpan({ cls: 'life-tasks__meta', text: '↻' });
			// 无 due 的重复任务：显示下一个周期点，否则用户看不出它排在那天
			if (!t.due && !t.done) {
				const next = nextTaskDate(t);
				if (next) host.createSpan({ cls: 'life-tasks__due', text: `下次 ${next.slice(5)}` });
			}
		}
		if (t.reminder) host.createSpan({ cls: 'life-tasks__meta', text: `⏰${t.reminder.time}` });
		if (childCount) host.createSpan({ cls: 'life-tasks__meta', text: `子${childCount}` });
		const st = taskStatus(t);
		if (st === 'doing' && !t.done) host.createSpan({ cls: 'life-tasks__status', text: STATUS_LABELS[st] });
	}

	private attachMenu(host: HTMLElement, t: TaskItem): void {
		host.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			const menu = new Menu();
			menu.addItem((item) =>
				item.setTitle('编辑').setIcon('pencil').onClick(() => this.promptEdit(t.id)),
			);
			menu.addItem((item) =>
				item.setTitle('添加子任务').setIcon('list-plus').onClick(() => this.promptAdd(undefined, t.id)),
			);
			menu.addSeparator();
			for (const st of STATUS_ORDER) {
				menu.addItem((item) =>
					item.setTitle(`移到「${STATUS_LABELS[st]}」`).setIcon('arrow-right').onClick(() => {
						const cur = this.plugin.store.settings.tasks.find((x) => x.id === t.id);
						if (!cur) return;
						setTaskStatus(cur, st);
						this.plugin.store.scheduleSave();
						this.render();
					}),
				);
			}
			menu.addSeparator();
			menu.addItem((item) =>
				item.setTitle('删除').setIcon('trash').onClick(() => {
					const s = this.plugin.store.settings;
					deleteTask(s.tasks, t.id); // deleteTask 原地 splice：子任务提升为顶层
					this.plugin.store.scheduleSave();
					this.render();
				}),
			);
			menu.showAtMouseEvent(ev);
		});
	}

	// ---------------------------------------------------------------- 表单

	/** 父任务下拉：顶层任务 + 排除自己与自己的后代（canSetParent 防环）。 */
	private parentOptions(selfId?: string): { value: string; label: string }[] {
		const tasks = this.plugin.store.settings.tasks;
		const opts: { value: string; label: string }[] = [{ value: '', label: '（顶层任务）' }];
		for (const t of rootTasks(tasks)) {
			if (selfId && !canSetParent(tasks, selfId, t.id)) continue;
			opts.push({ value: t.id, label: t.title });
		}
		return opts;
	}

	private buildFields(t?: TaskItem): PromptField[] {
		const freq = t?.recurrence?.freq ?? '';
		return [
			{ key: 'title', label: '任务', value: t?.title ?? '', validate: (v) => (v ? null : '请填标题') },
			{ key: 'due', label: '截止日（可选）', type: 'date', value: t?.due ?? '' },
			{
				key: 'priority',
				label: '优先级',
				type: 'select',
				value: String(t?.priority ?? 1),
				options: [
					{ value: '0', label: '低' },
					{ value: '1', label: '中' },
					{ value: '2', label: '高' },
				],
			},
			{
				key: 'status',
				label: '状态',
				type: 'select',
				value: t ? taskStatus(t) : 'todo',
				options: STATUS_ORDER.map((s) => ({ value: s, label: STATUS_LABELS[s] })),
			},
			{ key: 'tags', label: '标签（逗号分隔）', value: (t?.tags ?? []).join(', '), placeholder: '工作, 紧急' },
			{ key: 'note', label: '备注（可选）', type: 'textarea', value: t?.note ?? '' },
			{
				key: 'freq',
				label: '重复',
				type: 'select',
				value: freq,
				options: FREQ_OPTIONS ?? [],
			},
			{
				key: 'interval',
				label: '重复间隔（每 N）',
				type: 'number',
				value: String(t?.recurrence?.interval ?? 1),
				showWhen: [{ key: 'freq', equals: 'daily' }, { key: 'freq', equals: 'weekly' },
					{ key: 'freq', equals: 'monthly' }, { key: 'freq', equals: 'yearly' }],
			},
			{ key: 'until', label: '重复截止日（可选）', type: 'date', value: t?.recurrence?.until ?? '' },
			{
				key: 'weekdays',
				label: '每周周几（不选=沿用截止日星期）',
				type: 'chips',
				value: (t?.recurrence?.weekdays ?? []).join(','),
				options: WEEKDAY_CHIPS,
				showWhen: [{ key: 'freq', equals: 'weekly' }],
			},
			{
				key: 'monthDays',
				label: '每月几号（不选=沿用截止日；31 号遇小月落月末）',
				type: 'chips',
				value: (t?.recurrence?.monthDays ?? []).join(','),
				options: MONTHDAY_CHIPS,
				showWhen: [{ key: 'freq', equals: 'monthly' }],
			},
			{
				key: 'yearDates',
				label: '每年几月几号（如 3-15,12-25；留空=沿用截止日）',
				value: formatYearDates(t?.recurrence?.yearDates),
				showWhen: [{ key: 'freq', equals: 'yearly' }],
			},
			{
				key: 'reminder',
				label: '提醒时刻（HH:mm，截止日当天）',
				value: t?.reminder?.time ?? '',
				placeholder: '09:00',
				validate: (v) => (!v || parseHHmm(v) !== null ? null : '格式应为 HH:mm'),
			},
			{
				key: 'parentId',
				label: '父任务（子任务归属）',
				type: 'select',
				value: t?.parentId ?? '',
				options: this.parentOptions(t?.id),
			},
		];
	}

	/** 从表单值组装重复/提醒结构。改了提醒时刻或截止日 → firedFor 清空，重新提醒。 */
	private parseExtras(v: Record<string, string>, old?: TaskItem): {
		recurrence?: TaskRecurrence;
		reminder?: TaskItem['reminder'];
	} {
		const freq = v.freq as TaskRecurrence['freq'] | '';
		const recurrence: TaskRecurrence | undefined = freq
			? {
					freq,
					interval: Math.max(1, Number(v.interval) || 1),
					...(v.until ? { until: v.until } : {}),
					...(freq === 'weekly' && v.weekdays ? { weekdays: parseWeekdaysInput(v.weekdays) } : {}),
					...(freq === 'monthly' && v.monthDays ? { monthDays: parseMonthDaysInput(v.monthDays) } : {}),
					...(freq === 'yearly' && v.yearDates ? { yearDates: parseYearDatesInput(v.yearDates) } : {}),
			  }
			: undefined;
		let reminder: TaskItem['reminder'];
		if (v.reminder && parseHHmm(v.reminder) !== null) {
			reminder = { time: v.reminder };
			if (old?.reminder && old.reminder.time === v.reminder && old.due === v.due) {
				reminder.firedFor = old.reminder.firedFor;
			}
		}
		return { recurrence, reminder };
	}

	private promptAdd(presetStatus?: TaskStatus, parentId?: string): void {
		const fields = this.buildFields();
		if (presetStatus) {
			const f = fields.find((x) => x.key === 'status');
			if (f) f.value = presetStatus;
		}
		if (parentId) {
			const f = fields.find((x) => x.key === 'parentId');
			if (f) f.value = parentId;
		}
		new LifePromptModal(this.app, '新建任务', fields, (v) => {
			const s = this.plugin.store.settings;
			const extras = this.parseExtras(v);
			const status = STATUS_ORDER.includes(v.status as TaskStatus) ? (v.status as TaskStatus) : 'todo';
			const rawPri = Number(v.priority);
			const t: TaskItem = {
				id: genId(),
				title: v.title,
				due: v.due ?? '',
				priority: (rawPri === 0 || rawPri === 1 || rawPri === 2 ? rawPri : 1) as TaskPriority,
				done: status === 'done',
				status,
				createdAt: Date.now(),
				tags: parseTags(v.tags ?? ''),
				...(v.note ? { note: v.note } : {}),
				...(v.parentId ? { parentId: v.parentId } : {}),
				...extras,
			};
			s.tasks.push(t);
			this.plugin.store.scheduleSave();
			this.render();
		}).open();
	}

	private promptEdit(id: string, moveOut = false): void {
		const t = this.plugin.store.settings.tasks.find((x) => x.id === id);
		if (!t) return;
		new LifePromptModal(this.app, moveOut ? '编辑并转为任务' : '编辑任务', this.buildFields(t), (v) => {
			t.title = v.title;
			t.due = v.due ?? '';
			const pri = Number(v.priority);
			t.priority = (pri === 0 || pri === 1 || pri === 2 ? pri : 1) as TaskPriority;
			const extras = this.parseExtras(v, t);
			t.recurrence = extras.recurrence;
			t.reminder = extras.reminder;
			t.tags = parseTags(v.tags ?? '');
			if (v.note) t.note = v.note;
			else delete t.note;
			if (v.parentId) t.parentId = v.parentId;
			else delete t.parentId;
			if (moveOut) delete t.inbox;
			setTaskStatus(t, STATUS_ORDER.includes(v.status as TaskStatus) ? (v.status as TaskStatus) : 'todo');
			this.plugin.store.scheduleSave();
			this.render();
		}).open();
	}

	/** 外部入口（兼容旧调用）直接切到收件箱。 */
	showInbox(): void {
		if (this.tab === 'inbox') return;
		this.tab = 'inbox';
		this.render();
	}

	// ---------------------------------------------------------------- 收件箱

	private renderInbox(host: HTMLElement): void {
		const s = this.plugin.store.settings;
		const items = s.tasks.filter((t) => t.inbox);
		const open = items.filter((t) => !t.done).length;
		const done = items.length - open;

		const bar = renderBar(host, items.length ? `收件箱 ${open}/${items.length}` : '收件箱');
		const actions = bar.createDiv({ cls: 'life-todo__bar-actions' });
		const seg = actions.createDiv({ cls: 'life-seg' });
		for (const [value, label] of [
			['all', `全部 ${items.length}`],
			['open', `未完成 ${open}`],
		] as const) {
			const b = seg.createEl('button', {
				text: label,
				cls: 'life-seg__btn' + (this.inboxFilter === value ? ' is-active' : ''),
			});
			b.type = 'button';
			b.addEventListener('click', () => {
				this.inboxFilter = value;
				this.render();
			});
		}
		if (done > 0) {
			const clear = actions.createEl('button', { text: `清空已完成 ${done}` });
			clear.type = 'button';
			clear.addEventListener('click', () => {
				new LifeConfirmModal(
					this.app,
					'清空已完成收件箱',
					`会删除 ${done} 条已完成的收件箱条目，此操作不可恢复。`,
					'清空',
					() => {
						const settings = this.plugin.store.settings;
						settings.tasks = settings.tasks.filter((t) => !(t.inbox && t.done));
						this.plugin.store.scheduleSave();
						this.render();
					},
				).open();
			});
		}

		const quick = host.createDiv({ cls: 'life-quickadd' });
		this.inboxInputEl = quick.createEl('input');
		this.inboxInputEl.value = this.inboxDraft;
		this.inboxInputEl.placeholder = '记一件收件箱条目，回车新建';
		this.inboxInputEl.addEventListener('input', () => {
			this.inboxDraft = this.inboxInputEl?.value ?? '';
		});
		this.inboxInputEl.addEventListener('keydown', (ev: KeyboardEvent) => {
			if (ev.key === 'Enter' && this.inboxInputEl?.value.trim()) {
				ev.preventDefault();
				ev.stopPropagation();
				this.addInbox();
			}
		});

		const visible = this.inboxFilter === 'open' ? items.filter((t) => !t.done) : items;
		if (!visible.length) {
			renderEmpty(host, this.inboxFilter === 'open' ? '没有未完成的收件箱条目，全部清完了。' : '收件箱是空的。上面输入框随手记。');
			return;
		}
		const sorted = [...visible].sort((a, b) => Number(a.done) - Number(b.done) || b.createdAt - a.createdAt);
		const list = host.createDiv({ cls: 'life-todo__list' });
		for (const it of sorted) {
			const row = list.createDiv({ cls: 'life-todo__row' + (it.done ? ' is-done' : '') });
			const box = row.createDiv({ cls: 'life-todo__box', text: it.done ? '☑' : '☐' });
			row.createSpan({ cls: 'life-todo__title', text: it.title });
			row.addEventListener('click', () => this.toggleInbox(it.id));
			row.addEventListener('contextmenu', (ev) => {
				ev.preventDefault();
				this.showInboxMenu(ev, it.id);
			});
			box.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.toggleInbox(it.id);
			});
		}
	}

	private addInbox(): void {
		const title = this.inboxInputEl?.value.trim() ?? this.inboxDraft.trim();
		if (!title) return;
		const s = this.plugin.store.settings;
		s.tasks.push({
			id: genId(),
			title,
			due: '',
			inbox: true,
			priority: 1,
			done: false,
			status: 'todo',
			createdAt: Date.now(),
		});
		this.inboxDraft = '';
		this.plugin.store.scheduleSave();
		this.render();
		this.focusInboxQuickAdd();
	}

	private toggleInbox(id: string): void {
		const t = this.plugin.store.settings.tasks.find((x) => x.id === id);
		if (!t) return;
		setTaskDone(t, !t.done);
		this.plugin.store.scheduleSave();
		this.render();
	}

	/** 重绘会重建输入框；宿主可能把焦点抢回标签栏，重试几次抢回来。 */
	private focusInboxQuickAdd(attempt = 0): void {
		window.setTimeout(() => {
			if (!this.inboxInputEl?.isConnected) return;
			this.inboxInputEl.focus();
			if (document.activeElement !== this.inboxInputEl && attempt < 5) this.focusInboxQuickAdd(attempt + 1);
		}, 30);
	}

	private promptRenameInbox(id: string): void {
		const it = this.plugin.store.settings.tasks.find((x) => x.id === id);
		if (!it) return;
		new LifePromptModal(
			this.app,
			'重命名收件箱条目',
			[{ key: 'title', label: '名称', value: it.title, validate: (v) => (v ? null : '请填名称') }],
			(values) => {
				it.title = values.title;
				this.plugin.store.scheduleSave();
				this.render();
			},
		).open();
	}

	private showInboxMenu(ev: MouseEvent, id: string): void {
		const it = this.plugin.store.settings.tasks.find((x) => x.id === id);
		if (!it) return;
		const menu = new Menu();
		menu.addItem((item) => item.setTitle('编辑并转为任务').setIcon('arrow-up-right').onClick(() => this.promptEdit(id, true)));
		menu.addItem((item) => item.setTitle('重命名').setIcon('pencil').onClick(() => this.promptRenameInbox(id)));
		menu.addItem((item) =>
			item
				.setTitle(it.done ? '标记未完成' : '标记完成')
				.setIcon(it.done ? 'circle' : 'check')
				.onClick(() => this.toggleInbox(id)),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle('删除')
				.setIcon('trash')
				.onClick(() => {
					new LifeConfirmModal(this.app, '删除收件箱条目', `确定删除「${it.title}」？`, '删除', () => {
						const s = this.plugin.store.settings;
						s.tasks = s.tasks.filter((x) => x.id !== id);
						this.plugin.store.scheduleSave();
						this.render();
						new Notice('已删除收件箱条目');
					}).open();
				}),
		);
		menu.showAtMouseEvent(ev);
	}

	async onClose(): Promise<void> {
		await super.onClose();
	}

	/** 大日历快捷加任务入口（calendar.ts 复用）。 */
	static quickAdd(plugin: LifePlugin, app: unknown, due: string, onDone: () => void): void {
		new LifePromptModal(
			app as never,
			`新建任务 · ${due}`,
			[
				{ key: 'title', label: '任务', validate: (v) => (v ? null : '请填标题') },
				{
					key: 'priority',
					label: '优先级',
					type: 'select',
					value: '1',
					options: [
						{ value: '0', label: '低' },
						{ value: '1', label: '中' },
						{ value: '2', label: '高' },
					],
				},
			],
			(values) => {
				const s = plugin.store.settings;
				s.tasks.push({
					id: genId(),
					title: values.title,
					due,
					priority: (Number(values.priority) === 0 || Number(values.priority) === 1 || Number(values.priority) === 2
						? Number(values.priority)
						: 1) as TaskPriority,
					done: false,
					status: 'todo',
					createdAt: Date.now(),
				});
				plugin.store.scheduleSave();
				new Notice('任务已建');
				onDone();
			},
		).open();
	}
}

/** 一级标签的左右键支持；Home/End 跳到首尾。点击后由各视图自行重绘。 */
export function installTabKeys(host: HTMLElement, activeSelector = '.life-panel-tabs'): void {
	host.addEventListener('keydown', (ev: KeyboardEvent) => {
		const target = ev.target;
		if (!(target instanceof HTMLButtonElement) || target.getAttribute('role') !== 'tab') return;
		const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
		const index = tabs.indexOf(target);
		if (index < 0) return;
		let next = -1;
		if (ev.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
		else if (ev.key === 'ArrowRight') next = (index + 1) % tabs.length;
		else if (ev.key === 'Home') next = 0;
		else if (ev.key === 'End') next = tabs.length - 1;
		if (next < 0) return;
		ev.preventDefault();
		tabs[next].focus();
		tabs[next].click();
		window.setTimeout(() => {
			document.querySelector<HTMLButtonElement>(`${activeSelector} [role="tab"][aria-selected="true"]`)?.focus();
		}, 0);
	});
}
