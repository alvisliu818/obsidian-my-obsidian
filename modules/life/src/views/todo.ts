/**
 * 代办面板（2026-12-04 完善）：随手 checklist。
 * 顶部快加输入（Enter 新建）；全部/未完成筛选；条目点击完成、双击改名；
 * 右键改名/删除（二次确认）；清空已完成也二次确认。
 */
import { ItemView, Menu, Notice, type WorkspaceLeaf } from 'obsidian';
import type LifePlugin from '../main';
import { genId } from '../util';
import { LifeConfirmModal, LifePromptModal, renderBar, renderEmpty } from './common';

export const VIEW_LIFE_TODO = 'life-todo';

type TodoFilter = 'all' | 'open';

export class LifeTodoView extends ItemView {
	private inputEl: HTMLInputElement | null = null;
	private filter: TodoFilter = 'all';
	/** 标题可由宿主面板改写（任务 → 收件箱）。 */
	heading = '代办';

	constructor(leaf: WorkspaceLeaf, private plugin: LifePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_LIFE_TODO;
	}

	getDisplayText(): string {
		return '代办';
	}

	getIcon(): string {
		return 'list-checks';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('life-todo');
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const items = this.plugin.store.settings.todos;
		const open = items.filter((t) => !t.done).length;
		const done = items.length - open;

		const bar = renderBar(contentEl, items.length ? `${this.heading} ${open}/${items.length}` : this.heading);
		const actions = bar.createDiv({ cls: 'life-todo__bar-actions' });
		const seg = actions.createDiv({ cls: 'life-seg' });
		for (const [value, label] of [
			['all', `全部 ${items.length}`],
			['open', `未完成 ${open}`],
		] as const) {
			const b = seg.createEl('button', {
				text: label,
				cls: 'life-seg__btn' + (this.filter === value ? ' is-active' : ''),
			});
			b.type = 'button';
			b.addEventListener('click', () => {
				this.filter = value;
				this.render();
			});
		}
		if (done > 0) {
			const clear = actions.createEl('button', { text: `清空已完成 ${done}` });
			clear.type = 'button';
			clear.addEventListener('click', () => {
				new LifeConfirmModal(
					this.app,
					'清空已完成代办',
					`会删除 ${done} 条已完成的代办，此操作不可恢复。`,
					'清空',
					() => {
						const s = this.plugin.store.settings;
						s.todos = s.todos.filter((t) => !t.done);
						this.plugin.store.scheduleSave();
						this.render();
					},
				).open();
			});
		}

		const quick = contentEl.createDiv({ cls: 'life-quickadd' });
		this.inputEl = quick.createEl('input');
		this.inputEl.placeholder = '记一件代办，回车新建';
		this.inputEl.addEventListener('keydown', (ev: KeyboardEvent) => {
			if (ev.key === 'Enter' && this.inputEl?.value.trim()) {
				// 拦住 Enter：宿主全局热键会在冒泡阶段把焦点抢到标签栏。
				ev.preventDefault();
				ev.stopPropagation();
				this.add();
			}
		});

		const visible = this.filter === 'open' ? items.filter((t) => !t.done) : items;
		if (!visible.length) {
			renderEmpty(contentEl, this.filter === 'open' ? '没有未完成的代办，全部清完了。' : '还没有代办。上面输入框随手记。');
			return;
		}
		const sorted = [...visible].sort((a, b) => Number(a.done) - Number(b.done) || b.createdAt - a.createdAt);
		const list = contentEl.createDiv({ cls: 'life-todo__list' });
		for (const it of sorted) {
			const row = list.createDiv({ cls: 'life-todo__row' + (it.done ? ' is-done' : '') });
			const box = row.createDiv({ cls: 'life-todo__box', text: it.done ? '☑' : '☐' });
			row.createSpan({ cls: 'life-todo__title', text: it.title });
			row.addEventListener('click', () => {
				it.done = !it.done;
				it.doneAt = it.done ? Date.now() : undefined;
				this.plugin.store.scheduleSave();
				this.render();
			});
			row.addEventListener('contextmenu', (ev) => {
				ev.preventDefault();
				this.showRowMenu(ev, it.id);
			});
			box.addEventListener('click', (ev) => {
				ev.stopPropagation();
				it.done = !it.done;
				it.doneAt = it.done ? Date.now() : undefined;
				this.plugin.store.scheduleSave();
				this.render();
			});
		}
	}

	private add(): void {
		const title = this.inputEl?.value.trim();
		if (!title) return;
		const s = this.plugin.store.settings;
		s.todos.push({ id: genId(), title, done: false, createdAt: Date.now() });
		this.plugin.store.scheduleSave();
		this.render();
		this.focusQuickAdd();
	}

	/** 重绘会重建输入框；宿主可能把焦点抢回标签栏，重试几次抢回来。 */
	private focusQuickAdd(attempt = 0): void {
		window.setTimeout(() => {
			if (!this.inputEl?.isConnected) return;
			this.inputEl.focus();
			if (document.activeElement !== this.inputEl && attempt < 5) this.focusQuickAdd(attempt + 1);
		}, 30);
	}

	private promptRename(id: string): void {
		const it = this.plugin.store.settings.todos.find((x) => x.id === id);
		if (!it) return;
		new LifePromptModal(
			this.app,
			'重命名代办',
			[{ key: 'title', label: '名称', value: it.title, validate: (v) => (v ? null : '请填名称') }],
			(values) => {
				it.title = values.title;
				this.plugin.store.scheduleSave();
				this.render();
			},
		).open();
	}

	private showRowMenu(ev: MouseEvent, id: string): void {
		const it = this.plugin.store.settings.todos.find((x) => x.id === id);
		if (!it) return;
		const menu = new Menu();
		menu.addItem((item) => item.setTitle('重命名').setIcon('pencil').onClick(() => this.promptRename(id)));
		menu.addItem((item) =>
			item
				.setTitle(it.done ? '标记未完成' : '标记完成')
				.setIcon(it.done ? 'circle' : 'check')
				.onClick(() => {
					it.done = !it.done;
					it.doneAt = it.done ? Date.now() : undefined;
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
					new LifeConfirmModal(this.app, '删除代办', `确定删除「${it.title}」？`, '删除', () => {
						const s = this.plugin.store.settings;
						s.todos = s.todos.filter((x) => x.id !== id);
						this.plugin.store.scheduleSave();
						this.render();
						new Notice('已删除代办');
					}).open();
				}),
		);
		menu.showAtMouseEvent(ev);
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}
}
