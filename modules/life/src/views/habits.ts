/**
 * 习惯面板（2026-12-04 重构）：
 * 一行一个习惯 = 图标/名称/频率徽章/连续🔥/今日按钮 + 最近 7 天点格；
 * 点名称展开详情：18 周热力图、当前/最长连续、近 N 天完成率、累计天数、
 * 建立日与说明，以及编辑/跳过/归档/排序/删除。
 *
 * 交互口径：
 * - 今日按钮：未达标点一下打卡；多目标（target>1）每点一次 +1，达标后再点清零；
 *   Shift+点击 −1。非安排日/跳过日有独立状态。
 * - 7 天点格同样可点、可 Shift 减；右键出完整菜单。
 * - 跳过 = 休假/生病，不算断签也不进完成率分母。
 * - 归档不删数据，默认隐藏；可在「已归档」分段恢复。
 */
import { ItemView, Menu, Notice, type WorkspaceLeaf } from 'obsidian';
import type LifePlugin from '../main';
import type { HabitItem, HabitSchedule } from '../types';
import { genId, parseDateKey, recentDayKeys, todayKey, WEEKDAY_LABELS } from '../util';
import {
	habitBestStreak,
	habitCount,
	habitDueOn,
	habitHeatmap,
	habitIsDone,
	habitIsSkipped,
	habitMilestoneCrossed,
	habitNextMilestone,
	habitPeriod,
	habitScheduleLabel,
	habitStats,
	habitStreak,
	habitTarget,
	habitTodayState,
	habitWeekMet,
	habitWeeklyTarget,
	decrementHabit,
	incrementHabit,
	setHabitCount,
	setHabitSkipped,
	weekdayIndex,
} from '../habitModel';
import { LifeConfirmModal, LifePromptModal, renderBar, renderEmpty, type PromptField } from './common';

export const VIEW_LIFE_HABITS = 'life-habits';

const HABIT_COLORS = ['#eac54f', '#7bd17b', '#7ab8f5', '#f0a0c8', '#b48ef5'];

const WEEKDAY_CHIPS = WEEKDAY_LABELS.map((label, i) => ({ value: String(i), label }));

const SCHEDULE_OPTIONS = [
	{ value: 'daily', label: '每天' },
	{ value: 'weekdays', label: '指定星期' },
	{ value: 'weekly', label: '每周 N 次' },
];

export class LifeHabitsView extends ItemView {
	/** 展开统计的习惯 id（视图内瞬态，不落盘） */
	private expanded = new Set<string>();
	/** false = 进行中，true = 已归档 */
	private showArchived = false;

	constructor(leaf: WorkspaceLeaf, private plugin: LifePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_LIFE_HABITS;
	}

	getDisplayText(): string {
		return '习惯';
	}

