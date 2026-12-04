/**
 * 库记录模块的类型与数据片默认值（2026-12-04 从 life 拆出）。
 *
 * 数据切片只认这里的一套命名：records / settings / last*Date。旧的
 * life 数据片里是 vaultLogRecords / vaultLog / vaultLogLast* —— 宿主
 * loadSettings 里有一段一次性迁移把老键搬过来，见 src/main.ts。
 */

/** 记录触发方式。 */
export type VaultLogTrigger = 'period' | 'daily' | 'midnight' | 'quit' | 'manual';

/** 一条库记录：相对上一次记录的文件变化。 */
export interface VaultLogRecord {
	id: string;
	/** 记录时刻 ISO */
	at: string;
	/** 归属日 yyyy-mm-dd（HOME 日视图按此聚合） */
	date: string;
	trigger: VaultLogTrigger;
	/** 新增/修改/删除的库内文件路径（已删除的只有路径） */
	added: string[];
	modified: string[];
	deleted: string[];
	/** 重命名/移动配对（签名一致的 删除↔新增） */
	renames?: Array<{ from: string; to: string }>;
	/** 首次记录 = 只建立基线，不列变化 */
	first?: boolean;
	/** 记录时点的库内文件总数 */
	totalFiles: number;
}

export interface VaultLogSettings {
	/** 修改对比基线：git = 上次提交（HEAD）；record = 上次库记录时点。 */
	diffBaseline?: 'git' | 'record';
	/** 修改对比总开关：false = 编辑器装点/对比视图/「对比」钮全部消失。 */
	diffEnabled?: boolean;
	/** 对比视图 Markdown 渲染方式：editor = 行内渲染；monaco = 源码着色。 */
	mdDiffRender?: 'editor' | 'monaco';
	/** VSCode 可执行/CLI 路径；留空自动探测。 */
	vscodePath?: string;
	/** 点击修改文件的默认打开方式：view = 内置对比标签页；vscode = 直接拉 VSCode diff。 */
	diffOpenWith?: 'view' | 'vscode';
	/** 自动记录总开关（关 = 只允许手动打点） */
	enabled: boolean;
	/** 0 点自动打点（当天首次启动也会补一次） */
	midnightRecord?: boolean;
	/** 关闭 Obsidian 时自动打点 */
	quitRecord?: boolean;
	/** 每日固定记录时间 HH:mm（'' = 关） */
	dailyTime: string;
	/** 固定周期记录间隔（分钟，0 = 关） */
	periodMin: number;
	/** 记录完成后提醒（Notice 摘要） */
	remind: boolean;
	/** 每日提醒时间 HH:mm（'' = 关；只提醒当日概要，不触发记录） */
	remindTime: string;
	/** 忽略 Office / LibreOffice 临时锁文件（~$…、.~lock….#）。 */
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

/** 库快照文件（主快照 + 当日基线共用）：归属日/时刻 + 签名表。 */
export interface VaultLogSnapshotFile {
	/** 记录归属日 yyyy-mm-dd（'' = 旧格式/未知） */
	date: string;
	/** 记录时刻 ISO（'' = 未知） */
	at: string;
	/** 路径 → "mtime:size" */
	sig: Record<string, string>;
}

/** 模块数据片。 */
export interface VaultLogData {
	records: VaultLogRecord[];
	settings: VaultLogSettings;
	/** 上次每日自动记录的归属日 */
	lastDailyDate: string;
	/** 上次 0 点自动记录的归属日 */
	lastMidnightDate: string;
	/** 上次周期记录时刻 epoch ms */
	lastPeriodAt: number;
	/** 上次每日提醒的归属日 */
	lastRemindDate: string;
}

export const DEFAULT_VAULT_LOG_DATA: VaultLogData = {
	records: [],
	settings: DEFAULT_VAULT_LOG_SETTINGS,
	lastDailyDate: '',
	lastMidnightDate: '',
	lastPeriodAt: 0,
	lastRemindDate: '',
};

const RECORD_CAP = 200;

/** 数据片清洗：坏数据不阻断启动，越界记录截断（与 life store 同口径）。 */
export function sanitizeVaultLogData(raw: unknown): VaultLogData {
	const o = (raw ?? {}) as Partial<VaultLogData> & Record<string, unknown>;
	const settings = { ...DEFAULT_VAULT_LOG_SETTINGS, ...(o.settings ?? {}) };
	const records = Array.isArray(o.records) ? o.records.slice(0, RECORD_CAP) : [];
	return {
		records,
		settings,
		lastDailyDate: typeof o.lastDailyDate === 'string' ? o.lastDailyDate : '',
		lastMidnightDate: typeof o.lastMidnightDate === 'string' ? o.lastMidnightDate : '',
		lastPeriodAt: typeof o.lastPeriodAt === 'number' ? o.lastPeriodAt : 0,
		lastRemindDate: typeof o.lastRemindDate === 'string' ? o.lastRemindDate : '',
	};
}
