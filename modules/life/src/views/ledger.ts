/**
 * 记账面板（2026-12-04 完善）：收入/支出流水。
 * 月份汇总 + 支出分类条 + 按日流水；支持编辑、删除确认、分类下拉与两位小数。
 */
import { ItemView, Menu, Notice, TFile, TFolder, type WorkspaceLeaf } from 'obsidian';
import type LifePlugin from '../main';
import { dateKey, formatMoney, genId, parseAmount, sumLedgerMonth } from '../util';
import { LifeConfirmModal, LifePromptModal, renderBar, renderEmpty } from './common';
import { entriesToCsv, parseLedgerCsv } from '../ledgerCsv';
import { pickVaultFile } from './filePick';

export const VIEW_LIFE_LEDGER = 'life-ledger';

export class LifeLedgerView extends ItemView {
	/** 当前查看的月份 yyyy-mm */
	private month = dateKey(new Date()).slice(0, 7);

	constructor(leaf: WorkspaceLeaf, private plugin: LifePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_LIFE_LEDGER;
	}

	getDisplayText(): string {
		return '记账';
	}

	getIcon(): string {
		return 'wallet';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('life-ledger');
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const entries = this.plugin.store.settings.ledger;
		const monthEntries = entries
			.filter((e) => e.date.startsWith(this.month))
			.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

		const bar = renderBar(contentEl, `记账 · ${this.month}`);
		const actions = bar.createDiv({ cls: 'life-ledger__bar-actions' });
		if (monthEntries.length) actions.createSpan({ cls: 'life-ledger__count', text: `${monthEntries.length} 笔` });
		const prev = actions.createEl('button', { text: '‹' });
		prev.type = 'button';
		prev.addEventListener('click', () => this.shiftMonth(-1));
		const current = actions.createEl('button', { text: '本月' });
		current.type = 'button';
		current.addEventListener('click', () => {
			this.month = dateKey(new Date()).slice(0, 7);
			this.render();
		});
		const next = actions.createEl('button', { text: '›' });
		next.type = 'button';
		next.addEventListener('click', () => this.shiftMonth(1));
		const exp = actions.createEl('button', { text: '导出 CSV' });
		exp.type = 'button';
		exp.addEventListener('click', () => void this.exportCsv());
		const imp = actions.createEl('button', { text: '导入 CSV' });
		imp.type = 'button';
		imp.addEventListener('click', () => this.importCsv());
		const add = actions.createEl('button', { text: '记一笔', cls: 'mod-cta' });
		add.type = 'button';
		add.addEventListener('click', () => this.openEntryForm());

		const sum = sumLedgerMonth(entries, this.month);
		const cards = contentEl.createDiv({ cls: 'life-ledger__cards' });
		cards.createDiv({ cls: 'life-ledger__card life-ledger__card--in' }).setText(`收入 ${formatMoney(sum.income)}`);
		cards.createDiv({ cls: 'life-ledger__card life-ledger__card--out' }).setText(`支出 ${formatMoney(sum.expense)}`);
		cards.createDiv({ cls: 'life-ledger__card life-ledger__card--net' }).setText(`结余 ${formatMoney(sum.income - sum.expense)}`);

		this.renderBudget(contentEl, sum.expense);

		// 分类横条只统计支出：之前混入收入，分类金额与占比都不对。
		const outSum = sumLedgerMonth(entries, this.month, 'out');
		const cats = Object.entries(outSum.byCategory).sort((a, b) => b[1] - a[1]);
		if (cats.length) {
			contentEl.createDiv({ cls: 'life-ledger__cats-title', text: '支出分类' });
			const catWrap = contentEl.createDiv({ cls: 'life-ledger__cats' });
			const max = cats[0][1] || 1;
			for (const [cat, amt] of cats.slice(0, 8)) {
				const line = catWrap.createDiv({ cls: 'life-ledger__cat-line' });
				line.createSpan({ cls: 'life-ledger__cat-name', text: cat });
				const track = line.createDiv({ cls: 'life-ledger__cat-track' });
				const fill = track.createDiv({ cls: 'life-ledger__cat-fill' });
				fill.style.width = `${Math.max(4, Math.round((amt / max) * 100))}%`;
				line.createSpan({ cls: 'life-ledger__cat-amt', text: formatMoney(amt) });
			}
		}

		if (!monthEntries.length) {
			renderEmpty(contentEl, '本月还没有账目。右上「记一笔」。');
			return;
		}
		const list = contentEl.createDiv({ cls: 'life-ledger__list' });
		let lastDate = '';
		for (const e of monthEntries) {
			if (e.date !== lastDate) {
				lastDate = e.date;
				list.createDiv({ cls: 'life-ledger__day', text: e.date });
			}
			const row = list.createDiv({ cls: 'life-ledger__row' + (e.kind === 'in' ? ' is-in' : '') });
			row.createSpan({ cls: 'life-ledger__cat', text: e.category });
			row.createSpan({ cls: 'life-ledger__note', text: e.note ?? '' });
			row.createSpan({
				cls: 'life-ledger__amount',
				text: `${e.kind === 'in' ? '+' : '-'}${formatMoney(e.amount)}`,
			});
			row.addEventListener('click', () => this.openEntryForm(e.id));
			row.addEventListener('contextmenu', (ev) => {
				ev.preventDefault();
				this.showRowMenu(ev, e.id);
			});
		}
	}

