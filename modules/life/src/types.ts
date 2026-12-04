/**
 * Life 模块数据模型（倒计时/正计时/时钟/任务/习惯/代办/大日历/倒数日/计划/计时/记账）。
 *
 * 全部落模块数据片（data.json 的 modules['life'].data），与 virtual-tree 的
 * 挂载/收藏/标签同款存储。量级预期：记账条目年百级、任务/待办几十级——
 * JSON 片足够；将来如果记账膨胀再迁独立 JSON 文件（store.ts 一处改）。
 */

import { DEFAULT_HOME_SECTION_ORDER, type HomeSectionId } from './homeSections';

// ---- 日期键：全部 yyyy-mm-dd 本地日（不落时区坑,大日历/习惯/计划共用） ----

export interface TodoItem {
	/** nanoid 风格短 id（util.genId） */
	id: string;
	title: string;
	done: boolean;
	createdAt: number;
	doneAt?: number;
}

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

/** 单任务提醒（2026-11-29 用户）：在 due 当天 HH:mm 弹 Notice。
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
	todos: TodoItem[];
	tasks: TaskItem[];
	habits: HabitItem[];
	ddays: DDayItem[];
	plans: PlanItem[];
	ledger: LedgerEntry[];
	/** 世界时钟城市（顺序即展示顺序；空 = 不显示世界时钟区） */
	clockCities: ClockCity[];
	ledgerExpenseCategories: string[];
	ledgerIncomeCategories: string[];
	/** 库记录(HOME 页消费):记录序列(新在前,上限 200) */
	vaultLogRecords: VaultLogRecord[];
	/** 库记录设置 */
	vaultLog: VaultLogSettings;
	/** 上次每日自动记录的归属日 yyyy-mm-dd(防同日重复) */
	vaultLogLastDailyDate: string;
	/** 上次 0 点自动记录的归属日 yyyy-mm-dd(2026-11-22 用户;防同日重复) */
	vaultLogLastMidnightDate: string;
	/** 上次周期记录时刻 epoch ms */
	vaultLogLastPeriodAt: number;
	/** 上次每日提醒的归属日 yyyy-mm-dd */
	vaultLogLastRemindDate: string;
	/** Obsidian 启动时自动打开 HOME 标签页(2026-11-20 用户要求) */
	homeOpenOnStartup: boolean;
	/** HOME 各区块的展示顺序(2026-11-22 用户;id 见 homeSections.ts) */
	homeSectionOrder: HomeSectionId[];
	/** HOME 大日历当日明细:是否显示当天新增的文件(2026-11-24 用户) */
	homeCalendarShowAdded: boolean;
	/** HOME 大日历当日明细:是否显示当天修改的文件 */
	homeCalendarShowModified: boolean;
	/** 任务面板视图模式（缺省 list） */
	tasksViewMode: TasksViewMode;
	/** 任务分组依据（缺省 date） */
	tasksGroupBy: TasksGroupBy;
}

/** 库记录:相对上一次记录的文件变化(2026-11-19 阶段 C)。 */
export interface VaultLogRecord {
	id: string;
	/** 记录时刻 ISO */
	at: string;
	/** 归属日 yyyy-mm-dd(HOME 日视图按此聚合) */
	date: string;
	/** 触发方式:定时周期 / 每日时间点 / 0 点 / 退出 Obsidian / 手动打点 */
	trigger: 'period' | 'daily' | 'midnight' | 'quit' | 'manual';
	/** 相对上一次记录:新增/修改/删除的库内文件路径(已删除的只有路径) */
	added: string[];
	modified: string[];
	deleted: string[];
	/** 重命名/移动配对(签名一致的 删除↔新增;2026-11-20 识别改进) */
	renames?: Array<{ from: string; to: string }>;
	/** 首次记录 = 只建立基线,不列变化(此前全量报「新增」不准;2026-11-20) */
	first?: boolean;
	/** 记录时点的库内文件总数 */
	totalFiles: number;
}