	getIcon(): string {
		return 'flame';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('life-habits');
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const today = todayKey();
		const s = this.plugin.store.settings;

		const bar = renderBar(contentEl, '习惯');
		const actions = bar.createDiv({ cls: 'life-habits__bar-actions' });
		const seg = actions.createDiv({ cls: 'life-habits__seg' });
		for (const [archived, label] of [
			[false, '进行中'],
			[true, '已归档'],
		] as const) {
			const b = seg.createEl('button', {
				text: label,
				cls: 'life-habits__seg-btn' + (archived === this.showArchived ? ' is-active' : ''),
			});
			b.type = 'button';
			b.addEventListener('click', () => {
				if (this.showArchived === archived) return;
				this.showArchived = archived;
				this.render();
			});
		}
		const add = actions.createEl('button', { text: '新建习惯', cls: 'mod-cta' });
		add.type = 'button';
		add.addEventListener('click', () => this.openHabitForm(null));

		if (!s.habits.length) {
			renderEmpty(contentEl, '还没有习惯。建一个（喝水 / 拉伸 / 背单词…），每天点一下打卡。');
			return;
		}

		if (this.showArchived) {
			const archived = s.habits.filter((h) => h.archived);
			if (!archived.length) {
				renderEmpty(contentEl, '没有已归档的习惯。归档只是收起来，记录都还在。');
				return;
			}
			const list = contentEl.createDiv({ cls: 'life-habits__list' });
			for (const h of archived) this.renderRow(list, h, today);
			return;
		}

		const active = s.habits.filter((h) => !h.archived);
		if (!active.length) {
			renderEmpty(contentEl, '进行中的习惯都归档了。切到「已归档」可以恢复。');
			return;
		}

		const due = active.filter(
			(h) =>
				h.start <= today &&
				habitDueOn(h, today) &&
				!habitIsSkipped(h, today) &&
				(!habitWeekMet(h, today) || habitIsDone(h, today)),
		);
		const done = due.filter((h) => habitIsDone(h, today)).length;
		const best = active.reduce((m, h) => Math.max(m, habitBestStreak(h, today)), 0);
		const summary = contentEl.createDiv({ cls: 'life-habits__summary' });
		summary.createSpan({ text: `${Number(today.slice(5, 7))} 月 ${Number(today.slice(8, 10))} 日 · 周${WEEKDAY_LABELS[weekdayIndex(today)]}` });
		summary.createSpan({ cls: 'life-habits__summary-sep', text: '·' });
		summary.createSpan({ text: '今日完成 ' });
		summary.createSpan({ cls: 'life-habits__summary-strong', text: `${done}/${due.length}` });
		if (best > 0) {
			summary.createSpan({ cls: 'life-habits__summary-sep', text: '·' });
			summary.createSpan({ text: '最长连续 ' });
			summary.createSpan({ cls: 'life-habits__summary-strong', text: String(best) });
			summary.createSpan({ text: ' 天' });
		}

		const list = contentEl.createDiv({ cls: 'life-habits__list' });
		for (const h of active) this.renderRow(list, h, today);
	}

	private renderRow(list: HTMLElement, h: HabitItem, today: string): void {
		const color = h.color ?? HABIT_COLORS[0];
		const row = list.createDiv({ cls: 'life-habits__row' + (h.archived ? ' is-archived' : '') });

		const head = row.createDiv({ cls: 'life-habits__head' });
		const name = head.createEl('button', { cls: 'life-habits__name' });
		name.type = 'button';
		name.setAttribute('title', '展开 / 收起统计');
		name.createSpan({ cls: 'life-habits__chevron', text: this.expanded.has(h.id) ? '▾' : '▸' });
		if (h.emoji) name.createSpan({ cls: 'life-habits__emoji', text: h.emoji });
		name.createSpan({ cls: 'life-habits__name-text', text: h.name });
		name.createSpan({ cls: 'life-habits__badge', text: habitScheduleLabel(h) });
		name.addEventListener('click', () => {
			if (this.expanded.has(h.id)) this.expanded.delete(h.id);
			else this.expanded.add(h.id);
			this.render();
		});

		const streakValue = habitStreak(h, today);
		const streak = head.createDiv({ cls: 'life-habits__streak' + (streakValue > 0 ? '' : ' is-zero') });
		streak.createSpan({ cls: 'life-habits__streak-flame', text: '🔥' });
		streak.createSpan({ cls: 'life-habits__streak-num', text: String(streakValue) });
		if (habitPeriod(h) === 'week') streak.createSpan({ cls: 'life-habits__streak-unit', text: '周' });

		if (h.archived) {
			head.createSpan({ cls: 'life-habits__today is-archived', text: '已归档' });
		} else {
			const state = habitTodayState(h, today);
			const todayBtn = head.createEl('button', {
				cls: `life-habits__today is-${state}`,
				text: this.todayButtonText(h, today),
			});
			todayBtn.type = 'button';
			todayBtn.setAttribute('title', this.todayButtonTitle(h, today));
			todayBtn.addEventListener('click', (ev) => this.onTodayClick(h, ev, today));
			todayBtn.addEventListener('contextmenu', (ev) => {
				ev.preventDefault();
				this.openRowMenu(ev, h, today);
			});
		}

		const strip = row.createDiv({ cls: 'life-habits__strip' });
		for (const key of recentDayKeys(7, today)) {
			const count = habitCount(h, key);
			const done = habitIsDone(h, key);
			const skipped = habitIsSkipped(h, key);
			const due = habitDueOn(h, key);
			const cell = strip.createDiv({ cls: 'life-habits__cell' + (key === today ? ' is-today' : '') });
			const d = parseDateKey(key);
			let text = d ? String(d.getDate()) : key.slice(8);
			if (skipped) {
				cell.addClass('is-skipped');
				text = '休';
			} else if (done) {
				cell.addClass('is-done');
				cell.style.background = color;
				text = habitTarget(h) > 1 ? String(count) : '✓';
			} else if (count > 0) {
				cell.addClass('is-partial');
				cell.style.borderColor = color;
				cell.style.color = color;
				text = String(count);
			} else if (!due) {
				cell.addClass('is-off');
			}
			cell.setText(text);
			cell.setAttribute('title', this.cellTitle(h, key));
			cell.addEventListener('click', (ev) => {
				if (h.archived || key > today) return;
				this.onCellClick(h, key, ev, today);
			});
			cell.addEventListener('contextmenu', (ev) => {
				ev.preventDefault();
				this.openRowMenu(ev, h, today);
			});
		}

		if (this.expanded.has(h.id)) this.renderDetail(row, h, today);
	}