	/** 月度预算条：只在设置了预算时显示进度，随时可改。 */
	private renderBudget(host: HTMLElement, expense: number): void {
		const s = this.plugin.store.settings;
		const budget = s.ledgerBudget ?? 0;
		const row = host.createDiv({ cls: 'life-ledger__budget' });
		const setBtn = row.createEl('button', { text: budget > 0 ? '改预算' : '设月度预算' });
		setBtn.type = 'button';
		setBtn.addEventListener('click', () => {
			new LifePromptModal(
				this.app,
				'月度预算',
				[
					{
						key: 'budget',
						label: '每月支出上限（0 = 关闭）',
						value: budget > 0 ? String(budget) : '',
						placeholder: '例如 5000',
						validate: (v) => {
							const n = Number(v.replace(/,/g, '').trim());
							return Number.isFinite(n) && n >= 0 ? null : '请填 0 或正数';
						},
					},
				],
				(values) => {
					s.ledgerBudget = Math.max(0, Number(values.budget.replace(/,/g, '').trim()) || 0);
					this.plugin.store.scheduleSave();
					this.render();
				},
			).open();
		});
		if (budget <= 0) {
			row.createSpan({ cls: 'life-ledger__budget-text', text: '没有设置月度预算，设一个就能看到剩余额度。' });
			return;
		}
		const left = budget - expense;
		const ratio = Math.min(100, Math.max(0, Math.round((expense / budget) * 100)));
		const text = row.createSpan({
			cls: 'life-ledger__budget-text' + (left < 0 ? ' is-over' : ''),
			text: left >= 0 ? `预算 ${formatMoney(budget)} · 剩余 ${formatMoney(left)}` : `预算 ${formatMoney(budget)} · 超出 ${formatMoney(-left)}`,
		});
		text.dataset.ratio = String(ratio);
		const track = row.createDiv({ cls: 'life-ledger__budget-track' + (left < 0 ? ' is-over' : '') });
		track.createDiv({ cls: 'life-ledger__budget-fill' }).style.width = `${Math.max(2, ratio)}%`;
	}

	// ------------------------------------------------------------ CSV

	/** 导出全部账目（不只是当前月），当作可迁移的备份。 */
	private async exportCsv(): Promise<void> {
		const entries = this.plugin.store.settings.ledger;
		if (!entries.length) {
			new Notice('还没有账目可导出');
			return;
		}
		try {
			const folder = 'Life/导出';
			const existing = this.app.vault.getAbstractFileByPath(folder);
			if (!existing) await this.app.vault.createFolder(folder);
			else if (!(existing instanceof TFolder)) throw new Error('同名文件已存在，无法建文件夹');
			let path = `${folder}/记账-${dateKey(new Date())}.csv`;
			let n = 2;
			while (await this.app.vault.adapter.exists(path)) {
				path = `${folder}/记账-${dateKey(new Date())}-${n}.csv`;
				n++;
			}
			await this.app.vault.create(path, entriesToCsv(entries));
			new Notice(`已导出 ${entries.length} 笔账目：${path}`);
		} catch (e) {
			new Notice(`导出失败：${(e as Error).message}`);
		}
	}

	private importCsv(): void {
		pickVaultFile(this.app, ['csv'], '选择要导入的 .csv', (file) => void this.doImportCsv(file));
	}