export interface VaultLogSettings {
	/** 修改对比基线(2026-11-21 用户改成设置项):git = 上次 git 提交(HEAD);
	 * record = 上次库记录时点。默认 git。 */
	diffBaseline?: 'git' | 'record';
	/** 修改对比整个功能的总开关(2026-11-22 用户):false = 编辑器装点/覆盖层/
	 * 库记录「对比」钮全部消失。缺省开。 */
	diffEnabled?: boolean;
	/** 对比视图 Markdown 渲染方式(2026-11-22 用户):editor = 行内渲染(默认);
	 * monaco = Monaco 源码着色(差异视图顶部按钮切换)。 */
	mdDiffRender?: 'editor' | 'monaco';
	/** VSCode 可执行/CLI 路径(2026-11-22 用户):「用 VSCode 打开对比」用。
	 * 留空自动探测(LOCALAPPDATA 常见安装位置 → PATH 的 code)。 */
	vscodePath?: string;
	/** 库记录点击修改文件的默认打开方式(2026-11-22 用户):view = 内置对比
	 * 标签页(两栏全文,固定);vscode = 直接拉 VSCode diff(需 vscodePath
	 * 或本机装有 VSCode)。缺省 view。 */
	diffOpenWith?: 'view' | 'vscode';
	/** 自动记录总开关(关=只允许手动打点) */
	enabled: boolean;
	/** 0 点自动打点(2026-11-22 用户;缺省开。当天首次启动也会补一次) */
	midnightRecord?: boolean;
	/** 关闭 Obsidian 时自动打点(2026-11-22 用户;缺省开) */
	quitRecord?: boolean;
	/** 每日固定记录时间 HH:mm(''=关) */
	dailyTime: string;
	/** 固定周期记录间隔(分钟,0=关) */
	periodMin: number;
	/** 记录完成后提醒(Notice 摘要) */
	remind: boolean;
	/** 每日提醒时间 HH:mm(''=关;只提醒当日待办/任务概要,不触发记录) */
	remindTime: string;
	/** 忽略 Office / LibreOffice 临时锁文件（~$...、.~lock....#）：
	 *  不计入新增/修改/删除。缺省开。 */
	ignoreOfficeLocks?: boolean;
}

export const DEFAULT_VAULT_LOG_SETTINGS: VaultLogSettings = {
	enabled: true,
	midnightRecord: true,
	quitRecord: true,
	dailyTime: '21:00',
	periodMin: 0,
	remind: true,
	remindTime: '',
	ignoreOfficeLocks: true,
};

/** 库快照文件(主快照 + 当日基线共用):记录归属日/时刻 + 签名表。 */
export interface VaultLogSnapshotFile {
	/** 记录归属日 yyyy-mm-dd('' = 旧格式/未知) */
	date: string;
	/** 记录时刻 ISO('' = 未知) */
	at: string;
	/** 路径 → "mtime:size" */
	sig: Record<string, string>;
}

export const DEFAULT_LIFE_SETTINGS: LifeSettings = {
	timerPomodoroWorkMin: 25,
	timerPomodoroBreakMin: 5,
	timerCountdownPresets: [5, 10, 25, 45, 60],
	timerRun: null,
	todos: [],
	tasks: [],
	habits: [],
	ddays: [],
	plans: [],
	ledger: [],
	clockCities: [],
	ledgerExpenseCategories: ['餐饮', '交通', '购物', '日用', '娱乐', '医疗', '居住', '其他'],
	ledgerIncomeCategories: ['工资', '奖金', '理财', '红包', '其他'],
	vaultLogRecords: [],
	vaultLog: DEFAULT_VAULT_LOG_SETTINGS,
	vaultLogLastDailyDate: '',
	vaultLogLastMidnightDate: '',
	vaultLogLastPeriodAt: 0,
	vaultLogLastRemindDate: '',
	homeOpenOnStartup: true,
	homeSectionOrder: DEFAULT_HOME_SECTION_ORDER,
	homeCalendarShowAdded: true,
	homeCalendarShowModified: true,
	tasksViewMode: 'list',
	tasksGroupBy: 'date',
};