	private renderDetail(row: HTMLElement, h: HabitItem, today: string): void {
		const color = h.color ?? HABIT_COLORS[0];
		const detail = row.createDiv({ cls: 'life-habits__detail' });
		const stats = habitStats(h, today);

		const heatWrap = detail.createDiv({ cls: 'life-habits__heat-wrap' });
		heatWrap.createDiv({ cls: 'life-habits__detail-title', text: '最近 18 周' });
		const heat = heatWrap.createDiv({ cls: 'life-habits__heat' });
		for (const week of habitHeatmap(h, today, 18)) {
			const col = heat.createDiv({ cls: 'life-habits__heat-col' });
			for (const cell of week.cells) {
				const el = col.createDiv({ cls: 'life-habits__heat-cell' });
				if (cell.level > 0) {
					el.style.background = color;
					el.style.opacity = String(0.22 + cell.level * 0.18);
				}
				if (cell.skipped) el.addClass('is-skipped');
				if (cell.future) el.addClass('is-future');
				if (!cell.due && !cell.skipped) el.addClass('is-off');
				el.setAttribute('title', this.cellTitle(h, cell.key));
			}
		}

		const chips = detail.createDiv({ cls: 'life-habits__stats' });
		const addStat = (label: string, value: string): void => {
			const chip = chips.createDiv({ cls: 'life-habits__stat' });
			chip.createSpan({ cls: 'life-habits__stat-label', text: label });
			chip.createSpan({ cls: 'life-habits__stat-value', text: value });
		};
		const unit = stats.period === 'week' ? '周' : '天';
		addStat('当前连续', `${stats.current} ${unit}`);
		addStat('最长连续', `${stats.best} ${unit}`);
		addStat(stats.windowLabel + '完成率', `${Math.round(stats.rate * 100)}%`);
		addStat('累计达标', `${stats.totalDays} 天`);

		const next = habitNextMilestone(stats.current, stats.period);
		const milestone = detail.createDiv({ cls: 'life-habits__milestone' });
		if (next) {
			milestone.createSpan({ text: '下个里程碑 ' });
			milestone.createSpan({ cls: 'life-habits__summary-strong', text: `${next} ${unit}` });
			milestone.createSpan({ text: ` · 还差 ${next - stats.current} ${unit}` });
		} else {
			milestone.createSpan({ text: `已到最高里程碑 ${stats.current} ${unit}` });
		}

		const meta = detail.createDiv({ cls: 'life-habits__meta' });
		meta.createSpan({ text: `建立于 ${h.start} · ${habitScheduleLabel(h)}` });
		if (h.note) meta.createSpan({ cls: 'life-habits__note', text: h.note });

		const actions = detail.createDiv({ cls: 'life-habits__detail-actions' });
		const addBtn = (label: string, onClick: () => void, cls = ''): void => {
			const b = actions.createEl('button', { text: label, cls: 'life-habits__action-btn' + (cls ? ' ' + cls : '') });
			b.type = 'button';
			b.addEventListener('click', onClick);
		};
		addBtn('编辑', () => this.openHabitForm(h.id));
		if (
			!h.archived &&
			habitDueOn(h, today) &&
			(habitIsSkipped(h, today) || (!habitIsDone(h, today) && !habitWeekMet(h, today)))
		) {
			addBtn(habitIsSkipped(h, today) ? '取消跳过' : '今日跳过', () => this.toggleSkip(h, today));
		}
		addBtn(h.archived ? '恢复' : '归档', () => this.toggleArchive(h));
		addBtn('上移', () => this.moveHabit(h.id, -1));
		addBtn('下移', () => this.moveHabit(h.id, 1));
		addBtn('删除', () => this.confirmDelete(h), 'is-danger');
	}

