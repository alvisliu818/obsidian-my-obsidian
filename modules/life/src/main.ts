/**
 * Life 模块：任务（含收件箱）/ 习惯 / 日历（含议程）/ 时间（时钟+计时）/
 * 倒数日 / 记账 / HOME，共 7 个可见生活入口；旧独立面板保留视图注册兼容旧布局，
 * layout-ready 时会就地迁移到合并后的标签。
 *
 * 存储：全部落模块数据片（宿主遮蔽的 loadData/saveData,见 store.ts）。
 * 计时：运行态墙钟法（settings.timerRun）,面板关闭也计时——本模块 onload
 * 注册 1s 哨兵（registerInterval）到点 Notice,TimerView 开着时由它自己走针。
 */
import { Menu, Notice, Plugin, TFile, type WorkspaceLeaf } from 'obsidian';
import { LifeStore } from './store';
import { LifeSettingTab } from './ui/settingsTab';
import { VIEW_LIFE_CALENDAR, LifeCalendarView } from './views/calendar';
import { VIEW_LIFE_HOME, LifeHomeView } from './views/home';
import { dayKeyOf, parseHHmm } from '../../vault-log/src/vaultLog';
import { vaultLogApi } from './vaultLogBridge';
import { TFile as _TFileReuse } from 'obsidian';
import { VIEW_LIFE_CLOCK } from './views/clock';
import { VIEW_LIFE_DDAY, LifeDdayView } from './views/dday';
import { VIEW_LIFE_HABITS, LifeHabitsView } from './views/habits';
import { VIEW_LIFE_NAV, LifeNavView } from './views/nav';
import { VIEW_LIFE_LEDGER, LifeLedgerView } from './views/ledger';
import { VIEW_LIFE_PLANS } from './views/plans';
import { VIEW_LIFE_TASKS, LifeTasksView } from './views/tasks';
import { VIEW_LIFE_TIMER, LifeTimerView } from './views/timer';
import { VIEW_LIFE_TODO, LifeLegacyRedirectView } from './views/legacyRedirect';
import { todayKey } from './util';
import { markReminderFired, openTasksDueOn, reminderDue, taskReminderKey } from './taskModel';
import { habitDueOn, habitIsDone, habitIsSkipped, habitWeekMet } from './habitModel';

/** 合并后的可见入口：任务含收件箱，日历含议程，时间含时钟/计时。 */
export const LIFE_PANELS = [
	{ type: VIEW_LIFE_HOME, name: 'HOME', icon: 'home' },
	{ type: VIEW_LIFE_TASKS, name: '任务', icon: 'square-check-big' },
	{ type: VIEW_LIFE_HABITS, name: '习惯', icon: 'flame' },
	{ type: VIEW_LIFE_CALENDAR, name: '日历', icon: 'calendar-days' },
	{ type: VIEW_LIFE_TIMER, name: '时间', icon: 'clock' },
	{ type: VIEW_LIFE_DDAY, name: '倒数日', icon: 'calendar-clock' },
	{ type: VIEW_LIFE_LEDGER, name: '记账', icon: 'wallet' },
] as const;

/** 旧独立面板只注册视图类型，兼容已保存的 workspace 布局；不再进命令/菜单。 */
const LEGACY_PANELS = [
	{ type: VIEW_LIFE_CLOCK, name: '时钟', icon: 'clock' },
	{ type: VIEW_LIFE_TODO, name: '任务', icon: 'square-check-big' },
	{ type: VIEW_LIFE_PLANS, name: '日历', icon: 'calendar-days' },
] as const;

/** layout-ready 时把旧叶子就地换成合并后的目标视图。 */
const LEGACY_REDIRECTS = [
	{ from: VIEW_LIFE_TODO, to: VIEW_LIFE_TASKS, state: { tab: 'inbox' } },
	{ from: VIEW_LIFE_PLANS, to: VIEW_LIFE_CALENDAR, state: { mode: 'agenda' } },
	{ from: VIEW_LIFE_CLOCK, to: VIEW_LIFE_TIMER, state: { tab: 'clock' } },
] as const;

export default class LifePlugin extends Plugin {
	store!: LifeStore;
	private timerSentinel: number | null = null;
	private taskReminderTimer: number | null = null;

