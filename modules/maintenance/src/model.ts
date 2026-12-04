/**
 * 维护中心的纯逻辑：版本差异、快照保留、挂载状态判定。
 *
 * 这里不碰 Obsidian / Node，单测可以直接喂数据；真正的文件复制在 main.ts。
 */

export interface PluginVersion {
	/** manifest.json 里的 id；同时作为版本比较键。 */
	id: string;
	version: string;
	/** 插件目录名（回滚按目录名找，不按 id 猜路径）。 */
	folder: string;
	enabled: boolean;
}

export interface PluginChange {
	id: string;
	from: string | null;
	to: string | null;
	kind: 'added' | 'removed' | 'updated';
}

/** 比较上次基线版本与当前版本。只认 id；目录改名不算更新。 */
export function diffPluginVersions(
	previous: Record<string, string>,
	current: PluginVersion[],
): PluginChange[] {
	const out: PluginChange[] = [];
	const seen = new Set<string>();
	for (const p of current) {
		seen.add(p.id);
		const before = previous[p.id] ?? null;
		if (before === null) {
			out.push({ id: p.id, from: null, to: p.version, kind: 'added' });
		} else if (before !== p.version) {
			out.push({ id: p.id, from: before, to: p.version, kind: 'updated' });
		}
	}
	for (const [id, version] of Object.entries(previous)) {
		if (!seen.has(id)) out.push({ id, from: version, to: null, kind: 'removed' });
	}
	return out.sort((a, b) => a.id.localeCompare(b.id));
}

export interface SnapshotLite {
	name: string;
	createdAt: number;
	bytes: number;
}

/** 按创建时间从新到旧保留；返回要删除的旧快照。 */
export function snapshotsToPrune<T extends SnapshotLite>(snapshots: T[], keep: number): T[] {
	const limit = Math.max(1, Math.floor(keep));
	return [...snapshots].sort((a, b) => b.createdAt - a.createdAt).slice(limit);
}

export type MountState = 'ok' | 'missing' | 'partial' | 'remote' | 'disabled';

/** 挂载路径体检结果。remote 挂载没有本地路径，只能提示去远端状态里看。 */
export function mountState(
	enabled: boolean,
	kind: string | undefined,
	exists: Array<boolean | null>,
): MountState {
	if (!enabled) return 'disabled';
	if (kind === 'remote') return 'remote';
	const known = exists.filter((v): v is boolean => v !== null);
	if (known.length === 0) return 'remote';
	if (known.every(Boolean)) return 'ok';
	if (known.some(Boolean)) return 'partial';
	return 'missing';
}