	private todayButtonText(h: HabitItem, today: string): string {
		const state = habitTodayState(h, today);
		const target = habitTarget(h);
		const count = habitCount(h, today);
		switch (state) {
			case 'done':
				return target > 1 ? `✓ ${count}/${target}` : '✓ 已打卡';
			case 'partial':
				return `${count}/${target}`;
			case 'off':
				return '休息';
			case 'skipped':
				return '跳过';
			case 'week-met':
				return '本周达标';
			case 'upcoming':
				return '未开始';
			case 'archived':
				return '已归档';
			default:
				return target > 1 ? `0/${target}` : '打卡';
		}
	}

	private todayButtonTitle(h: HabitItem, today: string): string {
		const state = habitTodayState(h, today);
		if (state === 'off') return `${habitScheduleLabel(h)}，今天不是安排日`;
		if (state === 'week-met') return `本周目标 ${habitWeeklyTarget(h)} 次已完成，休息一下`;
		if (state === 'skipped') return '今天已跳过（不断签）；点击恢复并打卡';
		if (habitTarget(h) > 1) return '点击 +1，达标后点击清零；Shift+点击 −1；右键更多';
		return '点击打卡 / 取消；右键更多';
	}

	private cellTitle(h: HabitItem, key: string): string {
		const parts = [key];
		if (habitIsSkipped(h, key)) parts.push('跳过（不断签）');
		else if (habitIsDone(h, key)) parts.push('已达标');
		else if (!habitDueOn(h, key)) parts.push('非安排日');
		else if (habitCount(h, key) > 0) parts.push(`${habitCount(h, key)}/${habitTarget(h)}`);
		if (h.note) parts.push(h.note);
		return parts.join(' · ');
	}

	// ------------------------------------------------------------ 交互

	private onTodayClick(h: HabitItem, ev: MouseEvent, today: string): void {
		if (h.archived) return;
		if (today < h.start) {
			new Notice(`「${h.name}」从 ${h.start} 开始`);
			return;
		}
		if (!habitDueOn(h, today)) {
			new Notice(`「${h.name}」今天不是安排日（${habitScheduleLabel(h)}）`);
			return;
		}
		if (habitWeekMet(h, today) && !habitIsDone(h, today)) {
			if (habitIsSkipped(h, today)) {
				setHabitSkipped(h, today, false);
				this.plugin.store.scheduleSave();
				this.render();
			} else {
				new Notice(`「${h.name}」本周 ${habitWeeklyTarget(h)} 次目标已完成`);
			}
			return;
		}
		this.mutate(
			h,
			() => {
				if (habitIsSkipped(h, today)) setHabitSkipped(h, today, false);
				if (ev.shiftKey) decrementHabit(h, today);
				else if (habitIsDone(h, today)) setHabitCount(h, today, 0);
				else incrementHabit(h, today);
			},
			today,
		);
	}

	private onCellClick(h: HabitItem, key: string, ev: MouseEvent, today: string): void {
		if (key < h.start) return;
		if (!habitDueOn(h, key)) {
			new Notice(`「${h.name}」${key} 不是安排日（${habitScheduleLabel(h)}）`);
			return;
		}
		this.mutate(
			h,
			() => {
				if (ev.shiftKey) decrementHabit(h, key);
				else if (habitIsDone(h, key)) setHabitCount(h, key, 0);
				else incrementHabit(h, key);
			},
			today,
		);
	}

