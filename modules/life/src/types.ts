/**
 * Life 模块数据模型（倒计时/正计时/时钟/任务（含收件箱）/习惯/大日历/倒数日/计划/计时/记账）。
 *
 * 全部落模块数据片（data.json 的 modules['life'].data），与 virtual-tree 的
 * 挂载/收藏/标签同款存储。量级预期：记账条目年百级、任务几十级——
 * JSON 片足够；将来如果记账膨胀再迁独立 JSON 文件（store.ts 一处改）。
 */

import { DEFAULT_HOME_SECTION_ORDER, type HomeSectionId } from './homeSections';

// ---- 日期键：全部 yyyy-mm-dd 本地日（不落时区坑,大日历/习惯/计划共用） ----

export type TaskPriority = 0 | 1 | 2; // 低 / 中 / 高

/** 看板列（2026-11-29 用户）。done 仍是「完成」的唯一权威字段：
 * status='done' ⇔ done=true；'todo'/'doing' 只对未完成任务有意义。 */
export type TaskStatus = 'todo' | 'doing' | 'done';

/** 重复规则（2026-11-29 用户）。完成一次后按 due 推下一次到期并生成新实例。
 * freq + interval 表达「每 N 天/周/月/年」；until 是重复终止日（含），空 = 无限。
 *
 * 按 freq 可再指定「落在哪几天」（多选；都空 = 沿用 due 当天的星期/日/月日）：
 * - weekly + weekdays：0=周一 … 6=周日（与 WEEKDAY_LABELS 对齐），如 [0,2,4]=每周一三五；
 *   interval>1 时按「每 N 周」在这些星期里跳。
 * - monthly + monthDays：1-31，如 [1,15]=每月 1 号与 15 号；超过当月天数钳到月末。
 * - yearly + yearDates：如 [{month:3,day:15}] = 每年 3/15；2/29 遇平年落 2/28。 */
export interface TaskRecurrence {
	freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
	interval: number;
	until?: string;
	weekdays?: number[];
	monthDays?: number[];
	yearDates?: Array<{ month: number; day: number }>;
}

/** 单任务提醒（2026-11-29 用户）：在 due 当天 HH:mm 按设置发送提醒。
 * firedFor = 已提醒过的 due 键（防同日/同实例重复提醒；改时间或改 due 会清空）。 */
export interface TaskReminder {
	time: string; // HH:mm
	firedFor?: string;
}

export interface TaskItem {
	id: string;
	title: string;
	/** yyyy-mm-dd（本地日）；'' = 无日期（收集箱） */
	due: string;
	/** 收件箱任务：由旧代办迁移或任务面板「收件箱」标签快速收集；不进入任务列表/看板。 */
	inbox?: boolean;
	priority: TaskPriority;
	done: boolean;
	createdAt: number;
	doneAt?: number;
	// ↓ 2026-11-29 新增，全部可选——旧 data.json 无这些字段也能正常加载
	/** 看板列；缺省按 done 推导（done→done，否则 todo） */
	status?: TaskStatus;
	/** 标签（去空去重，大小写敏感） */
	tags?: string[];
	/** 备注（多行文本） */
	note?: string;
	/** 父任务 id——子任务；顶层任务无此字段。删除父任务时子任务被提升为顶层。 */
	parentId?: string;
	recurrence?: TaskRecurrence;
	reminder?: TaskReminder;
	/** 由「完成重复任务」派生的下一实例 id——撤销完成时精确回收，避免误删同名任务 */
	spawnedId?: string;
}

/** 任务面板视图模式（2026-11-29 用户）：list = 原分组列表；kanban = 三列看板。 */
export type TasksViewMode = 'list' | 'kanban';
/** 列表/看板的分组依据：date = 今天/明天/本周/稍后；tag = 按标签；status = 看板列 */
export type TasksGroupBy = 'date' | 'tag' | 'status';

/** 习惯重复方式（2026-12-04）：daily = 每天（默认）；weekdays = 指定星期；
 *  weekly = 每周 perWeek 次，任意一天完成都算。 */
export type HabitScheduleKind = 'daily' | 'weekdays' | 'weekly';

export interface HabitSchedule {
	kind: HabitScheduleKind;
	/** kind=weekdays：0=周一 … 6=周日（与 WEEKDAY_LABELS 对齐） */
	weekdays?: number[];
	/** kind=weekly：每周目标次数 1–7 */
	perWeek?: number;
}

export interface HabitItem {
	id: string;
	name: string;
	/** chip 颜色（打卡点与 streak 徽章同色） */
	color?: string;
	/** 图标（emoji，可选） */
	emoji?: string;
	/** 建立日 yyyy-mm-dd（统计起点） */
	start: string;
	/** dateKey → 是否达标（true=当日完成；与 counts[dateKey] >= target 等价） */
	logs: Record<string, boolean>;
	/** 每日目标次数（缺省 1；>1 时 counts 记实际次数，达标才置 logs=true） */
	target?: number;
	/** dateKey → 当日实际次数（target>1 的习惯用；旧数据只有 logs） */
	counts?: Record<string, number>;
	/** dateKey → 跳过（休假/生病）：不算断签，也不进完成率分母 */
	skips?: Record<string, boolean>;
	schedule?: HabitSchedule;
	/** 说明 / 动机（可选） */
	note?: string;
	/** 归档：默认列表隐藏，历史保留 */
	archived?: boolean;
	archivedAt?: string;
}