	async onload(): Promise<void> {
		const raw = await this.loadData();
		await this.backupLegacyTodos(raw);
		this.store = new LifeStore(this, raw);
		// 模块设置页(启动行为/HOME 组件排序;2026-11-22 用户)
		this.addSettingTab(new LifeSettingTab(this.app, this));

		for (const p of [...LIFE_PANELS, ...LEGACY_PANELS]) {
			this.registerView(p.type, (leaf) => this.makeView(p.type, leaf));
		}
		this.app.workspace.onLayoutReady(() => void this.migrateLegacyLeaves());
		for (const p of LIFE_PANELS) {
			this.addCommand({
				id: `open-${p.type}`,
				name: `打开${p.name}面板`,
				callback: () => void this.activatePanel(p.type),
			});
		}

		// 侧边导航面板(2026-11-24 用户)：习惯/代办/计划/计时等收进常驻列表,
		// 点一项在主区标签页打开对应面板；命令面板也能直接打开这个侧栏。
		this.registerView(VIEW_LIFE_NAV, (leaf) => new LifeNavView(leaf, this));
		this.addCommand({
			id: 'open-life-nav',
			name: '打开生活面板侧栏',
			callback: () => void this.openNavSidebar(),
		});

		// ribbon 一枚：左键开侧栏列表（新入口），右键仍是原来的弹出菜单。
		const ribbon = this.addRibbonIcon('life-buoy', '生活面板（左键侧栏 / 右键菜单）', (ev) => {
			// 右键交给下面的 contextmenu 处理，这里只响应左键
			if (ev.button === 2) return;
			void this.openNavSidebar();
		});
		ribbon.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			const menu = new Menu();
			for (const p of LIFE_PANELS) {
				menu.addItem((item) =>
					item.setTitle(p.name).setIcon(p.icon).onClick(() => void this.activatePanel(p.type)),
				);
			}
			menu.showAtMouseEvent(ev);
		});

		// 启动时打开 HOME 标签页(用户 2026-11-20 要求,设置可关):布局就绪后
		// 开(布局恢复可能已带 life-home 叶——已开即跳过)。
		this.app.workspace.onLayoutReady(() => {
			if (this.store.settings.homeOpenOnStartup === false) return;
			this.dedupeLeaves(VIEW_LIFE_HOME);
			if (this.leavesIncludingDeferred(VIEW_LIFE_HOME).length > 0) return;
			void this.activatePanel(VIEW_LIFE_HOME);
		});
		// 原生编辑器的修改装点（CM6 扩展）随库记录模块迁出，见 modules/vault-log。

		// 计时哨兵：倒计时/番茄到点提醒（面板关着也要响）。1s 一次,开销可忽略。
		this.timerSentinel = window.setInterval(() => void this.tickSentinel(), 1000);
		this.register(() => {
			if (this.timerSentinel !== null) window.clearInterval(this.timerSentinel);
		});

		// 单任务提醒 + 每日摘要哨兵(30s):到期任务 HH:mm 过点弹 Notice;库记录的
		// **打点**调度在 vault-log 模块,这里只做「用 life 的任务/习惯出摘要」。
		this.taskReminderTimer = window.setInterval(() => {
			this.taskReminderTick();
			this.dailySummaryTick();
		}, 30000);
	this.register(() => {
		if (this.taskReminderTimer !== null) window.clearInterval(this.taskReminderTimer);
	});
	// 启动后补一次提醒检查：应用若在提醒时刻之后才打开，不必等满 30s 才提示。
	this.app.workspace.onLayoutReady(() => {
		const t = window.setTimeout(() => this.taskReminderTick(), 1500);
		this.register(() => window.clearTimeout(t));
	});

	// 今日番茄计数跨天清零：挂一个低频检查（每次 file-open 顺手看）
		this.registerEvent(
			this.app.workspace.on('file-open', (file: TFile | null) => {
				void file;
				const run = this.store.settings.timerRun;
				if (run && run.pomodoroDate && run.pomodoroDate !== todayKey() && run.pomodoroCount) {
					run.pomodoroCount = 0;
					run.pomodoroDate = todayKey();
					this.store.scheduleSave();
				}
			}),
		);
	}

	private makeView(
		type: string,
		leaf: WorkspaceLeaf,
	):
		| LifeTimerView
		| LifeDdayView
		| LifeTasksView
		| LifeHabitsView
		| LifeCalendarView
		| LifeLedgerView
		| LifeHomeView
		| LifeLegacyRedirectView {
		switch (type) {
			case VIEW_LIFE_HOME:
				return new LifeHomeView(leaf, this);
			case VIEW_LIFE_CLOCK:
				return new LifeLegacyRedirectView(leaf, VIEW_LIFE_CLOCK, VIEW_LIFE_TIMER, { tab: 'clock' }, '时间', 'clock');
			case VIEW_LIFE_TIMER:
				return new LifeTimerView(leaf, this);
			case VIEW_LIFE_DDAY:
				return new LifeDdayView(leaf, this);
			case VIEW_LIFE_TODO:
				return new LifeLegacyRedirectView(leaf, VIEW_LIFE_TODO, VIEW_LIFE_TASKS, { tab: 'inbox' }, '任务', 'square-check-big');
			case VIEW_LIFE_TASKS:
				return new LifeTasksView(leaf, this);
			case VIEW_LIFE_HABITS:
				return new LifeHabitsView(leaf, this);
			case VIEW_LIFE_CALENDAR:
				return new LifeCalendarView(leaf, this);
			case VIEW_LIFE_PLANS:
				return new LifeLegacyRedirectView(leaf, VIEW_LIFE_PLANS, VIEW_LIFE_CALENDAR, { mode: 'agenda' }, '日历', 'calendar-days');
			case VIEW_LIFE_LEDGER:
				return new LifeLedgerView(leaf, this);
			default:
				throw new Error(`life: unknown view ${type}`);
		}
	}

	/**
	 * 某类型的全部叶，含启动时尚未实例化的 deferred 叶。
	 * workspace.getLeavesOfType() 不算 deferred；只用它查重会在每次启动时
	 * 误判「没有」，再建一片 HOME/侧栏，越启越多。
	 */
	private leavesIncludingDeferred(type: string): WorkspaceLeaf[] {
		const leaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			try {
				const stateType = leaf.getViewState?.().type;
				const viewType = leaf.view?.getViewType?.();
				if (stateType === type || viewType === type) leaves.push(leaf);
			} catch {
				/* 半恢复状态的叶忽略 */
			}
		});
		return leaves;
	}

	private leafIsActive(leaf: WorkspaceLeaf): boolean {
		return (leaf as unknown as { active?: boolean }).active === true;
	}

	/** 单例视图只留一片；优先正在使用 / 已实例化的叶。 */
	private dedupeLeaves(type: string, preferred?: WorkspaceLeaf | null): void {
		const leaves = this.leavesIncludingDeferred(type);
		if (leaves.length < 2) return;
		const keep =
			(preferred && leaves.includes(preferred) ? preferred : null) ??
			leaves.find((leaf) => this.leafIsActive(leaf)) ??
			leaves.find((leaf) => (leaf as unknown as { isDeferred?: boolean }).isDeferred !== true) ??
			leaves[0];
		for (const leaf of leaves) {
			if (leaf !== keep) leaf.detach();
		}
	}

	/**
	 * 打开侧边导航列表（life-nav）：优先左侧栏，左侧被占就用右侧栏，
	 * 桌面端再不行才开一个主区标签。已开则直接 reveal，不叠多个。
	 */
	async openNavSidebar(): Promise<void> {
		this.dedupeLeaves(VIEW_LIFE_NAV);
		const existing = this.leavesIncludingDeferred(VIEW_LIFE_NAV)[0];
		if (existing) {
			this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf =
			this.app.workspace.getLeftLeaf(false) ??
			this.app.workspace.getRightLeaf(false) ??
			this.app.workspace.getLeaf(true);
		if (!leaf) return;
		await leaf.setViewState({ type: VIEW_LIFE_NAV, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	/** 旧工作区叶子就地迁移；layout-ready 调用，也可由探针手动触发。 */
	async migrateLegacyLeaves(): Promise<void> {
		for (const { from, to, state } of LEGACY_REDIRECTS) {
			const leaves = new Set<WorkspaceLeaf>(this.app.workspace.getLeavesOfType(from));
			this.app.workspace.iterateAllLeaves((leaf) => {
				const viewType = leaf.view?.getViewType?.();
				const stateType = leaf.getViewState?.().type;
				if (viewType === from || stateType === from) leaves.add(leaf);
			});
			for (const leaf of leaves) {
				const viewType = leaf.view?.getViewType?.();
				const stateType = leaf.getViewState?.().type;
				if (viewType !== from && stateType !== from) continue;
				await leaf.setViewState({ type: to, state });
			}
		}
	}

	/**
	 * 侧栏点击：在**主区标签页**打开具体面板（2026-11-24 用户明确要标签页）。
	 *
	 * 与 activatePanel 的区别：activatePanel 首开放右侧栏（老命令/ribbon 右键
	 * 菜单的语义，保持不动）；这里只认主工作区里已开的同类型叶，侧栏里即使
	 * 有同类型叶也不复用，而是新开一个主区标签——这样“点列表 → 标签页”的
	 * 行为稳定，不会因之前从菜单开过一次就跑去侧栏。
	 */
	async openPanelInTab(viewType: string, state?: Record<string, unknown>): Promise<void> {
		const root = this.app.workspace.rootSplit;
		const inTab = this.leavesIncludingDeferred(viewType)
			.find((leaf) => leaf.getRoot?.() === root);
		if (inTab) {
			if (state) await inTab.setViewState({ type: viewType, state });
			this.app.workspace.revealLeaf(inTab);
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		if (!leaf) return;
		await leaf.setViewState({ type: viewType, state, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	/** HOME 收件箱卡：带 tab 状态打开任务面板，不依赖视图实例类型判断。 */
	async openTasksInbox(): Promise<void> {
		const root = this.app.workspace.rootSplit;
		const leaves = this.app.workspace.getLeavesOfType(VIEW_LIFE_TASKS);
		const existing = leaves.find((leaf) => leaf.getRoot?.() === root) ?? leaves[0];
		if (existing) {
			await existing.setViewState({ type: VIEW_LIFE_TASKS, state: { tab: 'inbox' } });
			this.app.workspace.revealLeaf(existing);
			return;
		}
		await this.openPanelInTab(VIEW_LIFE_TASKS, { tab: 'inbox' });
	}

	/** 激活面板（存在即复用,否则右侧新开）。 */
	async activatePanel(viewType: string): Promise<void> {
		if (viewType === VIEW_LIFE_HOME || viewType === VIEW_LIFE_NAV) {
			this.dedupeLeaves(viewType);
		}
		const existing = this.leavesIncludingDeferred(viewType)[0];
		if (existing) {
			if (viewType === VIEW_LIFE_HOME) await existing.setViewState({ type: viewType, active: true });
			this.app.workspace.revealLeaf(existing);
			return;
		}
		// HOME 是主工作区标签页(用户 2026-11-20 定稿):走主区 tab,不进侧栏。
		if (viewType === VIEW_LIFE_HOME) {
			const leaf = this.app.workspace.getLeaf('tab');
			if (!leaf) return;
			await leaf.setViewState({ type: viewType, active: true });
			this.app.workspace.revealLeaf(leaf);
			return;
		}
		const leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(true);
		if (!leaf) return;
		await leaf.setViewState({ type: viewType, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	/**
	 * 全局计时哨兵：仅处理「面板关闭时的到点」——视图开着时它自己 onTick 收尾
	 * （两边幂等：setRun(null) 后哨兵读不到 run 即跳过）。
	 */
	private async tickSentinel(): Promise<void> {
		const run = this.store.settings.timerRun;
		if (!run || run.paused || run.kind === 'stopwatch') return;
		const remain = run.baseMs - (Date.now() - run.startedAt);
		if (remain > 0) return;
		// 番茄工作段 → 进休息段;其余（倒计时/休息段）→ 清态提醒
		if (run.kind === 'pomodoro' && run.phase === 'work') {
			const s = this.store.settings;
			this.store.settings.timerRun = {
				...run,
				pomodoroCount: (run.pomodoroCount ?? 0) + 1,
				pomodoroDate: todayKey(),
				startedAt: Date.now(),
				baseMs: s.timerPomodoroBreakMin * 60000,
				remainMs: s.timerPomodoroBreakMin * 60000,
				paused: false,
				phase: 'break',
			};
			this.store.scheduleSave();
			new Notice('🍅 番茄完成！休息一下');
		} else {
			this.store.settings.timerRun = null;
			await this.store.flush();
			new Notice(run.kind === 'pomodoro' ? '休息结束' : `⏰ 倒计时到点${run.label ? '：' + run.label : ''}`);
		}
	}

	/** 单任务提醒 tick(30s):到期日 HH:mm 过点,未完成且该日未提醒过 → 按设置发提醒。
	 * 无 due 的重复任务按 taskReminderKey 判定今天是否为周期点；firedFor 落盘,
	 * 同日/重启都不重弹；重复任务生成的下一实例 firedFor 为空会重新提醒。 */
	private taskReminderTick(): void {
		const now = new Date();
		let changed = false;
		for (const t of this.store.settings.tasks) {
			if (t.inbox) continue;
			if (!reminderDue(t, now)) continue;
			const key = taskReminderKey(t, now);
			if (!key) continue;
			const at = t.reminder?.time ?? '';
			if (!this.showTaskReminder(t, at, key)) continue;
			markReminderFired(t, key);
			changed = true;
		}
		if (changed) this.store.scheduleSave();
	}

	/** 提醒渠道：两个开关互相独立，都开时两条都发；系统通知失败时应用内仍会兜底。
	 * 两个开关都关时不标记 firedFor，重新开启后当天仍可补提醒。 */
	private showTaskReminder(
		t: { id: string; title: string; tags?: string[] },
		at: string,
		key: string,
	): boolean {
		const s = this.store.settings;
		const noticeOn = s.taskReminderNotice !== false;
		const systemOn = s.taskReminderSystem !== false;
		if (!noticeOn && !systemOn) return false;
		const timeLabel = at ? `（${at}）` : '';
		const tags = t.tags?.length ? ` #${t.tags.join(' #')}` : '';
		let shown = false;

		const showNotice = (): void => {
			try {
				// 20s：默认 Notice 只有约 5s，切到别的标签页很容易完全错过。
				new Notice(`⏰ 任务提醒${timeLabel}：${t.title}${tags}`, 20000);
				shown = true;
			} catch (e) {
				console.warn('[life] Obsidian 提醒失败', e);
			}
		};

		const showSystem = (): boolean => {
			if (!systemOn || typeof Notification === 'undefined') return false;
			if (Notification.permission !== 'granted') return false;
			try {
				const notification = new Notification(`⏰ ${t.title}`, {
					body: `任务提醒${timeLabel}${tags}`,
					tag: `life-task-${t.id}-${key}`,
				});
				notification.onclick = () => {
					window.focus();
					notification.close();
				};
				window.setTimeout(() => notification.close(), 20000);
				shown = true;
				return true;
			} catch (e) {
				console.warn('[life] 系统提醒失败', e);
				return false;
			}
		};

		if (noticeOn) showNotice();
		if (systemOn) showSystem();
		return shown;
	}

	async onunload(): Promise<void> {
		await this.store.flush();
	}

	/** 迁移旧代办前留一份原始数据；失败不阻断启动，只告警。 */
	private async backupLegacyTodos(raw: unknown): Promise<void> {
		const todos = (raw as { todos?: unknown[] } | null)?.todos;
		if (!Array.isArray(todos) || !todos.length) return;
		try {
			const dir = this.manifest.dir ?? '';
			if (!dir) return;
			const stamp = new Date().toISOString().replace(/[:.]/g, '-');
			await this.app.vault.adapter.write(
				`${dir}/data.life-todos-backup-${stamp}.json`,
				JSON.stringify(raw, null, 2),
			);
		} catch (e) {
			console.warn('[life] 旧代办迁移备份失败', e);
		}
	}


	/** 每日摘要提醒(30s 查):到点弹当日任务/收件箱/习惯概要,不触发记录。
	 *  水位 lastRemindDate 与提醒时间都在库记录模块的设置里(它本来就是那组
	 *  设置项的所有者),这里只负责拿 life 的任务/习惯数据算摘要。 */
	private dailySummaryTick(): void {
		const vl = vaultLogApi(this.app);
		const settings = vl?.data?.settings;
		const remindTime = settings?.remindTime ?? '';
		if (!vl || !settings || !remindTime) return;
		const now = new Date();
		const today = dayKeyOf(now);
		const target = parseHHmm(remindTime);
		if (target === null || vl.data.lastRemindDate === today) return;
		if (now.getHours() * 60 + now.getMinutes() < target) return;
		if (typeof vl.markReminded === 'function') vl.markReminded(today);
		const s = this.store.settings;
		const due = openTasksDueOn(s.tasks, today).length;
		const inbox = s.tasks.filter((t) => t.inbox && !t.done).length;
		const habitsLeft = s.habits.filter(
			(h) =>
				!h.archived &&
				h.start <= today &&
				habitDueOn(h, today) &&
				!habitIsSkipped(h, today) &&
				!habitIsDone(h, today) &&
				!habitWeekMet(h, today),
		).length;
		new Notice('📅 每日提醒:今日到期任务 ' + due + ' · 收件箱 ' + inbox + ' · 习惯待打卡 ' + habitsLeft);
	}

	/** HOME 视图刷新(开着就重绘;记录/设置变更后调用)。 */
	refreshHomeViews(): void {
		window.app.workspace.iterateAllLeaves((l) => {
			const t = l.view?.getViewType?.();
			// 布局恢复期可能留下同 viewType 的占位/延迟视图，还没有 refresh；
			// 早先无条件调用会让打点写盘后在刷新这一步抛错，调用方误以为记录失败。
			if (t === VIEW_LIFE_HOME && typeof (l.view as LifeHomeView).refresh === 'function') {
				(l.view as LifeHomeView).refresh();
			}
		});
	}

}