	/** 统一变更入口：保存 + 里程碑/全清提示 + 重绘。 */
	private mutate(h: HabitItem, fn: () => void, today: string): void {
		const beforeStreak = habitStreak(h, today);
		const beforeAll = this.allDueDone(today);
		fn();
		this.plugin.store.scheduleSave();
		const afterStreak = habitStreak(h, today);
		const period = habitPeriod(h);
		const milestone = habitMilestoneCrossed(beforeStreak, afterStreak, period);
		if (milestone) {
			new Notice(`🔥「${h.name}」连续 ${milestone} ${period === 'week' ? '周' : '天'}了`);
		}
		if (!beforeAll && this.allDueDone(today)) {
			new Notice('🎉 今天的习惯全部完成');
		}
		this.render();
	}

	private allDueDone(today: string): boolean {
		const due = this.plugin.store.settings.habits.filter(
			(h) =>
				!h.archived &&
				h.start <= today &&
				habitDueOn(h, today) &&
				!habitIsSkipped(h, today) &&
				(!habitWeekMet(h, today) || habitIsDone(h, today)),
		);
		return due.length > 0 && due.every((h) => habitIsDone(h, today));
	}

	private toggleSkip(h: HabitItem, today: string): void {
		if (!habitIsSkipped(h, today) && habitIsDone(h, today)) {
			new Notice('今天已经打卡，不需要跳过');
			return;
		}
		const next = !habitIsSkipped(h, today);
		setHabitSkipped(h, today, next);
		this.plugin.store.scheduleSave();
		new Notice(next ? `「${h.name}」今天跳过，连续不会断` : `「${h.name}」已恢复今日打卡`);
		this.render();
	}

	private toggleArchive(h: HabitItem): void {
		h.archived = !h.archived;
		if (h.archived) h.archivedAt = todayKey();
		else delete h.archivedAt;
		this.plugin.store.scheduleSave();
		this.render();
		new Notice(h.archived ? `已归档「${h.name}」，可在「已归档」恢复` : `已恢复「${h.name}」`);
	}

	private moveHabit(id: string, delta: number): void {
		const arr = this.plugin.store.settings.habits;
		const idx = arr.findIndex((h) => h.id === id);
		if (idx < 0) return;
		const target = idx + delta;
		if (target < 0 || target >= arr.length) return;
		const [item] = arr.splice(idx, 1);
		arr.splice(target, 0, item);
		this.plugin.store.scheduleSave();
		this.render();
	}

	private confirmDelete(h: HabitItem): void {
		new LifeConfirmModal(
			this.app,
			'删除习惯',
			`「${h.name}」的打卡与统计记录会一起删除，此操作不可恢复。`,
			'删除',
			() => {
				const s = this.plugin.store.settings;
				s.habits = s.habits.filter((x) => x.id !== h.id);
				this.plugin.store.scheduleSave();
				this.render();
			},
		).open();
	}

	private openRowMenu(ev: MouseEvent, h: HabitItem, today: string): void {
		const menu = new Menu();
		menu.addItem((item) => item.setTitle('编辑').setIcon('pencil').onClick(() => this.openHabitForm(h.id)));
		if (!h.archived) {
			menu.addItem((item) =>
				item
					.setTitle('今日打卡 / 取消')
					.setIcon('check')
					.onClick(() => this.onTodayClick(h, new MouseEvent('click'), today)),
			);
			if (habitIsSkipped(h, today) || (!habitIsDone(h, today) && !habitWeekMet(h, today))) {
				menu.addItem((item) =>
					item
						.setTitle(habitIsSkipped(h, today) ? '取消今日跳过' : '今日跳过（不断签）')
						.setIcon('calendar-off')
						.onClick(() => this.toggleSkip(h, today)),
				);
			}
		}
		menu.addSeparator();
		menu.addItem((item) => item.setTitle('上移').setIcon('arrow-up').onClick(() => this.moveHabit(h.id, -1)));
		menu.addItem((item) => item.setTitle('下移').setIcon('arrow-down').onClick(() => this.moveHabit(h.id, 1)));
		menu.addItem((item) =>
			item
				.setTitle(h.archived ? '恢复' : '归档')
				.setIcon(h.archived ? 'archive-restore' : 'archive')
				.onClick(() => this.toggleArchive(h)),
		);
		menu.addSeparator();
		menu.addItem((item) => item.setTitle('删除').setIcon('trash').onClick(() => this.confirmDelete(h)));
		menu.showAtMouseEvent(ev);
	}