export interface DDayItem {
	id: string;
	title: string;
	/** 目标日 yyyy-mm-dd（过去 = 累计日,未来 = 倒数日；每年重复时作为月日模板） */
	date: string;
	emoji?: string;
	/** 说明（可选） */
	note?: string;
	/** 每年重复：按 date 的月日取下一次（生日/纪念日） */
	repeatYearly?: boolean;
	/** 置顶：排序时优先 */
	pinned?: boolean;
}

/** 世界时钟城市（2026-12-04）；tz 为 IANA 时区名，如 Asia/Tokyo。 */
export interface ClockCity {
	id: string;
	name: string;
	tz: string;
}

export interface PlanItem {
	id: string;
	/** yyyy-mm-dd（大日历按此落格） */
	date: string;
	/** HH:mm（可选,有的话日历与列表按时间排序） */
	time?: string;
	title: string;
	note?: string;
	done: boolean;
}

export type LedgerKind = 'in' | 'out';

export interface LedgerEntry {
	id: string;
	/** yyyy-mm-dd */
	date: string;
	kind: LedgerKind;
	/** 两位小数金额 */
	amount: number;
	category: string;
	note?: string;
}

export type TimerKind = 'countdown' | 'stopwatch' | 'pomodoro';

/**
 * 计时运行态（重启恢复）：倒计时/番茄存剩余毫秒墙钟法（endAt = now + remain），
 * 正计时存起点。暂停即快照，恢复时重算 endAt。
 */
export interface TimerRunState {
	kind: TimerKind;
	/** 本段计时的开始时刻（epoch ms）——正计时用 */
	startedAt: number;
	/** 倒计时/番茄：段总时长 ms */
	baseMs: number;
	/** 剩余 ms（暂停时刻快照；运行中恒等于 endAt - now） */
	remainMs: number;
	/** 暂停中 = true（恢复不重算 endAt） */
	paused: boolean;
	/** 番茄阶段 */
	phase?: 'work' | 'break';
	/** 今天已完成的番茄数（跨重启累计,按日期键清零） */
	pomodoroCount?: number;
	pomodoroDate?: string;
	label?: string;
}

export interface LifeSettings {
	timerPomodoroWorkMin: number;
	timerPomodoroBreakMin: number;
	/** 倒计时预设（分钟,展示 + 快捷起跑） */
	timerCountdownPresets: number[];
	timerRun: TimerRunState | null;
	tasks: TaskItem[];
	habits: HabitItem[];
	ddays: DDayItem[];
	plans: PlanItem[];
	ledger: LedgerEntry[];
	/** 世界时钟城市（顺序即展示顺序；空 = 不显示世界时钟区） */
	clockCities: ClockCity[];
	ledgerExpenseCategories: string[];
	ledgerIncomeCategories: string[];
	/** 月度支出预算（0 或未设置 = 不显示预算条） */
	ledgerBudget?: number;
	/** Obsidian 启动时自动打开 HOME 标签页(2026-11-20 用户要求) */
	homeOpenOnStartup: boolean;
	/** HOME 各区块的展示顺序(2026-11-22 用户;id 见 homeSections.ts) */
	homeSectionOrder: HomeSectionId[];
	/** HOME 大日历当日明细:是否显示当天新增的文件(2026-11-24 用户) */
	homeCalendarShowAdded: boolean;
	/** HOME 大日历当日明细:是否显示当天修改的文件 */
	homeCalendarShowModified: boolean;
	/** 任务提醒：Obsidian 应用内 Notice */
	taskReminderNotice: boolean;
	/** 任务提醒：系统通知（Windows 通知中心） */
	taskReminderSystem: boolean;
	/** 任务面板视图模式（缺省 list） */
	tasksViewMode: TasksViewMode;
	/** 任务分组依据（缺省 date） */
	tasksGroupBy: TasksGroupBy;
}

export const DEFAULT_LIFE_SETTINGS: LifeSettings = {
	timerPomodoroWorkMin: 25,
	timerPomodoroBreakMin: 5,
	timerCountdownPresets: [5, 10, 25, 45, 60],
	timerRun: null,
	tasks: [],
	habits: [],
	ddays: [],
	plans: [],
	ledger: [],
	clockCities: [],
	ledgerExpenseCategories: ['餐饮', '交通', '购物', '日用', '娱乐', '医疗', '居住', '其他'],
	ledgerIncomeCategories: ['工资', '奖金', '理财', '红包', '其他'],
	homeOpenOnStartup: true,
	homeSectionOrder: DEFAULT_HOME_SECTION_ORDER,
	homeCalendarShowAdded: true,
	homeCalendarShowModified: true,
	taskReminderNotice: true,
	taskReminderSystem: true,
	tasksViewMode: 'list',
	tasksGroupBy: 'date',
};
