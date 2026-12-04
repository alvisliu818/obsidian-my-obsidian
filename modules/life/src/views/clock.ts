/**
 * 时钟面板（2026-12-04 完善）：大数字本地时钟 + 模拟表盘 + 世界时钟。
 * 世界城市存 settings.clockCities，可增删；每秒按 IANA 时区刷新。
 */
import { ItemView, Menu, Notice, type WorkspaceLeaf } from 'obsidian';
import type LifePlugin from '../main';
import { WEEKDAY_LABELS, genId } from '../util';
import { CLOCK_CITY_PRESETS, cityClockTime, type CityClockTime } from '../clockModel';
import { LifePromptModal, renderBar } from './common';

export const VIEW_LIFE_CLOCK = 'life-clock';

interface WorldRowRefs {
	time: HTMLElement;
	meta: HTMLElement;
}

export class LifeClockView extends ItemView {
	private ticker: number | null = null;
	private timeEl: HTMLElement | null = null;
	private dateEl: HTMLElement | null = null;
	private secDot: HTMLElement | null = null;
	private hourHand: HTMLElement | null = null;
	private minHand: HTMLElement | null = null;
	private worldHost: HTMLElement | null = null;
	private worldRows = new Map<string, WorldRowRefs>();

	constructor(leaf: WorkspaceLeaf, private plugin: LifePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_LIFE_CLOCK;
	}

	getDisplayText(): string {
		return '时钟';
	}

	getIcon(): string {
		return 'clock';
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass('life-clock');
		const bar = renderBar(this.contentEl, '时钟');
		const add = bar.createEl('button', { text: '添加城市' });
		add.type = 'button';
		add.addEventListener('click', () => this.promptAddCity());

		const wrap = this.contentEl.createDiv({ cls: 'life-clock__wrap' });
		this.timeEl = wrap.createDiv({ cls: 'life-clock__time' });
		this.secDot = wrap.createDiv({ cls: 'life-clock__secdot' });
		this.dateEl = wrap.createDiv({ cls: 'life-clock__date' });

		const face = wrap.createDiv({ cls: 'life-clock__face' });
		for (let i = 1; i <= 12; i++) {
			const tick = face.createDiv({ cls: 'life-clock__tick', text: String(i) });
			const ang = i * 30;
			tick.style.transform = `rotate(${ang}deg) translateY(-76px) rotate(${-ang}deg)`;
		}
		this.hourHand = face.createDiv({ cls: 'life-clock__hand life-clock__hand--hour' });
		this.minHand = face.createDiv({ cls: 'life-clock__hand life-clock__hand--min' });
		face.createDiv({ cls: 'life-clock__center' });

		const worldTitle = this.contentEl.createDiv({ cls: 'life-clock__world-title' });
		worldTitle.createSpan({ text: '世界时钟' });
		this.worldHost = this.contentEl.createDiv({ cls: 'life-clock__world' });
		this.renderWorld();

		this.ticker = window.setInterval(() => this.tick(), 1000);
		this.tick();
	}

	private tick(): void {
		const now = new Date();
		if (this.timeEl) {
			this.timeEl.setText(
				`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
			);
		}
		if (this.dateEl) {
			this.dateEl.setText(
				`${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 · 星期${WEEKDAY_LABELS[(now.getDay() + 6) % 7]}`,
			);
		}
		if (this.secDot) this.secDot.setText(`${String(now.getSeconds()).padStart(2, '0')} 秒`);
		if (this.hourHand) {
			const h = (now.getHours() % 12) + now.getMinutes() / 60;
			this.hourHand.style.transform = `rotate(${h * 30}deg)`;
		}
		if (this.minHand) {
			const m = now.getMinutes() + now.getSeconds() / 60;
			this.minHand.style.transform = `rotate(${m * 6}deg)`;
		}
		for (const city of this.plugin.store.settings.clockCities) {
			const refs = this.worldRows.get(city.id);
			if (!refs) continue;
			const t = cityClockTime(now, city.tz);
			if (!t) continue;
			this.paintWorldRow(refs, t);
		}
	}

	private paintWorldRow(refs: WorldRowRefs, t: CityClockTime): void {
		refs.time.setText(t.time);
		const day = t.dayDiff < 0 ? '昨天' : t.dayDiff > 0 ? '明天' : '今天';
		refs.meta.setText(`${day} · ${t.weekday} · ${t.date} · ${t.offset}`);
	}

	private renderWorld(): void {
		if (!this.worldHost) return;
		this.worldHost.empty();
		this.worldRows.clear();
		const cities = this.plugin.store.settings.clockCities;
		if (!cities.length) {
			this.worldHost.createDiv({
				cls: 'life-clock__world-empty',
				text: '还没有世界时钟。点右上「添加城市」加一个。',
			});
			return;
		}
		for (const city of cities) {
			const row = this.worldHost.createDiv({ cls: 'life-clock__world-row' });
			row.createDiv({ cls: 'life-clock__world-name', text: city.name });
			const time = row.createDiv({ cls: 'life-clock__world-time' });
			const meta = row.createDiv({ cls: 'life-clock__world-meta' });
			const remove = row.createEl('button', { cls: 'life-clock__world-remove', text: '×' });
			remove.type = 'button';
			remove.setAttribute('title', `移除 ${city.name}`);
			remove.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.removeCity(city.id);
			});
			row.addEventListener('contextmenu', (ev) => {
				ev.preventDefault();
				const menu = new Menu();
				menu.addItem((item) =>
					item
						.setTitle('移除')
						.setIcon('trash')
						.onClick(() => this.removeCity(city.id)),
				);
				menu.showAtMouseEvent(ev);
			});
			const refs = { time, meta };
			this.worldRows.set(city.id, refs);
			const t = cityClockTime(new Date(), city.tz);
			if (t) this.paintWorldRow(refs, t);
		}
	}

	private promptAddCity(): void {
		const s = this.plugin.store.settings;
		const used = new Set(s.clockCities.map((c) => c.tz));
		const options = CLOCK_CITY_PRESETS.filter((p) => !used.has(p.tz)).map((p) => ({
			value: p.tz,
			label: p.name,
		}));
		if (!options.length) {
			new Notice('常用城市都加过了');
			return;
		}
		new LifePromptModal(
			this.app,
			'添加世界时钟',
			[
				{
					key: 'tz',
					label: '城市',
					type: 'select',
					value: options[0].value,
					options,
				},
			],
			(values) => {
				const preset = CLOCK_CITY_PRESETS.find((p) => p.tz === values.tz);
				if (!preset) return;
				if (s.clockCities.some((c) => c.tz === preset.tz)) return;
				s.clockCities.push({ id: genId(), name: preset.name, tz: preset.tz });
				this.plugin.store.scheduleSave();
				this.renderWorld();
				this.tick();
			},
		).open();
	}

	private removeCity(id: string): void {
		const s = this.plugin.store.settings;
		const city = s.clockCities.find((c) => c.id === id);
		if (!city) return;
		s.clockCities = s.clockCities.filter((c) => c.id !== id);
		this.plugin.store.scheduleSave();
		this.renderWorld();
	}

	async onClose(): Promise<void> {
		if (this.ticker) window.clearInterval(this.ticker);
		this.ticker = null;
		this.worldRows.clear();
		this.contentEl.empty();
	}
}
