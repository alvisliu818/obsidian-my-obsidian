/**
 * 倒数日面板（2026-12-04 完善）：生日/纪念日支持每年重复，按下一次到期日
 * 计算 D-x；支持置顶、备注、编辑与删除确认。
 */
import { ItemView, Menu, type WorkspaceLeaf } from 'obsidian';
import type LifePlugin from '../main';
import { ddayLabel, genId, todayKey } from '../util';
import { compareDDay, ddayDateLabel, ddayOccurrence, normalizeDDay } from '../ddayModel';
import { LifeConfirmModal, LifePromptModal, renderBar, renderEmpty, type PromptField } from './common';

export const VIEW_LIFE_DDAY = 'life-dday';

export class LifeDdayView extends ItemView {
	constructor(leaf: WorkspaceLeaf, private plugin: LifePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_LIFE_DDAY;
	}

	getDisplayText(): string {
		return '倒数日';
	}

	getIcon(): string {
		return 'calendar-clock';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('life-dday');
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const today = todayKey();
		const items = [...this.plugin.store.settings.ddays].sort((a, b) => compareDDay(a, b, today));

		const bar = renderBar(contentEl, '倒数日');
		const actions = bar.createDiv({ cls: 'life-dday__bar-actions' });
		const pinned = items.filter((x) => x.pinned).length;
		if (items.length) {
			actions.createSpan({
				cls: 'life-dday__summary',
				text: `共 ${items.length} 个${pinned ? ` · 置顶 ${pinned}` : ''}`,
			});
		}
		const add = actions.createEl('button', { text: '添加', cls: 'mod-cta' });
		add.type = 'button';
		add.addEventListener('click', () => this.promptAdd());

		if (!items.length) {
			renderEmpty(contentEl, '还没有倒数日。添加一个纪念日/截止日，按 D-x 倒数；生日可选「每年重复」。');
			return;
		}
		const list = contentEl.createDiv({ cls: 'life-dday__list' });
		for (const it of items) this.renderRow(list, it, today);
	}

	private renderRow(host: HTMLElement, it: (typeof this.plugin.store.settings.ddays)[number], today: string): void {
		const occurrence = ddayOccurrence(it, today);
		const label = ddayLabel(occurrence, today) ?? '--';
		const row = host.createDiv({ cls: 'life-dday__row' + (it.pinned ? ' is-pinned' : '') });
		if (it.pinned) row.createSpan({ cls: 'life-dday__pin', text: '📌' });
		row.createSpan({ cls: 'life-dday__emoji', text: it.emoji ?? '' });
		const body = row.createDiv({ cls: 'life-dday__body' });
		const title = body.createDiv({ cls: 'life-dday__title' });
		title.createSpan({ cls: 'life-dday__name', text: it.title });
		if (it.repeatYearly) title.createSpan({ cls: 'life-dday__tag', text: '每年' });
		const meta: string[] = [ddayDateLabel(it)];
		if (it.repeatYearly) meta.push(`下次 ${occurrence}`);
		body.createDiv({ cls: 'life-dday__date', text: meta.join(' · ') });
		if (it.note) body.createDiv({ cls: 'life-dday__note', text: it.note });

		const badge = row.createDiv({ cls: 'life-dday__badge' });
		badge.addClass(label === 'D-Day' ? 'is-today' : label.startsWith('D-') ? 'is-future' : 'is-past');
		badge.setText(label);

		row.addEventListener('click', () => this.promptEdit(it.id));
		row.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			this.showRowMenu(ev, it.id);
		});
	}

	private showRowMenu(ev: MouseEvent, id: string): void {
		const it = this.plugin.store.settings.ddays.find((x) => x.id === id);
		if (!it) return;
		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setTitle(it.pinned ? '取消置顶' : '置顶')
				.setIcon(it.pinned ? 'pin-off' : 'pin')
				.onClick(() => {
					it.pinned = !it.pinned;
					this.plugin.store.scheduleSave();
					this.render();
				}),
		);
		menu.addItem((item) => item.setTitle('编辑').setIcon('pencil').onClick(() => this.promptEdit(id)));
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle('删除')
				.setIcon('trash')
				.onClick(() => {
					new LifeConfirmModal(this.app, '删除倒数日', `确定删除「${it.title}」？`, '删除', () => {
						const s = this.plugin.store.settings;
						s.ddays = s.ddays.filter((x) => x.id !== id);
						this.plugin.store.scheduleSave();
						this.render();
					}).open();
				}),
		);
		menu.showAtMouseEvent(ev);
	}

	private promptAdd(): void {
		new LifePromptModal(
			this.app,
			'添加倒数日',
			this.fields(),
			(values) => {
				const s = this.plugin.store.settings;
				const item = normalizeDDay({
					id: genId(),
					title: values.title,
					date: values.date,
					emoji: values.emoji,
					note: values.note,
					repeatYearly: values.repeat === 'yearly',
				});
				s.ddays.push(item);
				this.plugin.store.scheduleSave();
				this.render();
			},
		).open();
	}

	private promptEdit(id: string): void {
		const it = this.plugin.store.settings.ddays.find((x) => x.id === id);
		if (!it) return;
		new LifePromptModal(
			this.app,
			'编辑倒数日',
			this.fields(it),
			(values) => {
				it.title = values.title;
				it.date = values.date;
				it.emoji = values.emoji || undefined;
				it.note = values.note || undefined;
				it.repeatYearly = values.repeat === 'yearly' || undefined;
				this.plugin.store.scheduleSave();
				this.render();
			},
		).open();
	}

	private fields(it?: (typeof this.plugin.store.settings.ddays)[number]): PromptField[] {
		return [
			{ key: 'title', label: '名称', value: it?.title ?? '', placeholder: '生日 / 截止日…', validate: (v: string) => (v ? null : '请填名称') },
			{ key: 'date', label: '目标日', type: 'date' as const, value: it?.date ?? todayKey(), validate: (v: string) => (v ? null : '请选日期') },
			{ key: 'emoji', label: '图标（可选）', value: it?.emoji ?? '', placeholder: '🎂 ✈️ 🎯' },
			{
				key: 'repeat',
				label: '重复',
				type: 'select' as const,
				value: it?.repeatYearly ? 'yearly' : 'none',
				options: [
					{ value: 'none', label: '不重复' },
					{ value: 'yearly', label: '每年重复' },
				],
			},
			{ key: 'note', label: '备注（可选）', type: 'textarea' as const, value: it?.note ?? '' },
		];
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}
}