/** 人读的文件大小；快照/空间页共用。 */
export function formatBytes(n: number): string {
	if (!Number.isFinite(n) || n <= 0) return '0 B';
	if (n < 1024) return `${Math.round(n)} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
	return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 快照目录名：Windows 文件名安全，按时间可排序。 */
export function snapshotStamp(at = new Date()): string {
	const pad = (v: number) => String(v).padStart(2, '0');
	return (
		`${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-` +
		`${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
	);
}

// ---------------------------------------------------------------- 空间管家

export interface SizedFile {
	path: string;
	size: number;
}

export interface FolderUsage {
	/** 顶层目录；库根文件显示为 `/`。 */
	folder: string;
	bytes: number;
	files: number;
}

/** 按顶层目录汇总占用，从大到小。 */
export function summarizeFolders(files: SizedFile[]): FolderUsage[] {
	const map = new Map<string, FolderUsage>();
	for (const f of files) {
		const slash = f.path.indexOf('/');
		const folder = slash > 0 ? f.path.slice(0, slash) : '/';
		const row = map.get(folder) ?? { folder, bytes: 0, files: 0 };
		row.bytes += f.size;
		row.files++;
		map.set(folder, row);
	}
	return [...map.values()].sort((a, b) => b.bytes - a.bytes || a.folder.localeCompare(b.folder));
}

export interface ExtUsage {
	ext: string;
	bytes: number;
	files: number;
}

/** 按扩展名汇总；无扩展名归入 `(无)`。 */
export function summarizeExtensions(files: SizedFile[]): ExtUsage[] {
	const map = new Map<string, ExtUsage>();
	for (const f of files) {
		const name = f.path.split('/').pop() ?? f.path;
		const dot = name.lastIndexOf('.');
		const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '(无)';
		const row = map.get(ext) ?? { ext, bytes: 0, files: 0 };
		row.bytes += f.size;
		row.files++;
		map.set(ext, row);
	}
	return [...map.values()].sort((a, b) => b.bytes - a.bytes || a.ext.localeCompare(b.ext));
}

/** 同尺寸候选；真正的重复还要再比哈希，尺寸不同一定不重复。 */
export function sameSizeGroups<T extends SizedFile>(files: T[]): T[][] {
	const map = new Map<number, T[]>();
	for (const f of files) {
		if (f.size <= 0) continue;
		const row = map.get(f.size) ?? [];
		row.push(f);
		map.set(f.size, row);
	}
	return [...map.values()].filter((g) => g.length > 1);
}

// ---------------------------------------------------------------- 保养计划

export interface PlanTasks {
	backup: boolean;
	prune: boolean;
	trash: boolean;
	lint: boolean;
	drill: boolean;
	space: boolean;
	report: boolean;
}

export interface MaintenancePlan {
	enabled: boolean;
	/** weekly = 每周星期几；monthly = 每月几号。 */
	frequency: 'weekly' | 'monthly';
	/** 0 = 周日，6 = 周六。 */
	weekday: number;
	/** 1–28，避免 29–31 号在短月不存在。 */
	day: number;
	/** 0–23。 */
	hour: number;
	tasks: PlanTasks;
}

export const DEFAULT_PLAN: MaintenancePlan = {
	enabled: false,
	frequency: 'weekly',
	weekday: 0,
	day: 1,
	hour: 3,
	tasks: { backup: true, prune: true, trash: true, lint: true, drill: true, space: true, report: true },
};

export function sanitizePlan(raw: unknown): MaintenancePlan {
	const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<MaintenancePlan>;
	const tasks = (src.tasks && typeof src.tasks === 'object' ? src.tasks : {}) as Partial<PlanTasks>;
	const weekday = Number(src.weekday);
	const day = Number(src.day);
	const hour = Number(src.hour);
	return {
		enabled: src.enabled === true,
		frequency: src.frequency === 'monthly' ? 'monthly' : 'weekly',
		weekday: Number.isFinite(weekday) ? Math.min(6, Math.max(0, Math.round(weekday))) : 0,
		day: Number.isFinite(day) ? Math.min(28, Math.max(1, Math.round(day))) : 1,
		hour: Number.isFinite(hour) ? Math.min(23, Math.max(0, Math.round(hour))) : 3,
		tasks: {
			backup: tasks.backup !== false,
			prune: tasks.prune !== false,
			trash: tasks.trash !== false,
			lint: tasks.lint !== false,
			drill: tasks.drill !== false,
			space: tasks.space !== false,
			report: tasks.report !== false,
		},
	};
}

/** 从 from 之后的下一次执行时间（本地时区，整点）。 */
export function nextPlanRun(plan: MaintenancePlan, from = Date.now()): number {
	const start = new Date(from);
	start.setSeconds(0, 0);
	const at = (d: Date): number => {
		const copy = new Date(d);
		copy.setHours(plan.hour, 0, 0, 0);
		return copy.getTime();
	};
	if (plan.frequency === 'monthly') {
		for (let offset = 0; offset < 14; offset++) {
			const d = new Date(start.getFullYear(), start.getMonth() + offset, plan.day, plan.hour, 0, 0, 0);
			if (d.getDate() !== plan.day) continue; // 目标日超出该月天数
			if (d.getTime() > from) return d.getTime();
		}
		// 理论上 14 个月一定覆盖一次；兜底加一个月。
		return at(new Date(start.getFullYear(), start.getMonth() + 1, plan.day));
	}
	const target = plan.weekday;
	for (let offset = 0; offset < 8; offset++) {
		const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, plan.hour, 0, 0, 0);
		if (d.getDay() !== target) continue;
		if (d.getTime() > from) return d.getTime();
	}
	return at(new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7));
}

/** 每周/月的人读文案。 */
export function planLabel(plan: MaintenancePlan): string {
	const hour = `${String(plan.hour).padStart(2, '0')}:00`;
	if (plan.frequency === 'monthly') return `每月 ${plan.day} 日 ${hour}`;
	const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
	return `每${names[plan.weekday] ?? '周日'} ${hour}`;
}

// ---------------------------------------------------------------- 设备迁移

function normPath(p: string): string {
	return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 把旧库根下的绝对路径改到新库根；不匹配返回 null。 */
export function remapPath(raw: string, oldBase: string, newBase: string): string | null {
	const value = normPath(raw);
	const oldNorm = normPath(oldBase);
	if (!value || !oldNorm) return null;
	const same = processPlatformCaseInsensitive() ? value.toLowerCase() === oldNorm.toLowerCase() : value === oldNorm;
	if (same) return normPath(newBase);
	const prefix = `${oldNorm}/`;
	const hit = processPlatformCaseInsensitive()
		? value.toLowerCase().startsWith(prefix.toLowerCase())
		: value.startsWith(prefix);
	if (!hit) return null;
	return `${normPath(newBase)}/${value.slice(prefix.length)}`;
}

/** Windows 路径大小写不敏感；其它平台保持原样。单测可注入。 */
let caseInsensitivePaths = typeof navigator !== 'undefined' && /win/i.test(navigator.platform ?? '');
export function setPathCaseInsensitive(value: boolean): void {
	caseInsensitivePaths = value;
}
function processPlatformCaseInsensitive(): boolean {
	return caseInsensitivePaths;
}