	// ------------------------------------------------------------ 表单

	private openHabitForm(id: string | null): void {
		const s = this.plugin.store.settings;
		const h = id ? s.habits.find((x) => x.id === id) : null;
		if (id && !h) return;
		const kind = h?.schedule?.kind ?? 'daily';
		const fields: PromptField[] = [
			{
				key: 'name',
				label: '名称',
				value: h?.name ?? '',
				placeholder: '每天喝水',
				validate: (v: string) => (v ? null : '请填名称'),
			},
			{ key: 'emoji', label: '图标', value: h?.emoji ?? '', placeholder: '可选，如 💧' },
			{
				key: 'target',
				label: '每日目标次数',
				value: String(h?.target ?? 1),
				placeholder: '1',
				validate: (v: string) => {
					const n = Number(v);
					if (!Number.isInteger(n) || n < 1 || n > 99) return '1–99 的整数';
					return null;
				},
			},
			{
				key: 'schedule',
				label: '重复',
				type: 'select' as const,
				value: kind,
				options: SCHEDULE_OPTIONS,
			},
			{
				key: 'weekdays',
				label: '星期',
				type: 'chips' as const,
				value: h?.schedule?.kind === 'weekdays' ? (h.schedule.weekdays ?? []).join(',') : '',
				options: WEEKDAY_CHIPS,
				showWhen: [{ key: 'schedule', equals: 'weekdays' }],
			},
			{
				key: 'perWeek',
				label: '每周次数',
				type: 'number' as const,
				value: String(h?.schedule?.perWeek ?? 3),
				showWhen: [{ key: 'schedule', equals: 'weekly' }],
				validate: (v: string) => {
					if (!v) return null;
					const n = Number(v);
					if (!Number.isInteger(n) || n < 1 || n > 7) return '1–7 的整数';
					return null;
				},
			},
			{
				key: 'note',
				label: '说明',
				type: 'textarea' as const,
				value: h?.note ?? '',
				placeholder: '为什么做 / 怎么做（可选）',
			},
		];
		new LifePromptModal(this.app, h ? '编辑习惯' : '新建习惯', fields, (values) => {
			const target = Math.min(99, Math.max(1, Math.round(Number(values.target) || 1)));
			const schedule = parseSchedule(values);
			if (h) {
				h.name = values.name;
				h.emoji = values.emoji || undefined;
				h.target = target > 1 ? target : undefined;
				h.schedule = schedule;
				h.note = values.note || undefined;
			} else {
				s.habits.push({
					id: genId(),
					name: values.name,
					color: HABIT_COLORS[s.habits.length % HABIT_COLORS.length],
					emoji: values.emoji || undefined,
					start: todayKey(),
					logs: {},
					target: target > 1 ? target : undefined,
					schedule,
					note: values.note || undefined,
				});
			}
			this.plugin.store.scheduleSave();
			this.render();
		}).open();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}
}

/** 表单值 → schedule（空/每天返回 undefined，保持数据干净）。 */
function parseSchedule(values: Record<string, string>): HabitSchedule | undefined {
	if (values.schedule === 'weekdays') {
		const days = [
			...new Set(
				(values.weekdays ?? '')
					.split(',')
					.map(Number)
					.filter((n) => Number.isInteger(n) && n >= 0 && n <= 6),
			),
		].sort((a, b) => a - b);
		if (days.length > 0 && days.length < 7) return { kind: 'weekdays', weekdays: days };
		return undefined;
	}
	if (values.schedule === 'weekly') {
		const n = Math.round(Number(values.perWeek));
		return { kind: 'weekly', perWeek: Number.isFinite(n) ? Math.min(7, Math.max(1, n)) : 3 };
	}
	return undefined;
}
