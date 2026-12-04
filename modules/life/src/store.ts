/**
 * Life 存储层：模块数据片（loadData/saveData 切片由宿主遮蔽）之上的薄层。
 *
 * 为什么不搞响应式 store：各视图都是「打开即全量渲染、操作后局部重绘」的
 * 小面板，直接 settings 变更 + 显式 re-render 最直白；唯一的公共语义是
 * 「变更即持久化（去抖 400ms）+ 关闭时冲刷」。
 */
import type { LifeSettings } from './types';
import { DEFAULT_LIFE_SETTINGS } from './types';
import { normalizeHomeSectionOrder } from './homeSections';
import { normalizeTask } from './taskModel';
import { normalizeHabit } from './habitModel';
import { normalizeDDay } from './ddayModel';
import { normalizeClockCities } from './clockModel';
import { genId } from './util';

export interface LifeStoreHost {
	loadData(): Promise<unknown>;
	saveData(data: unknown): Promise<void>;
}

/** 2026-12-04 前的旧代办条目，仅用于一次性迁移，不再进入 LifeSettings。 */
interface LegacyTodoItem {
	id?: unknown;
	title?: unknown;
	done?: unknown;
	createdAt?: unknown;
	doneAt?: unknown;
}

type LegacyLifeData = Partial<LifeSettings> & { todos?: LegacyTodoItem[] };

export function lifeSettingsFrom(raw: unknown): LifeSettings {
	const o = (raw ?? {}) as LegacyLifeData;
	const legacyTodos = Array.isArray(o.todos) ? o.todos : [];
	const { todos: _legacyTodos, ...rest } = o;
	const settings: LifeSettings = {
		...DEFAULT_LIFE_SETTINGS,
		...rest,
		// 列表字段防旧数据/脏数据：非数组一律回落默认
		timerCountdownPresets: Array.isArray(o.timerCountdownPresets)
			? o.timerCountdownPresets.filter((n) => typeof n === 'number' && n > 0)
			: DEFAULT_LIFE_SETTINGS.timerCountdownPresets,
		// 逐字段清洗：旧数据无新字段也能加载，新字段非法值回落默认
		tasks: Array.isArray(o.tasks) ? o.tasks.map(normalizeTask) : [],
		habits: Array.isArray(o.habits) ? o.habits.map(normalizeHabit) : [],
		ddays: Array.isArray(o.ddays) ? o.ddays.map(normalizeDDay) : [],
		plans: Array.isArray(o.plans) ? o.plans : [],
		ledger: Array.isArray(o.ledger) ? o.ledger : [],
		clockCities: normalizeClockCities(o.clockCities),
		ledgerExpenseCategories: Array.isArray(o.ledgerExpenseCategories) && o.ledgerExpenseCategories.length
			? o.ledgerExpenseCategories
			: DEFAULT_LIFE_SETTINGS.ledgerExpenseCategories,
		ledgerIncomeCategories: Array.isArray(o.ledgerIncomeCategories) && o.ledgerIncomeCategories.length
			? o.ledgerIncomeCategories
			: DEFAULT_LIFE_SETTINGS.ledgerIncomeCategories,
		homeOpenOnStartup: o.homeOpenOnStartup !== false,
		// HOME 区块顺序:非法/缺失自动回落默认并补齐(旧数据无此字段)
		homeSectionOrder: normalizeHomeSectionOrder(o.homeSectionOrder),
		// HOME 大日历文件变化开关(缺省都显示)
		homeCalendarShowAdded: o.homeCalendarShowAdded !== false,
		homeCalendarShowModified: o.homeCalendarShowModified !== false,
		// 任务提醒渠道（缺省都开；两个开关互相独立）
		taskReminderNotice: o.taskReminderNotice !== false,
		taskReminderSystem: o.taskReminderSystem !== false,
		// 任务面板视图/分组（2026-11-29 用户，缺省 list/date）
		tasksViewMode: o.tasksViewMode === 'kanban' ? 'kanban' : 'list',
		tasksGroupBy:
			o.tasksGroupBy === 'tag' || o.tasksGroupBy === 'status' ? o.tasksGroupBy : 'date',
	};
	migrateTodosToTasks(settings, legacyTodos);
	return settings;
}

/**
 * 2026-12-04 数据模型合并：旧 todos 一次性迁入 tasks，并打上 inbox 标记。
 * 迁移后旧字段不再写回；id 冲突时生成新 id，避免覆盖真实任务。函数幂等。
 */
export function migrateTodosToTasks(settings: LifeSettings, todos: LegacyTodoItem[]): number {
	if (!todos.length) return 0;
	const ids = new Set(settings.tasks.map((t) => t.id));
	let migrated = 0;
	for (const raw of todos) {
		if (!raw || typeof raw !== 'object') continue;
		const title = typeof raw.title === 'string' ? raw.title.trim() : '';
		if (!title) continue;
		let id = typeof raw.id === 'string' && raw.id ? raw.id : genId();
		if (ids.has(id)) id = genId();
		ids.add(id);
		const done = raw.done === true;
		settings.tasks.push({
			id,
			title,
			due: '',
			inbox: true,
			priority: 1,
			done,
			status: done ? 'done' : 'todo',
			createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
			...(typeof raw.doneAt === 'number' ? { doneAt: raw.doneAt } : {}),
		});
		migrated++;
	}
	return migrated;
}

export class LifeStore {
	readonly settings: LifeSettings;
	private host: LifeStoreHost;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(host: LifeStoreHost, raw?: unknown) {
		this.host = host;
		this.settings = lifeSettingsFrom(raw);
		const legacyTodos = (raw as { todos?: unknown[] } | null)?.todos;
		// 旧数据有代办 → 迁移后尽快落盘，避免下次启动重复迁移。
		if (Array.isArray(legacyTodos) && legacyTodos.length) this.scheduleSave();
	}

	/** 变更落盘（去抖 400ms）——视图操作后调这一个就够。 */
	scheduleSave(): void {
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			void this.flush();
		}, 400);
	}

	/** 立即落盘（onunload/关键节点）。 */
	async flush(): Promise<void> {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		await this.host.saveData(this.settings);
	}
}