	private async doImportCsv(file: TFile): Promise<void> {
		let text = '';
		try {
			text = await this.app.vault.cachedRead(file);
		} catch (e) {
			new Notice(`读取失败：${(e as Error).message}`);
			return;
		}
		const result = parseLedgerCsv(text);
		const s = this.plugin.store.settings;
		const existing = new Set(
			s.ledger.map((e) => `${e.date}|${e.kind}|${e.amount}|${e.category}|${e.note ?? ''}`),
		);
		let added = 0;
		let dup = 0;
		for (const e of result.entries) {
			const key = `${e.date}|${e.kind}|${e.amount}|${e.category}|${e.note ?? ''}`;
			if (existing.has(key)) {
				dup++;
				continue;
			}
			existing.add(key);
			s.ledger.push({ ...e, id: genId() });
			added++;
		}
		if (added) {
			this.plugin.store.scheduleSave();
			this.plugin.refreshHomeViews();
			this.render();
		}
		new Notice(
			`导入 ${added} 笔${dup ? `，跳过重复 ${dup}` : ''}${result.skipped.length ? `，跳过异常行 ${result.skipped.length}` : ''}`,
		);
	}

	private showRowMenu(ev: MouseEvent, id: string): void {
		const e = this.plugin.store.settings.ledger.find((x) => x.id === id);
		if (!e) return;
		const menu = new Menu();
		menu.addItem((item) => item.setTitle('编辑').setIcon('pencil').onClick(() => this.openEntryForm(id)));
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle('删除')
				.setIcon('trash')
				.onClick(() => {
					new LifeConfirmModal(
						this.app,
						'删除账目',
						`确定删除 ${e.date} 的「${e.category} ${formatMoney(e.amount)}」？`,
						'删除',
						() => {
							const s = this.plugin.store.settings;
							s.ledger = s.ledger.filter((x) => x.id !== id);
							this.plugin.store.scheduleSave();
							this.render();
						},
					).open();
				}),
		);
		menu.showAtMouseEvent(ev);
	}

	private shiftMonth(delta: number): void {
		const [y, m] = this.month.split('-').map(Number);
		const d = new Date(y, m - 1 + delta, 1);
		this.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
		this.render();
	}

	private categoryOptions(kind: 'in' | 'out', current?: string): { value: string; label: string }[] {
		const s = this.plugin.store.settings;
		const base = kind === 'out' ? s.ledgerExpenseCategories : s.ledgerIncomeCategories;
		const names = [...new Set([...base, current, '其他'].filter((x): x is string => !!x && !!x.trim()))];
		return names.map((name) => ({ value: name, label: name }));
	}

	private openEntryForm(id?: string): void {
		const s = this.plugin.store.settings;
		const entry = id ? s.ledger.find((x) => x.id === id) : undefined;
		if (id && !entry) return;
		const kind = entry?.kind ?? 'out';
		const defaultDate = this.month === dateKey(new Date()).slice(0, 7) ? dateKey(new Date()) : `${this.month}-01`;
		new LifePromptModal(
			this.app,
			entry ? '编辑账目' : `记一笔 · ${this.month}`,
			[
				{
					key: 'amount',
					label: '金额',
					value: entry ? String(entry.amount) : '',
					placeholder: '25 或 25.5',
					validate: (v) => (parseAmount(v) !== null ? null : '请填正数金额'),
				},
				{
					key: 'kind',
					label: '收支',
					type: 'select',
					value: kind,
					options: [
						{ value: 'out', label: '支出' },
						{ value: 'in', label: '收入' },
					],
				},
				{
					key: 'categoryOut',
					label: '支出分类',
					type: 'select',
					value: entry?.kind === 'out' ? entry.category : '其他',
					options: this.categoryOptions('out', entry?.kind === 'out' ? entry.category : undefined),
					showWhen: [{ key: 'kind', equals: 'out' }],
				},
				{
					key: 'categoryIn',
					label: '收入分类',
					type: 'select',
					value: entry?.kind === 'in' ? entry.category : '其他',
					options: this.categoryOptions('in', entry?.kind === 'in' ? entry.category : undefined),
					showWhen: [{ key: 'kind', equals: 'in' }],
				},
				{
					key: 'date',
					label: '日期',
					type: 'date',
					value: entry?.date ?? defaultDate,
					validate: (v) => (v ? null : '请选日期'),
				},
				{ key: 'note', label: '备注（可选）', value: entry?.note ?? '' },
			],
			(values) => {
				const nextKind = values.kind === 'in' ? 'in' : 'out';
				const category = (nextKind === 'out' ? values.categoryOut : values.categoryIn) || '其他';
				const amount = parseAmount(values.amount) ?? 0;
				if (entry) {
					entry.date = values.date;
					entry.kind = nextKind;
					entry.amount = amount;
					entry.category = category;
					entry.note = values.note || undefined;
				} else {
					s.ledger.push({
						id: genId(),
						date: values.date,
						kind: nextKind,
						amount,
						category,
						note: values.note || undefined,
					});
				}
				this.month = values.date.slice(0, 7);
				this.plugin.store.scheduleSave();
				this.render();
			},
		).open();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}
}
