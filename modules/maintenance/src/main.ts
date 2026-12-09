/**
 * 维护中心（2026-12-04）。
 *
 * 现有运维模块擅长「出事后救」：模块体检、安全模式、回收站、版本中心、巡检。
 * 本模块补两件更靠前的事：
 *
 *  1. 更新保险：开启时每次成功启动后留一份「上次可用」的社区插件 + 配置基线。
 *     检测到插件版本变化时保留旧基线；若本次进入安全模式，可直接回滚。
 *     回滚前会先给当前状态再打一份快照，误点也能退回去。
 *  2. 挂载/同步体检：虚拟树挂载的本地路径是否还在、合并挂载有几个来源可用；
 *     Obsidian Git / Sync Engine 能读到的上次同步与待处理量；冲突副本数量。
 *
 * 默认备份到 `插件目录/ops-backups/<时间>/`，也可以在设置页指定库外目录；
 * 不写库内笔记目录，也不含本插件自己的 main.js / data.json，避免越权覆盖
 * 正在运行的宿主。
 */
import { ItemView, Notice, Plugin, TFile, TFolder, WorkspaceLeaf } from "obsidian";
import { promises as fsp, createReadStream } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import {
	DEFAULT_PLAN,
	dedupeCandidates,
	dedupePatternError,
	dedupeScopeFiles,
	diffPluginVersions,
	duplicateSummary,
	formatBytes,
	mountState,
	nextPlanRun,
	pickKeeper,
	planLabel,
	remapPath,
	sameNameGroups,
	sameSizeGroups,
	sanitizeDedupeOptions,
	sanitizePlan,
	setPathCaseInsensitive,
	snapshotStamp,
	snapshotsToPrune,
	summarizeExtensions,
	summarizeFolders,
	type DedupeOptions,
	type MaintenancePlan,
	type MountState,
	type PlanTasks,
	type PluginChange,
	type PluginVersion,
} from "./model";

export const VIEW_MAINTENANCE = "myobsidian-maintenance";

const BACKUP_DIR = "ops-backups";
const CONFIG_FILES = [
	"appearance.json",
	"app.json",
	"community-plugins.json",
	"core-plugins.json",
	"hotkeys.json",
];
const CONFIG_DIRS = ["snippets", "themes"];

interface MaintenanceData {
	autoSnapshot: boolean;
	/** 快照根目录；空字符串表示沿用插件目录下的 ops-backups。可填绝对路径（库外）或库内相对路径。 */
	backupRoot: string;
	maxSnapshots: number;
	/** 上次建立基线时的插件 id → version。 */
	knownPlugins: Record<string, string>;
	knownAppVersion: string;
	configFingerprint: string;
	lastCheckAt?: number;
	plan: MaintenancePlan;
	/** 重复文件页上次使用的筛选条件。 */
	dedupe: DedupeOptions;
	planNextAt?: number;
	planLastAt?: number;
	planLastResult?: string;
	lastDrillAt?: number;
	lastHealthAt?: number;
	lastSyncAt?: number;
	lastSyncState?: string;
	lastHealthWarn?: number;
	lastSpaceAt?: number;
	lastSpaceBytes?: number;
	lastSpaceFree?: number | null;
}

interface SpaceFile {
	path: string;
	size: number;
	ext: string;
}

interface DuplicateGroup {
	size: number;
	hash: string;
	paths: string[];
	wasted: number;
}

interface SpaceReport {
	scannedAt: number;
	files: number;
	notes: number;
	noteBytes: number;
	attachments: number;
	attachmentBytes: number;
	totalBytes: number;
	freeBytes: number | null;
	trashBytes: number;
	backupBytes: number;
	cacheBytes: number;
	pluginDataBytes: number;
	folders: ReturnType<typeof summarizeFolders>;
	exts: ReturnType<typeof summarizeExtensions>;
	largest: SpaceFile[];
	zero: SpaceFile[];
	orphans: SpaceFile[];
	duplicates: DuplicateGroup[];
}

interface DedupeEntry {
	path: string;
	size: number;
	/** 修改时间戳（毫秒）；0 表示拿不到。 */
	mtime: number;
	ext: string;
}

interface DedupeGroup {
	hash: string;
	size: number;
	entries: DedupeEntry[];
	/** 默认保留的路径（最早修改的一份）。 */
	keeper: string;
	wasted: number;
}

interface SameNameGroup {
	name: string;
	entries: DedupeEntry[];
}

interface DedupeReport {
	scannedAt: number;
	options: DedupeOptions;
	/** 通过范围/体积过滤、进入比对的候选数。 */
	candidates: number;
	/** 实际做了哈希的文件数。 */
	hashed: number;
	/** 超过单文件上限而跳过的文件数。 */
	skippedLarge: number;
	/** 读取失败、无法哈希的文件数。 */
	unreadable: number;
	cancelled: boolean;
	/** 白名单/黑名单正则不合法时的提示；正常为空。 */
	patternError: string;
	groups: DedupeGroup[];
	sameName: SameNameGroup[];
}

interface DeviceCompare {
	snapshot: SnapshotInfo;
	pluginChanges: PluginChange[];
	appChanged: boolean;
	configChanged: string[];
}

interface ConfigPack {
	format?: number;
	kind?: string;
	exportedAt?: string;
	appVersion?: string;
	plugins?: PluginVersion[];
	config?: Record<string, unknown>;
	trees?: Record<string, Record<string, string>>;
}

interface PackCompare {
	appChanged: boolean;
	pluginChanges: PluginChange[];
	enabledChanges: string[];
	configChanged: string[];
	treeChanged: string[];
	packPlugins: number;
}

interface WatchdogState {
	startedAt: number;
	longTasks: number;
	maxLongTask: number;
	errors: number;
	repeatedErrors: number;
	lastError: string;
	lastErrorAt: number;
	heapLast: number;
	heapFirst: number;
	heapPeak: number;
}

interface WatchdogSnapshot extends WatchdogState {
	slowModules: Array<{ id: string; name: string; initMs: number }>;
	heapGrowth: number;
	bootMs?: number;
}

interface SnapshotEntry {
	path: string;
	size: number;
	sha256: string;
}

interface SnapshotMeta {
	format: 1;
	reason: string;
	createdAt: number;
	appVersion: string;
	plugins: Record<string, string>;
	entries: SnapshotEntry[];
	bytes: number;
	/** 更新保险只备份受影响的插件目录，恢复时别把它当成整库快照。 */
	partial?: boolean;
}

interface SnapshotInfo extends SnapshotMeta {
	name: string;
	snapshotDir: string;
}

interface MountLike {
	id: string;
	label?: string;
	path: string;
	kind?: string;
	enabled?: boolean;
	sources?: string[];
	refreshSeconds?: number;
}

interface VirtualTreeLike {
	virtualTreeSettings?: () => { externalMounts?: MountLike[] };
	saveSettings?: () => Promise<void>;
	refreshMounts?: () => void;
}

interface MountHealth {
	id: string;
	label: string;
	kind: string;
	enabled: boolean;
	path: string;
	sources: number;
	state: MountState;
	detail: string;
}

type SyncState = "ok" | "warn" | "unknown" | "off";

interface SyncHealth {
	id: string;
	name: string;
	state: SyncState;
	detail: string;
	lastSync?: number;
	pending?: number;
}

interface HostLike {
	diagnosticsSnapshot?: () => {
		safeMode?: boolean;
		safeModeReason?: string;
		hostOnloadMs?: number;
		rows?: Array<{ id: string; name: string; initMs?: number; state?: string }>;
	};
	setSafeMode?: (enabled: boolean) => Promise<void>;
}

const DEFAULT_DATA: MaintenanceData = {
	autoSnapshot: false,
	backupRoot: "",
	maxSnapshots: 3,
	knownPlugins: {},
	knownAppVersion: "",
	configFingerprint: "",
	plan: DEFAULT_PLAN,
	dedupe: sanitizeDedupeOptions(null),
};

function clampKeep(n: unknown): number {
	const v = Number(n);
	return Number.isFinite(v) && v > 0 ? Math.min(20, Math.max(1, Math.round(v))) : 3;
}

function cleanVersions(raw: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (!raw || typeof raw !== "object") return out;
	for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof value === "string" && value) out[id] = value;
	}
	return out;
}

function formatTime(ms?: number): string {
	if (!ms) return "从未";
	const d = new Date(ms);
	const pad = (v: number) => String(v).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function hashText(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** 小文件直接读进内存算哈希，比每个文件建一条流快得多。 */
const SMALL_HASH_BYTES = 4 * 1024 * 1024;

async function hashFile(abs: string, size?: number): Promise<string> {
	if (size !== undefined && size <= SMALL_HASH_BYTES) {
		const buffer = await fsp.readFile(abs);
		return createHash("sha256").update(buffer).digest("hex");
	}
	return new Promise((resolve, reject) => {
		const h = createHash("sha256");
		const stream = createReadStream(abs, { highWaterMark: 1024 * 1024 });
		stream.on("data", (chunk) => h.update(chunk));
		stream.on("error", reject);
		stream.on("end", () => resolve(h.digest("hex")));
	});
}

/** 限并发地跑异步任务，避免一次性把成千上万个文件读操作全压进队列。 */
async function mapLimit<T, R>(
	items: T[],
	limit: number,
	fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const out = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
		while (true) {
			const index = next++;
			if (index >= items.length) return;
			out[index] = await fn(items[index], index);
		}
	});
	await Promise.all(workers);
	return out;
}

export default class MaintenancePlugin extends Plugin {
	data: MaintenanceData = { ...DEFAULT_DATA };
	private autoTimer = 0;
	private snapshotBusy = false;
	private planBusy = false;
	private planTimer = 0;
	private updateTimer = 0;
	private updateGuardInstalled = false;
	private lastUpdateSnapshotAt = 0;
	private lastUpdateSnapshotKey = "";
	private updateSnapshotPromise: Promise<void> | null = null;
	private lastActivityAt = Date.now();
	private watchdog: WatchdogState = {
		startedAt: Date.now(),
		longTasks: 0,
		maxLongTask: 0,
		errors: 0,
		repeatedErrors: 0,
		lastError: "",
		lastErrorAt: 0,
		heapLast: 0,
		heapFirst: 0,
		heapPeak: 0,
	};

	async onload(): Promise<void> {
		const raw = (await this.loadData()) as Partial<MaintenanceData> | null;
		this.data = {
			autoSnapshot: raw?.autoSnapshot === true,
			backupRoot: typeof raw?.backupRoot === "string" ? raw.backupRoot.trim() : "",
			maxSnapshots: clampKeep(raw?.maxSnapshots),
			knownPlugins: cleanVersions(raw?.knownPlugins),
			knownAppVersion: typeof raw?.knownAppVersion === "string" ? raw.knownAppVersion : "",
			configFingerprint: typeof raw?.configFingerprint === "string" ? raw.configFingerprint : "",
			lastCheckAt: typeof raw?.lastCheckAt === "number" ? raw.lastCheckAt : undefined,
			plan: sanitizePlan(raw?.plan),
			dedupe: sanitizeDedupeOptions(raw?.dedupe),
			planNextAt: typeof raw?.planNextAt === "number" ? raw.planNextAt : undefined,
			planLastAt: typeof raw?.planLastAt === "number" ? raw.planLastAt : undefined,
			planLastResult: typeof raw?.planLastResult === "string" ? raw.planLastResult : undefined,
			lastDrillAt: typeof raw?.lastDrillAt === "number" ? raw.lastDrillAt : undefined,
			lastHealthAt: typeof raw?.lastHealthAt === "number" ? raw.lastHealthAt : undefined,
			lastSyncAt: typeof raw?.lastSyncAt === "number" ? raw.lastSyncAt : undefined,
			lastSyncState: typeof raw?.lastSyncState === "string" ? raw.lastSyncState : undefined,
			lastHealthWarn: typeof raw?.lastHealthWarn === "number" ? raw.lastHealthWarn : undefined,
			lastSpaceAt: typeof raw?.lastSpaceAt === "number" ? raw.lastSpaceAt : undefined,
			lastSpaceBytes: typeof raw?.lastSpaceBytes === "number" ? raw.lastSpaceBytes : undefined,
			lastSpaceFree:
				typeof raw?.lastSpaceFree === "number" || raw?.lastSpaceFree === null
					? raw.lastSpaceFree
					: undefined,
		};

		this.registerView(VIEW_MAINTENANCE, (leaf) => new MaintenanceView(leaf, this));
		setPathCaseInsensitive(process.platform === "win32" || process.platform === "darwin");
		this.addRibbonIcon("shield-check", "维护中心", () => void this.open());
		this.addCommand({
			id: "open-maintenance",
			name: "打开维护中心",
			callback: () => void this.open(),
		});
		this.addCommand({
			id: "maintenance-backup-now",
			name: "维护中心：立即创建配置快照",
			callback: () => void this.backupNow(),
		});
		this.addCommand({
			id: "maintenance-verify-latest",
			name: "维护中心：校验最近快照",
			callback: () => void this.verifyLatest(),
		});
		this.addCommand({
			id: "maintenance-run-plan",
			name: "维护中心：立即执行保养",
			callback: () => void this.runPlan(true),
		});
		this.addCommand({
			id: "maintenance-find-duplicates",
			name: "维护中心：发现重复文件",
			callback: () => void this.discoverDuplicates(),
		});
		this.addCommand({
			id: "maintenance-rollback-latest",
			name: "维护中心：回滚最近快照",
			callback: () => void this.rollbackLatest().then((snap) => {
				if (!snap) new Notice("还没有可回滚的快照");
				else new Notice(`已回滚到 ${snap.name}；请重启 Obsidian`);
			}),
		});

		this.initWatchdog();
		this.installUpdateGuard();
		this.register(() => {
			window.clearInterval(this.planTimer);
			window.clearInterval(this.updateTimer);
			window.clearTimeout(this.autoTimer);
		});

		// 启动 8 秒后再做基线：让 Obsidian 先把布局、插件和索引稳定下来。
		this.app.workspace.onLayoutReady(() => {
			this.autoTimer = window.setTimeout(() => void this.autoCheck(), 8000);
			this.planTimer = window.setInterval(() => void this.checkPlan(), 60_000);
			window.setTimeout(() => void this.checkPlan(), 12_000);
		});
	}

	async save(): Promise<void> {
		await this.saveData(this.data);
	}

	/**
	 * 更新保险：在插件安装/更新、主题安装、snippet 写入前先留快照。
	 * 不拦截核心更新器（拿不到稳定钩子），由启动 8 秒后的版本基线兜底。
	 */
	private installUpdateGuard(): void {
		const app = this.app as unknown as {
			plugins?: {
				__myobsUpdateGuard?: boolean;
				installPlugin?: (...args: unknown[]) => Promise<unknown> | unknown;
				writePluginFiles?: (...args: unknown[]) => Promise<unknown> | unknown;
				updates?: unknown[];
			};
			customCss?: {
				__myobsUpdateGuard?: boolean;
				installTheme?: (...args: unknown[]) => Promise<unknown> | unknown;
				installLegacyTheme?: (...args: unknown[]) => Promise<unknown> | unknown;
				updates?: unknown[];
			};
			vault?: { adapter?: { write?: (...args: unknown[]) => Promise<unknown> | unknown } };
		};
		const pm = app.plugins;
		if (pm && !pm.__myobsUpdateGuard) {
			pm.__myobsUpdateGuard = true;
			for (const name of ["installPlugin", "writePluginFiles"] as const) {
				const original = pm[name];
				if (typeof original !== "function") continue;
				pm[name] = async (...args: unknown[]) => {
					await this.preUpdateSnapshot(`更新前自动快照（插件 ${name}）`, this.pluginIdFromArgs(args));
					return original.apply(pm, args);
				};
			}
		}
		const css = app.customCss;
		if (css && !css.__myobsUpdateGuard) {
			css.__myobsUpdateGuard = true;
			for (const name of ["installTheme", "installLegacyTheme"] as const) {
				const original = css[name];
				if (typeof original !== "function") continue;
				css[name] = async (...args: unknown[]) => {
					await this.preUpdateSnapshot(`更新前自动快照（主题 ${name}）`, undefined, false);
					return original.apply(css, args);
				};
			}
		}
		const adapter = app.vault?.adapter;
		const write = adapter?.write;
		if (adapter && typeof write === "function" && !(adapter as { __myobsUpdateGuard?: boolean }).__myobsUpdateGuard) {
			(adapter as { __myobsUpdateGuard?: boolean }).__myobsUpdateGuard = true;
			adapter.write = async (...args: unknown[]) => {
				const target = String(args[0] ?? "").replace(/\\/g, "/");
				if (/(^|\/)\.obsidian\/(snippets|themes)\//.test(target)) {
					await this.preUpdateSnapshot("更新前自动快照（snippet/主题文件）", undefined, false);
				}
				return write.apply(adapter, args);
			};
		}
		this.updateTimer = window.setInterval(() => {
			const ids = [...this.collectUpdateIds(pm?.updates), ...this.collectUpdateIds(css?.updates)];
			const key = ids.sort().join(",");
			if (!key || key === this.lastUpdateSnapshotKey) return;
			this.lastUpdateSnapshotKey = key;
			void this.preUpdateSnapshot(`发现可用更新（${key}）`);
		}, 15_000);
		this.updateGuardInstalled = true;
	}

	private pluginIdFromArgs(args: unknown[]): string | undefined {
		for (const arg of args) {
			if (!arg || typeof arg !== "object") continue;
			const id = (arg as { id?: unknown }).id;
			if (typeof id === "string" && id) return id;
		}
		for (const arg of args) {
			if (typeof arg !== "string") continue;
			if ((this.app as unknown as { plugins?: { manifests?: Record<string, unknown> } }).plugins?.manifests?.[arg]) {
				return arg;
			}
		}
		return undefined;
	}

	/**
	 * 更新列表可能是数组，也可能是以插件/主题 id 为键的对象（不同 Obsidian
	 * 版本/第三方更新器形状不一致）。统一摊平成 id 列表，避免 for...of 直接
	 * 遍历对象抛 "object is not iterable"。
	 */
	private collectUpdateIds(updates: unknown): string[] {
		const ids: string[] = [];
		const rows: unknown[] = [];
		if (Array.isArray(updates)) {
			rows.push(...updates);
		} else if (updates && typeof updates === "object") {
			for (const [key, value] of Object.entries(updates as Record<string, unknown>)) {
				rows.push(value && typeof value === "object" ? { ...(value as Record<string, unknown>), __key: key } : { __key: key });
			}
		}
		for (const item of rows) {
			if (item && typeof item === "object") {
				const row = item as { id?: unknown; repo?: unknown; name?: unknown; __key?: string };
				ids.push(String(row.id ?? row.repo ?? row.name ?? row.__key ?? "?"));
			} else {
				ids.push(String(item ?? "?"));
			}
		}
		return ids;
	}

	private async preUpdateSnapshot(
		reason: string,
		pluginId?: string,
		includePlugins = true,
	): Promise<void> {
		if (!this.data.autoSnapshot || !this.updateGuardInstalled) return;
		if (this.updateSnapshotPromise) return this.updateSnapshotPromise;
		const now = Date.now();
		if (now - this.lastUpdateSnapshotAt < 60_000) return;
		this.updateSnapshotPromise = (async () => {
			try {
				// 启动基线和更新可能撞车：等当前快照任务收尾，别把更新前快照丢掉。
				for (let i = 0; i < 60 && this.snapshotBusy; i++) {
					await new Promise((r) => window.setTimeout(r, 500));
				}
				await this.createSnapshot(reason, {
					prune: false,
					pluginIds: pluginId ? [pluginId] : undefined,
					includePlugins,
				});
				this.lastUpdateSnapshotAt = Date.now();
				console.info(`[maintenance] ${reason}${pluginId ? ` (${pluginId})` : ""}`);
			} catch (err) {
				console.warn("[maintenance] pre-update snapshot failed", err);
			} finally {
				this.updateSnapshotPromise = null;
			}
		})();
		return this.updateSnapshotPromise;
	}

	isSafeMode(): boolean {
		try {
			return !!this.host()?.diagnosticsSnapshot?.().safeMode;
		} catch {
			return false;
		}
	}

	async open(tab: Tab = "overview"): Promise<void> {
		const leaf =
			this.app.workspace.getLeavesOfType(VIEW_MAINTENANCE)[0] ??
			this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_MAINTENANCE, active: true });
		if (leaf.view instanceof MaintenanceView) leaf.view.showTab(tab);
		this.app.workspace.revealLeaf(leaf);
	}

	/** 命令入口：只打开「重复」页，扫描由用户点「开始扫描」触发。 */
	async discoverDuplicates(): Promise<void> {
		await this.open("dedupe");
	}

	// ------------------------------------------------------------ 运行看门狗

	private initWatchdog(): void {
		const mark = (): void => {
			this.lastActivityAt = Date.now();
		};
		for (const evt of ["pointerdown", "keydown", "wheel"] as const) {
			window.addEventListener(evt, mark, { capture: true, passive: true });
			this.register(() => window.removeEventListener(evt, mark, { capture: true }));
		}

		try {
			const supported = PerformanceObserver.supportedEntryTypes ?? [];
			if (supported.includes("longtask")) {
				const obs = new PerformanceObserver((list) => {
					for (const entry of list.getEntries()) {
						const ms = Math.round(entry.duration);
						this.watchdog.longTasks++;
						this.watchdog.maxLongTask = Math.max(this.watchdog.maxLongTask, ms);
					}
				});
				obs.observe({ entryTypes: ["longtask"] });
				this.register(() => obs.disconnect());
			}
		} catch {
			/* Electron 版本不支持 longtask：保留其它指标 */
		}

		const noteError = (message: string): void => {
			const now = Date.now();
			if (message && message === this.watchdog.lastError && now - this.watchdog.lastErrorAt < 60_000) {
				this.watchdog.repeatedErrors++;
			}
			this.watchdog.errors++;
			this.watchdog.lastError = message;
			this.watchdog.lastErrorAt = now;
		};
		const onError = (event: ErrorEvent): void => {
			noteError(
				`${event.message || "脚本错误"}${event.filename ? ` @ ${event.filename}:${event.lineno}` : ""}`,
			);
		};
		const onRejection = (event: PromiseRejectionEvent): void => {
			const reason = event.reason as { message?: string } | string | undefined;
			noteError(typeof reason === "string" ? reason : reason?.message ?? "未处理的 Promise 拒绝");
		};
		window.addEventListener("error", onError);
		window.addEventListener("unhandledrejection", onRejection);
		this.register(() => {
			window.removeEventListener("error", onError);
			window.removeEventListener("unhandledrejection", onRejection);
		});

		const sample = (): void => {
			const mem = (performance as unknown as {
				memory?: { usedJSHeapSize?: number };
			}).memory;
			const bytes = mem?.usedJSHeapSize ?? 0;
			if (!bytes) return;
			if (!this.watchdog.heapFirst) this.watchdog.heapFirst = bytes;
			this.watchdog.heapLast = bytes;
			this.watchdog.heapPeak = Math.max(this.watchdog.heapPeak, bytes);
		};
		sample();
		const timer = window.setInterval(sample, 30_000);
		this.register(() => window.clearInterval(timer));
	}

	watchdogSnapshot(): WatchdogSnapshot {
		let slowModules: WatchdogSnapshot["slowModules"] = [];
		let bootMs: number | undefined;
		try {
			const diag = this.host()?.diagnosticsSnapshot?.();
			const rows = diag?.rows ?? [];
			bootMs = diag?.hostOnloadMs;
			slowModules = rows
				.filter((r) => (r.initMs ?? 0) >= 150)
				.map((r) => ({ id: r.id, name: r.name, initMs: r.initMs ?? 0 }))
				.sort((a, b) => b.initMs - a.initMs);
		} catch {
			/* 诊断接口暂不可用 */
		}
		return {
			...this.watchdog,
			slowModules,
			heapGrowth: this.watchdog.heapLast - this.watchdog.heapFirst,
			bootMs,
		};
	}

	// ------------------------------------------------------------ 路径

	private pluginTable(): Record<string, unknown> {
		return (
			(this.app as unknown as {
				plugins?: { plugins?: Record<string, unknown> };
			}).plugins?.plugins ?? {}
		);
	}

	private vaultBase(): string {
		const adapter = this.app.vault.adapter as unknown as {
			getBasePath?: () => string;
			basePath?: string;
		};
		return adapter.getBasePath?.() ?? adapter.basePath ?? "";
	}

	private absFromVault(rel: string): string {
		if (!rel) return this.vaultBase();
		return path.isAbsolute(rel) ? path.normalize(rel) : path.join(this.vaultBase(), rel);
	}

	private configDirAbs(): string {
		return this.absFromVault(this.app.vault.configDir);
	}

	private pluginsDirAbs(): string {
		return path.join(this.configDirAbs(), "plugins");
	}

	private pluginRootAbs(): string {
		const rel = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
		return this.absFromVault(rel);
	}

	private defaultBackupRootAbs(): string {
		return path.join(this.pluginRootAbs(), BACKUP_DIR);
	}

	/** 设置页展示的默认根目录（留空时使用）。 */
	defaultBackupRootLabel(): string {
		return this.defaultBackupRootAbs();
	}

	/** 当前实际使用的快照根目录。 */
	backupRootLabel(): string {
		return this.backupRootAbs();
	}

	private backupRootAbs(): string {
		const configured = this.data.backupRoot.trim();
		return configured ? path.resolve(this.absFromVault(configured)) : this.defaultBackupRootAbs();
	}

	private isPathInsideOrEqual(child: string, parent: string): boolean {
		const childAbs = path.resolve(child);
		const parentAbs = path.resolve(parent);
		const rel = path.relative(parentAbs, childAbs);
		return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
	}

	/**
	 * 切换快照根目录。空字符串恢复默认路径；绝对路径可指向库外。
	 * 先落盘并试写一个探针文件，避免把一个不可写路径保存进配置。
	 */
	async setBackupRoot(raw: string): Promise<{ ok: boolean; path: string; message: string }> {
		const value = raw.trim();
		const defaultRoot = path.resolve(this.defaultBackupRootAbs());
		const root = value ? path.resolve(this.absFromVault(value)) : defaultRoot;
		if (
			value &&
			root !== defaultRoot &&
			[this.pluginRootAbs(), this.configDirAbs(), this.pluginsDirAbs()].some(
				(parent) =>
					this.isPathInsideOrEqual(root, parent) || this.isPathInsideOrEqual(parent, root),
			)
		) {
			return {
				ok: false,
				path: root,
				message: "存储路径不能与 .obsidian 配置目录或当前插件目录互相包含，避免快照递归复制自身。",
			};
		}
		try {
			await fsp.mkdir(root, { recursive: true });
			const st = await fsp.stat(root);
			if (!st.isDirectory()) return { ok: false, path: root, message: "目标不是目录。" };
			const probe = path.join(root, `.myobs-write-${process.pid}-${Date.now()}`);
			await fsp.writeFile(probe, "ok", "utf8");
			await fsp.unlink(probe);
		} catch (err) {
			return { ok: false, path: root, message: (err as Error).message };
		}
		this.data.backupRoot = value;
		await this.save();
		return { ok: true, path: root, message: "" };
	}

	async setAutoSnapshot(enabled: boolean): Promise<void> {
		this.data.autoSnapshot = enabled;
		await this.save();
	}

	private host(): HostLike | null {
		const host = this.pluginTable()[this.manifest.id] as HostLike | undefined;
		return host && typeof host.diagnosticsSnapshot === "function" ? host : null;
	}

	// ------------------------------------------------------------ 插件清单

	private enabledPluginIds(): Set<string> | null {
		const raw = (
			this.app as unknown as {
				plugins?: { enabledPlugins?: unknown };
			}
		).plugins?.enabledPlugins;
		if (raw instanceof Set) return raw as Set<string>;
		if (Array.isArray(raw)) return new Set(raw.filter((x): x is string => typeof x === "string"));
		return null;
	}

	async readInventory(): Promise<PluginVersion[]> {
		const root = this.pluginsDirAbs();
		let dirents: Array<{ name: string; isDirectory: () => boolean }>;
		try {
			dirents = await fsp.readdir(root, { withFileTypes: true });
		} catch {
			return [];
		}
		const enabled = this.enabledPluginIds();
		const out: PluginVersion[] = [];
		for (const ent of dirents) {
			if (!ent.isDirectory()) continue;
			if (ent.name === this.manifest.id) continue;
			const dir = path.join(root, ent.name);
			let manifest: { id?: string; version?: string };
			try {
				manifest = JSON.parse(await fsp.readFile(path.join(dir, "manifest.json"), "utf8")) as {
					id?: string;
					version?: string;
				};
			} catch {
				continue;
			}
			if (!manifest.id || !manifest.version) continue;
			if (manifest.id === this.manifest.id) continue;
			out.push({
				id: manifest.id,
				version: manifest.version,
				folder: ent.name,
				enabled: enabled ? enabled.has(manifest.id) : true,
			});
		}
		return out.sort((a, b) => a.id.localeCompare(b.id));
	}

	async currentChanges(): Promise<PluginChange[]> {
		if (!Object.keys(this.data.knownPlugins).length) return [];
		return diffPluginVersions(this.data.knownPlugins, await this.readInventory());
	}

	async configFingerprint(): Promise<string> {
		const parts: string[] = [];
		for (const rel of CONFIG_FILES) {
			try {
				const st = await fsp.stat(path.join(this.configDirAbs(), rel));
				parts.push(`${rel}:${st.size}:${Math.round(st.mtimeMs)}`);
			} catch {
				parts.push(`${rel}:missing`);
			}
		}
		for (const dir of CONFIG_DIRS) {
			await this.collectStats(path.join(this.configDirAbs(), dir), dir, parts);
		}
		return hashText(parts.join("\n"));
	}

	private async collectStats(abs: string, rel: string, out: string[]): Promise<void> {
		let dirents: Array<{ name: string; isDirectory: () => boolean }>;
		try {
			dirents = await fsp.readdir(abs, { withFileTypes: true });
		} catch {
			out.push(`${rel}:missing`);
			return;
		}
		for (const ent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
			if (ent.name === ".git" || ent.name === "node_modules") continue;
			const childAbs = path.join(abs, ent.name);
			const childRel = `${rel}/${ent.name}`;
			if (ent.isDirectory()) {
				await this.collectStats(childAbs, childRel, out);
			} else {
				try {
					const st = await fsp.stat(childAbs);
					out.push(`${childRel}:${st.size}:${Math.round(st.mtimeMs)}`);
				} catch {
					out.push(`${childRel}:missing`);
				}
			}
		}
	}

	private appVersion(): string {
		const app = this.app as unknown as { version?: string; appVersion?: string };
		if (typeof app.version === "string" && app.version) return app.version;
		if (typeof app.appVersion === "string" && app.appVersion) return app.appVersion;
		// Obsidian 1.15 不再暴露 app.version；UA 里仍带 obsidian/1.15.1。
		const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
		const hit = /obsidian\/([\d.]+)/i.exec(ua);
		return hit?.[1] ?? "";
	}

	// ------------------------------------------------------------ 快照

	private snapshotDir(name: string): string {
		return path.join(this.backupRootAbs(), name);
	}

	private async uniqueSnapshotName(): Promise<string> {
		const base = snapshotStamp();
		for (let i = 0; i < 100; i++) {
			const name = i ? `${base}-${i}` : base;
			try {
				await fsp.access(this.snapshotDir(name));
			} catch {
				return name;
			}
		}
		return `${base}-${Date.now()}`;
	}

	async listSnapshots(): Promise<SnapshotInfo[]> {
		let dirents: Array<{ name: string; isDirectory: () => boolean }>;
		try {
			dirents = await fsp.readdir(this.backupRootAbs(), { withFileTypes: true });
		} catch {
			return [];
		}
		const out: SnapshotInfo[] = [];
		for (const ent of dirents) {
			if (!ent.isDirectory()) continue;
			const snapDir = this.snapshotDir(ent.name);
			try {
				const meta = JSON.parse(
					await fsp.readFile(path.join(snapDir, "meta.json"), "utf8"),
				) as SnapshotMeta;
				if (meta.format !== 1 || !Array.isArray(meta.entries)) continue;
				out.push({
					...meta,
					name: ent.name,
					snapshotDir: snapDir,
				});
			} catch {
				/* 没写完或用户手动放了目录：忽略 */
			}
		}
		return out.sort((a, b) => b.createdAt - a.createdAt || b.name.localeCompare(a.name));
	}

	async createSnapshot(
		reason: string,
		options: { prune?: boolean; pluginIds?: string[]; includePlugins?: boolean } = {},
	): Promise<SnapshotInfo> {
		if (this.snapshotBusy) throw new Error("已有快照任务正在进行");
		this.snapshotBusy = true;
		let snapDir = "";
		const entries: SnapshotEntry[] = [];
		try {
			const name = await this.uniqueSnapshotName();
			snapDir = this.snapshotDir(name);
			await fsp.mkdir(path.join(snapDir, "config"), { recursive: true });
			await fsp.mkdir(path.join(snapDir, "plugins"), { recursive: true });

			for (const rel of CONFIG_FILES) {
				const src = path.join(this.configDirAbs(), rel);
				const dest = path.join(snapDir, "config", rel);
				await this.copySnapshotFile(src, dest, `config/${rel}`, entries);
			}
			for (const dir of CONFIG_DIRS) {
				await this.copySnapshotTree(
					path.join(this.configDirAbs(), dir),
					path.join(snapDir, "config", dir),
					`config/${dir}`,
					entries,
				);
			}

			const plugins = options.includePlugins === false ? [] : await this.readInventory();
			const selected =
				options.pluginIds?.length
					? plugins.filter((p) => options.pluginIds?.includes(p.id) || options.pluginIds?.includes(p.folder))
					: plugins;
			for (const p of selected) {
				await this.copySnapshotTree(
					path.join(this.pluginsDirAbs(), p.folder),
					path.join(snapDir, "plugins", p.folder),
					`plugins/${p.folder}`,
					entries,
				);
			}

			const bytes = entries.reduce((n, e) => n + e.size, 0);
			const meta: SnapshotMeta = {
				format: 1,
				reason,
				createdAt: Date.now(),
				appVersion: this.appVersion(),
				plugins: Object.fromEntries(plugins.map((p) => [p.id, p.version])),
				entries,
				bytes,
				partial: selected.length !== plugins.length,
			};
			await fsp.writeFile(path.join(snapDir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
			if (options.prune !== false) await this.pruneSnapshots();
			return { ...meta, name, snapshotDir: snapDir };
		} catch (err) {
			await fsp.rm(snapDir, { recursive: true, force: true }).catch(() => {});
			throw err;
		} finally {
			this.snapshotBusy = false;
		}
	}

	private async copySnapshotFile(
		src: string,
		dest: string,
		rel: string,
		entries: SnapshotEntry[],
	): Promise<void> {
		let st;
		try {
			st = await fsp.stat(src);
		} catch {
			return;
		}
		if (!st.isFile()) return;
		await fsp.mkdir(path.dirname(dest), { recursive: true });
		await fsp.copyFile(src, dest);
		entries.push({ path: rel, size: st.size, sha256: await hashFile(dest, st.size) });
	}

	private async copySnapshotTree(
		src: string,
		dest: string,
		rel: string,
		entries: SnapshotEntry[],
	): Promise<void> {
		let dirents: Array<{ name: string; isDirectory: () => boolean }>;
		try {
			dirents = await fsp.readdir(src, { withFileTypes: true });
		} catch {
			return;
		}
		await fsp.mkdir(dest, { recursive: true });
		for (const ent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
			if (ent.name === ".git" || ent.name === "node_modules" || ent.name === BACKUP_DIR) continue;
			const childSrc = path.join(src, ent.name);
			// 自定义备份根若落在被拷贝的树里，跳过它，避免把正在写的快照再拷进快照。
			if (this.isPathInsideOrEqual(childSrc, this.backupRootAbs())) continue;
			const childDest = path.join(dest, ent.name);
			const childRel = `${rel}/${ent.name}`;
			if (ent.isDirectory()) {
				await this.copySnapshotTree(childSrc, childDest, childRel, entries);
			} else {
				await this.copySnapshotFile(childSrc, childDest, childRel, entries);
			}
		}
	}

	async pruneSnapshots(): Promise<void> {
		const snaps = await this.listSnapshots();
		// 至少保留一份更新前快照，避免刚回滚完就被下一轮修剪掉。
		const updateSnap = snaps.find((s) => s.reason.includes("更新前"));
		const protectedNames = new Set(updateSnap ? [updateSnap.name] : []);
		const candidates = snaps.filter((s) => !protectedNames.has(s.name));
		const budget = Math.max(1, this.data.maxSnapshots - protectedNames.size);
		for (const snap of snapshotsToPrune(candidates, budget)) {
			await fsp.rm(snap.snapshotDir, { recursive: true, force: true }).catch(() => {});
		}
	}

	async deleteSnapshot(snap: SnapshotInfo): Promise<void> {
		await fsp.rm(snap.snapshotDir, { recursive: true, force: true });
	}

	async verifySnapshot(snap: SnapshotInfo): Promise<{ checked: number; missing: number; mismatch: number }> {
		let checked = 0;
		let missing = 0;
		let mismatch = 0;
		for (const entry of snap.entries) {
			const abs = path.join(snap.snapshotDir, entry.path);
			checked++;
			try {
				const st = await fsp.stat(abs);
				if (st.size !== entry.size) {
					mismatch++;
					continue;
				}
				if ((await hashFile(abs, st.size)) !== entry.sha256) mismatch++;
			} catch {
				missing++;
			}
		}
		return { checked, missing, mismatch };
	}

	/** 恢复演练：复制到系统临时目录，再按同一份 meta 校验文件数和哈希。 */
	async drillSnapshot(snap: SnapshotInfo): Promise<{ checked: number; missing: number; mismatch: number }> {
		const temp = await fsp.mkdtemp(path.join(tmpdir(), "myobs-drill-"));
		try {
			await this.copyTree(snap.snapshotDir, temp);
			return await this.verifySnapshot({ ...snap, snapshotDir: temp });
		} finally {
			await fsp.rm(temp, { recursive: true, force: true }).catch(() => {});
		}
	}

	private async copyTree(src: string, dest: string): Promise<void> {
		let entries: Array<{ name: string; isDirectory: () => boolean }>;
		try {
			entries = await fsp.readdir(src, { withFileTypes: true });
		} catch {
			return;
		}
		await fsp.mkdir(dest, { recursive: true });
		for (const ent of entries) {
			const from = path.join(src, ent.name);
			const to = path.join(dest, ent.name);
			if (ent.isDirectory()) await this.copyTree(from, to);
			else await fsp.copyFile(from, to);
		}
	}

	private snapshotEntryToVault(rel: string): string | null {
		const parts = rel.split("/");
		if (parts.some((p) => !p || p === "." || p === "..")) return null;
		if (parts[0] === "config") return path.join(this.configDirAbs(), ...parts.slice(1));
		if (parts[0] === "plugins") return path.join(this.pluginsDirAbs(), ...parts.slice(1));
		return null;
	}

	async restoreSnapshot(snap: SnapshotInfo): Promise<{ restored: number; skipped: number }> {
		// 先给当前状态留一份，误点也能退回。
		await this.createSnapshot("回滚前自动备份", { prune: false }).catch((err: unknown) => {
			console.warn("[maintenance] pre-restore snapshot failed", err);
		});
		let restored = 0;
		let skipped = 0;
		for (const entry of snap.entries) {
			const dest = this.snapshotEntryToVault(entry.path);
			if (!dest) {
				skipped++;
				continue;
			}
			const src = path.join(snap.snapshotDir, entry.path);
			try {
				await fsp.mkdir(path.dirname(dest), { recursive: true });
				await fsp.copyFile(src, dest);
				restored++;
			} catch (err) {
				console.warn("[maintenance] restore failed", entry.path, err);
				skipped++;
			}
		}
		await this.pruneSnapshots();
		return { restored, skipped };
	}

	async rollbackLatest(): Promise<SnapshotInfo | null> {
		const snaps = await this.listSnapshots();
		const latest = snaps[0];
		if (!latest) return null;
		await this.restoreSnapshot(latest);
		return latest;
	}

	/** 安全模式横幅优先回到更新前快照，而不是更新失败后自动建的基线。 */
	async rollbackBeforeUpdate(): Promise<SnapshotInfo | null> {
		const snaps = await this.listSnapshots();
		const target = snaps.find((s) => s.reason.includes("更新前")) ?? snaps[0];
		if (!target) return null;
		await this.restoreSnapshot(target);
		return target;
	}

	async backupNow(): Promise<void> {
		try {
			const snap = await this.createSnapshot("手动快照");
			new Notice(`已创建配置快照：${snap.name}（${formatBytes(snap.bytes)}）`);
		} catch (err) {
			new Notice(`创建配置快照失败：${(err as Error).message}`);
		}
	}

	async verifyLatest(): Promise<void> {
		const [latest] = await this.listSnapshots();
		if (!latest) {
			new Notice("还没有可校验的快照");
			return;
		}
		const result = await this.verifySnapshot(latest);
		new Notice(
			result.missing || result.mismatch
				? `快照校验失败：缺失 ${result.missing}，哈希不符 ${result.mismatch}`
				: `快照校验通过：${result.checked} 个文件全部一致`,
		);
	}

	// ------------------------------------------------------------ 自动基线

	private async autoCheck(): Promise<void> {
		this.data.lastCheckAt = Date.now();
		if (!this.data.autoSnapshot || this.isSafeMode()) {
			// 关闭自动快照时不扫描插件清单/配置指纹，避免每次启动都做无用 I/O。
			await this.save();
			return;
		}
		const [inventory, fingerprint, snaps] = await Promise.all([
			this.readInventory(),
			this.configFingerprint(),
			this.listSnapshots(),
		]);
		const changes = diffPluginVersions(this.data.knownPlugins, inventory);
		const appChanged = !!this.data.knownAppVersion && this.data.knownAppVersion !== this.appVersion();
		const configChanged =
			!!this.data.configFingerprint && this.data.configFingerprint !== fingerprint;
		const needsBaseline = snaps.length === 0;
		const needsNew = changes.length > 0 || appChanged || configChanged;

		if (!needsBaseline && !needsNew) {
			await this.save();
			return;
		}

		try {
			const reason = needsBaseline
				? "初始可用基线"
				: changes.length
					? "插件更新后的可用基线"
					: appChanged
						? "Obsidian 更新后的可用基线"
						: "配置变更后的可用基线";
			await this.createSnapshot(reason);
			this.data.knownPlugins = Object.fromEntries(inventory.map((p) => [p.id, p.version]));
			this.data.knownAppVersion = this.appVersion();
			this.data.configFingerprint = fingerprint;
			await this.save();
			console.info(`[maintenance] baseline snapshot: ${reason}`);
		} catch (err) {
			console.warn("[maintenance] auto baseline failed", err);
			await this.save();
		}
	}

	// ------------------------------------------------------------ 挂载 / 同步

	private virtualTree(): VirtualTreeLike | null {
		const host = this.pluginTable()[this.manifest.id] as
			| { live?: Map<string, unknown> }
			| undefined;
		const live = host?.live?.get?.("virtual-tree") as VirtualTreeLike | undefined;
		const vt = (live ?? this.pluginTable()["virtual-tree"]) as VirtualTreeLike | undefined;
		return vt && typeof vt.virtualTreeSettings === "function" ? vt : null;
	}

	private async pathExists(abs: string): Promise<boolean> {
		try {
			await fsp.access(abs);
			return true;
		} catch {
			return false;
		}
	}

	async scanMounts(): Promise<MountHealth[]> {
		const vt = this.virtualTree();
		const mounts = vt?.virtualTreeSettings?.().externalMounts ?? [];
		const out: MountHealth[] = [];
		for (const m of mounts) {
			const kind = m.kind ?? "external";
			const paths =
				kind === "merged" && Array.isArray(m.sources) && m.sources.length
					? m.sources
					: [m.path];
			const exists: Array<boolean | null> = [];
			for (const p of paths) {
				if (kind === "remote" || /^[a-z][\w+.-]*:\/\//i.test(p)) {
					exists.push(null);
				} else if (kind === "vault") {
					exists.push(await this.app.vault.adapter.exists(p));
				} else {
					exists.push(await this.pathExists(this.absFromVault(p)));
				}
			}
			const state = mountState(m.enabled !== false, kind, exists);
			const known = exists.filter((v): v is boolean => v !== null);
			const live = known.filter(Boolean).length;
			let volumeOffline = false;
			if (kind !== "remote") {
				for (let i = 0; i < paths.length; i++) {
					const p = paths[i];
					if (!p || exists[i] !== false) continue;
					const root = path.parse(this.absFromVault(p)).root;
					if (root && !(await this.pathExists(root))) volumeOffline = true;
				}
			}
			const detail =
				state === "remote"
					? "远端挂载，本地路径不可检查"
					: volumeOffline
						? "所在磁盘/外接盘当前不可用"
						: kind === "merged"
							? `${live}/${known.length} 个来源可用`
							: m.path || "(空路径)";
			out.push({
				id: m.id,
				label: m.label || path.basename(m.path) || m.id,
				kind,
				enabled: m.enabled !== false,
				path: m.path,
				sources: paths.length,
				state,
				detail,
			});
		}
		return out;
	}

	async toggleMount(id: string): Promise<boolean> {
		const vt = this.virtualTree();
		const settings = vt?.virtualTreeSettings?.();
		const mount = settings?.externalMounts?.find((m) => m.id === id);
		if (!mount) return false;
		mount.enabled = mount.enabled === false;
		await vt?.saveSettings?.();
		vt?.refreshMounts?.();
		return true;
	}

	private findSyncEngineStatus(se: unknown): Record<string, unknown> | null {
		const ctx = (se as {
			context?: { allModules?: Iterable<unknown>; __getModule__?: (cls: unknown) => unknown };
		}).context;
		if (!ctx?.allModules || typeof ctx.__getModule__ !== "function") return null;
		try {
			for (const cls of ctx.allModules) {
				const inst = ctx.__getModule__(cls) as Record<string, unknown> | undefined;
				if (inst && typeof inst.lastSyncTime === "number") return inst;
			}
		} catch {
			/* 运行态结构变化：当作没有状态接口 */
		}
		return null;
	}

	private async scanSync(): Promise<SyncHealth[]> {
		const plugins = this.pluginTable();
		const out: SyncHealth[] = [];

		const tm = plugins["time-machine"] as
			| { scanConflicts?: () => Array<{ path: string }> }
			| undefined;
		if (tm && typeof tm.scanConflicts === "function") {
			let conflicts = 0;
			try {
				conflicts = tm.scanConflicts().length;
			} catch {
				/* ignore */
			}
			out.push({
				id: "conflicts",
				name: "同步冲突副本",
				state: conflicts ? "warn" : "ok",
				detail: conflicts ? `${conflicts} 个冲突副本待处理` : "没有发现冲突副本",
			});
		}

		const git = plugins["obsidian-git"] as
			| {
					gitManager?: {
						getLastCommitTime?: () => Promise<Date | undefined>;
						status?: () => Promise<{
							staged?: unknown[];
							changed?: unknown[];
							stagedOutsideVault?: number;
						}>;
						getUnpushedCommits?: () => Promise<number>;
					};
			  }
			| undefined;
		if (git) {
			try {
				const last = await git.gitManager?.getLastCommitTime?.();
				const status = await git.gitManager?.status?.();
				const pending =
					(status?.staged?.length ?? 0) +
					(status?.changed?.length ?? 0) +
					(status?.stagedOutsideVault ?? 0);
				const unpushed = (await git.gitManager?.getUnpushedCommits?.()) ?? 0;
				out.push({
					id: "obsidian-git",
					name: "Obsidian Git",
					state: pending || unpushed ? "warn" : last ? "ok" : "unknown",
					detail:
						pending || unpushed
							? `待提交 ${pending} · 未推送 ${unpushed}`
							: last
								? "工作区干净"
								: "没有提交记录",
					lastSync: last?.getTime(),
					pending,
				});
			} catch (err) {
				out.push({
					id: "obsidian-git",
					name: "Obsidian Git",
					state: "warn",
					detail: `读取 Git 状态失败：${(err as Error).message}`,
				});
			}
		}

		const se = plugins["sync-engine"];
		if (se) {
			const status = this.findSyncEngineStatus(se);
			if (status) {
				const last = typeof status.lastSyncTime === "number" ? status.lastSyncTime : 0;
				const failure = typeof status.lastFailure === "string" ? status.lastFailure : "";
				const stage =
					typeof status.syncStage === "function"
						? String((status.syncStage as () => unknown)())
						: "";
				const syncing = !!stage && stage !== "none";
				out.push({
					id: "sync-engine",
					name: "Sync Engine",
					state: failure ? "warn" : syncing ? "unknown" : last ? "ok" : "unknown",
					detail: failure
						? `上次同步失败：${failure}`
						: syncing
							? `同步中（${stage}）`
							: last
								? "最近一次同步已完成"
								: "尚未同步",
					lastSync: last || undefined,
				});
			} else {
				out.push({
					id: "sync-engine",
					name: "Sync Engine",
					state: "unknown",
					detail: "已启用，但当前运行态没有暴露同步状态",
				});
			}
		}

		for (const [id, name] of [
			["livesync", "LiveSync"],
			["easy-sync", "EasySync"],
		] as const) {
			if (plugins[id]) {
				out.push({
					id,
					name,
					state: "unknown",
					detail: "已启用；详细进度请打开它的同步面板",
				});
			}
		}

		if (typeof navigator !== "undefined" && navigator.onLine === false) {
			out.push({
				id: "network",
				name: "网络",
				state: "warn",
				detail: "系统报告当前离线",
			});
		}
		return out;
	}

	// ------------------------------------------------------------ 空间管家

	private async du(abs: string): Promise<number> {
		let total = 0;
		let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>;
		try {
			entries = await fsp.readdir(abs, { withFileTypes: true });
		} catch {
			return 0;
		}
		for (const ent of entries) {
			const child = path.join(abs, ent.name);
			if (ent.isDirectory()) {
				total += await this.du(child);
			} else if (ent.isFile()) {
				try {
					total += (await fsp.stat(child)).size;
				} catch {
					/* 文件刚好被清理 */
				}
			}
		}
		return total;
	}

	private async freeDiskBytes(): Promise<number | null> {
		const withStatfs = fsp as unknown as {
			statfs?: (p: string) => Promise<{ bavail?: number; bsize?: number }>;
		};
		if (!withStatfs.statfs) return null;
		try {
			const st = await withStatfs.statfs(this.vaultBase());
			const free = Number(st.bavail) * Number(st.bsize);
			return Number.isFinite(free) ? free : null;
		} catch {
			return null;
		}
	}

	private async sumPluginData(): Promise<number> {
		let total = 0;
		let entries: Array<{ name: string; isDirectory: () => boolean }>;
		try {
			entries = await fsp.readdir(this.pluginsDirAbs(), { withFileTypes: true });
		} catch {
			return 0;
		}
		for (const ent of entries) {
			if (!ent.isDirectory()) continue;
			try {
				total += (await fsp.stat(path.join(this.pluginsDirAbs(), ent.name, "data.json"))).size;
			} catch {
				/* 没 data.json 的插件 */
			}
		}
		return total;
	}

	private async cacheBytes(): Promise<number> {
		let total = 0;
		for (const rel of ["cache", "Cache", "Code Cache", "GPUCache"]) {
			total += await this.du(path.join(this.configDirAbs(), rel));
		}
		return total;
	}

	private lintOrphans(sized: SpaceFile[]): SpaceFile[] {
		const lint = this.moduleInstance<{
			lastResult?: { issues?: Array<{ rule?: string; path?: string }> } | null;
		}>("vault-lint");
		const known = new Map(sized.map((f) => [f.path, f]));
		const out: SpaceFile[] = [];
		for (const issue of lint?.lastResult?.issues ?? []) {
			if (issue.rule !== "orphan-attachment" || !issue.path) continue;
			// 维护中心自己生成的报告/配置包是独立交付物，不按孤立附件处理。
			if (issue.path.startsWith("维护中心/")) continue;
			const file = known.get(issue.path);
			if (file) out.push(file);
		}
		return out.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path));
	}

	async scanSpace(): Promise<SpaceReport> {
		const all = this.app.vault.getFiles();
		const sized: SpaceFile[] = all.map((f) => ({
			path: f.path,
			size: f.stat?.size ?? 0,
			ext: f.extension ?? "",
		}));
		const notes = sized.filter((f) => f.ext === "md");
		const attachments = sized.filter((f) => f.ext !== "md");
		const noteBytes = notes.reduce((n, f) => n + f.size, 0);
		const attachmentBytes = attachments.reduce((n, f) => n + f.size, 0);
		const totalBytes = sized.reduce((n, f) => n + f.size, 0);

		const duplicateGroups: DuplicateGroup[] = [];
		const candidates = attachments.filter((f) => f.size >= 1024);
		for (const group of sameSizeGroups(candidates)) {
			const byHash = new Map<string, SpaceFile[]>();
			for (const f of group) {
				try {
					const hash = await hashFile(path.join(this.vaultBase(), f.path), f.size);
					const row = byHash.get(hash) ?? [];
					row.push(f);
					byHash.set(hash, row);
				} catch {
					/* 读不到就不算重复，避免误删 */
				}
			}
			for (const [hash, files] of byHash) {
				if (files.length < 2) continue;
				const paths = files.map((f) => f.path).sort();
				duplicateGroups.push({
					size: files[0].size,
					hash,
					paths,
					wasted: files[0].size * (files.length - 1),
				});
			}
		}
		duplicateGroups.sort((a, b) => b.wasted - a.wasted || a.paths[0].localeCompare(b.paths[0]));

		const trashBytes = await this.du(this.absFromVault("_trash"));
		const backupBytes = await this.du(this.backupRootAbs());
		const cacheBytesTotal = await this.cacheBytes();
		const pluginDataBytes = await this.sumPluginData();
		const freeBytes = await this.freeDiskBytes();
		const report: SpaceReport = {
			scannedAt: Date.now(),
			files: sized.length,
			notes: notes.length,
			noteBytes,
			attachments: attachments.length,
			attachmentBytes,
			totalBytes,
			freeBytes,
			trashBytes,
			backupBytes,
			cacheBytes: cacheBytesTotal,
			pluginDataBytes,
			folders: summarizeFolders(sized),
			exts: summarizeExtensions(sized),
			largest: [...sized].sort((a, b) => b.size - a.size).slice(0, 40),
			zero: sized.filter((f) => f.size === 0).sort((a, b) => a.path.localeCompare(b.path)),
			orphans: this.lintOrphans(sized),
			duplicates: duplicateGroups,
		};
		this.data.lastSpaceAt = report.scannedAt;
		this.data.lastSpaceBytes = report.totalBytes;
		this.data.lastSpaceFree = report.freeBytes;
		await this.save();
		return report;
	}

	async trashFiles(paths: string[]): Promise<{ done: number; skipped: number }> {
		let done = 0;
		let skipped = 0;
		for (const p of paths) {
			const file = this.app.vault.getAbstractFileByPath(p);
			if (!file) {
				skipped++;
				continue;
			}
			try {
				await this.app.vault.trash(file, true);
				done++;
			} catch (err) {
				console.warn("[maintenance] trash failed", p, err);
				skipped++;
			}
		}
		return { done, skipped };
	}

	async trashDuplicateGroup(group: DuplicateGroup): Promise<{ done: number; skipped: number }> {
		// 保留按路径排序后的第一份，其余移入系统回收站；不直接永久删除。
		return this.trashFiles(group.paths.slice(1));
	}

	// ------------------------------------------------------------ 重复文件

	/** 单文件哈希上限：再大的文件扫描像卡死，直接跳过并在结果里说明。 */
	private static readonly MAX_DEDUPE_BYTES = 2 * 1024 * 1024 * 1024;

	private dedupeCancel = false;

	cancelDedupe(): void {
		this.dedupeCancel = true;
	}

	/**
	 * 找内容相同的文件：先按体积分组排除绝大多数候选，再对同尺寸文件逐个
	 * 流式 SHA-256。只读文件，不会移动或删除任何东西。
	 */
	/**
	 * 同一 inode 的多条路径归为一组物理副本，组内把 pickKeeper 选中的路径排第一。
	 * Windows 下 dev 是卷序列号、ino 是文件索引，NTFS 硬链接会落到同一组。
	 */
	private async physicalCopies(entries: DedupeEntry[]): Promise<DedupeEntry[][]> {
		const base = this.vaultBase();
		const stats = await mapLimit(entries, 32, async (entry) => {
			try {
				return await fsp.stat(path.join(base, entry.path));
			} catch {
				// 读不到 stat 就按路径单算，后面哈希会记为读取失败。
				return null;
			}
		});
		const map = new Map<string, DedupeEntry[]>();
		entries.forEach((entry, index) => {
			const stat = stats[index];
			const key = stat ? `${stat.dev}:${stat.ino}` : `path:${entry.path}`;
			const row = map.get(key) ?? [];
			row.push(entry);
			map.set(key, row);
		});
		const out: DedupeEntry[][] = [];
		for (const row of map.values()) {
			const keeper = pickKeeper(row);
			row.sort((a, b) =>
				a.path === keeper ? -1 : b.path === keeper ? 1 : a.path.localeCompare(b.path),
			);
			out.push(row);
		}
		return out;
	}

	async scanDuplicates(
		options: DedupeOptions,
		onProgress?: (done: number, total: number) => void,
	): Promise<DedupeReport> {
		this.dedupeCancel = false;
		const files: DedupeEntry[] = this.app.vault.getFiles().map((file) => ({
			path: file.path,
			size: file.stat?.size ?? 0,
			mtime: file.stat?.mtime ?? 0,
			ext: file.extension ?? "",
		}));
		const candidates = dedupeCandidates(files, options);
		const sized = sameSizeGroups(candidates);
		const total = sized.reduce((n, group) => n + group.length, 0);

		const groups: DedupeGroup[] = [];
		let done = 0;
		let skippedLarge = 0;
		let unreadable = 0;
		let lastReport = 0;
		const reportProgress = (force = false): void => {
			const now = Date.now();
			if (!force && now - lastReport < 120) return;
			lastReport = now;
			onProgress?.(done, total);
		};

		for (const sizeGroup of sized) {
			if (this.dedupeCancel) break;
			// 硬链接的多条路径共用 inode，只算一份物理副本，避免把已合并的组又报出来。
			const physical = await this.physicalCopies(sizeGroup);
			if (physical.length < 2) {
				done += sizeGroup.length;
				reportProgress();
				continue;
			}
			const byHash = new Map<string, DedupeEntry[]>();
			// 小文件读内存、大文件走流，再限 4 路并发；SSD 上通常能快 2 倍以上。
			await mapLimit(physical, 4, async (copies) => {
				if (this.dedupeCancel) return;
				const file = copies[0];
				if (file.size > MaintenancePlugin.MAX_DEDUPE_BYTES) {
					skippedLarge += copies.length;
					done += copies.length;
					reportProgress();
					return;
				}
				try {
					const hash = await hashFile(path.join(this.vaultBase(), file.path), file.size);
					const row = byHash.get(hash) ?? [];
					row.push(file);
					byHash.set(hash, row);
				} catch {
					// 读不到的文件不参与比对，避免把不可读当成重复。
					unreadable += copies.length;
				}
				done += copies.length;
				reportProgress();
			});
			for (const [hash, entries] of byHash) {
				if (entries.length < 2) continue;
				const keeper = pickKeeper(entries);
				const ordered = [...entries].sort((a, b) =>
					a.path === keeper ? -1 : b.path === keeper ? 1 : a.path.localeCompare(b.path),
				);
				groups.push({
					hash,
					size: entries[0].size,
					entries: ordered,
					keeper,
					wasted: entries[0].size * (entries.length - 1),
				});
			}
		}
		reportProgress(true);

		groups.sort((a, b) => b.wasted - a.wasted || a.entries[0].path.localeCompare(b.entries[0].path));
		const scopeFiles = dedupeScopeFiles(files, options);
		const sameName: SameNameGroup[] = options.sameName
			? sameNameGroups(scopeFiles).map((group) => ({
					name: group[0].path.split("/").pop() ?? group[0].path,
					entries: group,
				}))
			: [];
		return {
			scannedAt: Date.now(),
			options: { ...options },
			candidates: candidates.length,
			hashed: done,
			skippedLarge,
			unreadable,
			cancelled: this.dedupeCancel,
			patternError: dedupePatternError(options),
			groups,
			sameName,
		};
	}

	/** 保留指定的一份，其余移入系统回收站。 */
	async keepDuplicate(group: DedupeGroup, keepPath: string): Promise<{ done: number; skipped: number }> {
		const others = group.entries.filter((entry) => entry.path !== keepPath).map((entry) => entry.path);
		if (!others.length) return { done: 0, skipped: 0 };
		return this.trashFiles(others);
	}

	/**
	 * 把组内其余副本换成指向保留份的硬链接，只省磁盘、不删路径。
	 * 跨卷或读取失败会跳过；已经是同一 inode 的记为 same。
	 */
	async linkDuplicates(
		group: DedupeGroup,
		keepPath: string,
	): Promise<{ done: number; same: number; cross: number; failed: number; resolved: string[] }> {
		const base = this.vaultBase();
		const keeperAbs = path.join(base, keepPath);
		const result = { done: 0, same: 0, cross: 0, failed: 0, resolved: [] as string[] };
		let keeper: Awaited<ReturnType<typeof fsp.stat>>;
		try {
			keeper = await fsp.stat(keeperAbs);
		} catch {
			result.failed = Math.max(0, group.entries.length - 1);
			return result;
		}
		for (const entry of group.entries) {
			if (entry.path === keepPath) continue;
			const targetAbs = path.join(base, entry.path);
			try {
				const target = await fsp.stat(targetAbs);
				if (target.dev !== keeper.dev) {
					result.cross++;
					continue;
				}
				if (target.ino === keeper.ino) {
					result.same++;
					result.resolved.push(entry.path);
					continue;
				}
				await this.replaceWithHardlink(keeperAbs, targetAbs);
				result.done++;
				result.resolved.push(entry.path);
			} catch {
				result.failed++;
			}
		}
		return result;
	}

	/** 先备份原名再把硬链接放到目标路径；链接失败会还原，避免丢文件。 */
	private async replaceWithHardlink(keeperAbs: string, targetAbs: string): Promise<void> {
		const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
		const backup = `${targetAbs}.myobs-hl-${stamp}`;
		await fsp.rename(targetAbs, backup);
		try {
			await fsp.link(keeperAbs, targetAbs);
		} catch (err) {
			await fsp.rename(backup, targetAbs).catch(() => undefined);
			throw err;
		}
		await fsp.rm(backup, { force: true }).catch(() => undefined);
	}

	// ------------------------------------------------------------ 同步 / 健康汇总

	async scanHealth(): Promise<{ mounts: MountHealth[]; sync: SyncHealth[] }> {
		const result = { mounts: await this.scanMounts(), sync: await this.scanSync() };
		for (const s of result.sync) {
			if (s.id === "sync-engine" && s.state === "ok" && s.lastSync && Date.now() - s.lastSync > 86_400_000) {
				s.state = "warn";
				s.detail = `超过 24 小时没有成功同步（上次 ${formatTime(s.lastSync)}）`;
			}
		}
		this.data.lastHealthAt = Date.now();
		this.data.lastHealthWarn =
			result.mounts.filter((m) => m.enabled && (m.state === "missing" || m.state === "partial")).length +
			result.sync.filter((s) => s.state === "warn").length;
		const latest = result.sync
			.map((s) => s.lastSync ?? 0)
			.filter((n) => n > 0)
			.sort((a, b) => b - a)[0];
		this.data.lastSyncAt = latest;
		this.data.lastSyncState = result.sync.some((s) => s.state === "warn")
			? "warn"
			: result.sync.length
				? "ok"
				: "off";
		await this.save();
		return result;
	}

	// ------------------------------------------------------------ 定期保养

	private moduleInstance<T>(id: string): T | null {
		const host = this.pluginTable()[this.manifest.id] as
			| { live?: Map<string, unknown> }
			| undefined;
		const live = host?.live?.get?.(id) as T | undefined;
		return (live ?? (this.pluginTable()[id] as T | undefined)) ?? null;
	}

	private async checkPlan(): Promise<void> {
		const plan = this.data.plan;
		if (!plan.enabled || this.planBusy) return;
		const now = Date.now();
		if (!this.data.planNextAt) {
			this.data.planNextAt = nextPlanRun(plan, now);
			await this.save();
			return;
		}
		if (now < this.data.planNextAt) return;
		// 只在用户至少两分钟没操作时跑；到点但正在用，就等下一个检查周期。
		if (now - this.lastActivityAt < 120_000) return;
		await this.runPlan(false);
	}

	async runPlan(manual: boolean): Promise<void> {
		if (this.planBusy) return;
		this.planBusy = true;
		const plan = this.data.plan;
		const tasks: PlanTasks = plan.tasks;
		const lines: string[] = [];
		const failures: string[] = [];
		const startedAt = new Date();
		const result = (label: string, value: string): void => {
			lines.push(`- ${label}：${value}`);
		};
		try {
			lines.push(`# 维护中心保养报告`, "", `- 时间：${startedAt.toLocaleString()}`, `- 计划：${planLabel(plan)}`, "");

			if (tasks.backup) {
				try {
					const snap = await this.createSnapshot("定期保养", { prune: false });
					result("配置快照", `${snap.name}（${formatBytes(snap.bytes)}）`);
				} catch (err) {
					failures.push(`配置快照失败：${(err as Error).message}`);
				}
			}
			if (tasks.prune) {
				try {
					await this.pruneSnapshots();
					result("修剪快照", `保留最近 ${this.data.maxSnapshots} 份`);
				} catch (err) {
					failures.push(`修剪快照失败：${(err as Error).message}`);
				}
			}
			if (tasks.trash) {
				try {
					const trash = this.moduleInstance<{
						data?: { retentionDays?: number };
						scan?: () => Promise<Array<{ at: number; dir: string }>>;
						purge?: (entry: { at: number; dir: string }) => Promise<boolean>;
					}>("trash");
					const days = Math.max(1, Number(trash?.data?.retentionDays) || 30);
					const entries = (await trash?.scan?.()) ?? [];
					const expired = entries.filter((e) => e.at > 0 && Date.now() - e.at > days * 86_400_000);
					let purged = 0;
					for (const e of expired) if (await trash?.purge?.(e)) purged++;
					result("回收站", expired.length ? `清理 ${purged}/${expired.length} 个过期归档` : "没有过期归档");
				} catch (err) {
					failures.push(`清理回收站失败：${(err as Error).message}`);
				}
			}
			if (tasks.lint) {
				try {
					const lint = this.moduleInstance<{
						scan?: () => Promise<{ issues?: unknown[]; counts?: Record<string, number> } | null>;
					}>("vault-lint");
					const scan = (await lint?.scan?.()) ?? null;
					const count = scan?.issues?.length ?? 0;
					result("库巡检", scan ? `${count} 条问题` : "巡检模块未运行，已跳过");
				} catch (err) {
					failures.push(`库巡检失败：${(err as Error).message}`);
				}
			}
			if (tasks.drill) {
				try {
					const last = this.data.lastDrillAt ?? 0;
					if (Date.now() - last < 25 * 86_400_000) {
						result("恢复演练", "未满 25 天，跳过");
					} else {
						const snaps = await this.listSnapshots();
						const targetSnap = snaps.find((s) => s.reason.includes("更新前")) ?? snaps[0];
						if (!targetSnap) {
							result("恢复演练", "没有可校验快照");
						} else {
							const check = await this.drillSnapshot(targetSnap);
							if (check.missing || check.mismatch) {
								throw new Error(`${targetSnap.name}：缺失 ${check.missing}、哈希不符 ${check.mismatch}`);
							}
							this.data.lastDrillAt = Date.now();
							result("恢复演练", `${targetSnap.name} · ${check.checked} 文件通过`);
						}
					}
				} catch (err) {
					failures.push(`恢复演练失败：${(err as Error).message}`);
				}
			}
			if (tasks.space) {
				try {
					const space = await this.scanSpace();
					result(
						"空间",
						`${formatBytes(space.totalBytes)} · 附件 ${formatBytes(space.attachmentBytes)} · 可清理重复 ${formatBytes(space.duplicates.reduce((n, d) => n + d.wasted, 0))}`,
					);
				} catch (err) {
					failures.push(`空间扫描失败：${(err as Error).message}`);
				}
			}
			if (failures.length) {
				lines.push("", "## 失败", "");
				for (const f of failures) lines.push(`- ${f}`);
			}
			if (tasks.report) {
				try {
					const path = await this.writeMaintenanceReport(lines);
					result("报告", path);
				} catch (err) {
					failures.push(`写报告失败：${(err as Error).message}`);
				}
			}
			this.data.planLastAt = startedAt.getTime();
			this.data.planLastResult = failures.length
				? `失败：${failures.join("；")}`
				: "全部完成";
			this.data.planNextAt = nextPlanRun(plan, Date.now());
			await this.save();
			if (manual) {
				new Notice(
					failures.length
						? `保养完成，${failures.length} 项失败，详情见维护中心`
						: `保养完成：${this.data.planLastResult}`,
				);
			}
		} finally {
			this.planBusy = false;
		}
	}

	private async writeMaintenanceReport(lines: string[]): Promise<string> {
		const folder = "维护中心";
		if (!(await this.app.vault.adapter.exists(folder))) {
			await this.app.vault.createFolder(folder).catch(() => {});
		}
		const base = `${folder}/保养报告-${snapshotStamp(new Date())}`;
		let target = `${base}.md`;
		for (let i = 1; i < 100; i++) {
			if (!(await this.app.vault.adapter.exists(target))) break;
			target = `${base}-${i}.md`;
		}
		await this.app.vault.create(target, lines.join("\n"));
		return target;
	}

	// ------------------------------------------------------------ 设备配置

	private async readConfigTree(abs: string, rel: string): Promise<Record<string, string>> {
		const out: Record<string, string> = {};
		let entries: Array<{ name: string; isDirectory: () => boolean }>;
		try {
			entries = await fsp.readdir(abs, { withFileTypes: true });
		} catch {
			return out;
		}
		for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			const childAbs = path.join(abs, ent.name);
			const childRel = `${rel}/${ent.name}`;
			if (ent.isDirectory()) {
				Object.assign(out, await this.readConfigTree(childAbs, childRel));
			} else {
				try {
					out[childRel] = await fsp.readFile(childAbs, "utf8");
				} catch {
					/* 二进制/读不到的文件跳过 */
				}
			}
		}
		return out;
	}

	async exportDevicePack(): Promise<string> {
		const config: Record<string, unknown> = {};
		for (const rel of CONFIG_FILES) {
			try {
				const text = await fsp.readFile(path.join(this.configDirAbs(), rel), "utf8");
				try {
					config[rel] = JSON.parse(text);
				} catch {
					config[rel] = text;
				}
			} catch {
				/* 缺文件不塞 null，导入方按不存在处理 */
			}
		}
		const trees = await Promise.all(
			CONFIG_DIRS.map(async (dir) => [dir, await this.readConfigTree(path.join(this.configDirAbs(), dir), dir)] as const),
		);
		const pack = {
			format: 1,
			kind: "myobsidian-config-pack",
			exportedAt: new Date().toISOString(),
			appVersion: this.appVersion(),
			plugins: await this.readInventory(),
			config,
			trees: Object.fromEntries(trees),
			note: "不含社区插件 data.json / API key；仅插件版本、核心配置、主题与 snippets。",
		};
		const folder = "维护中心";
		if (!(await this.app.vault.adapter.exists(folder))) {
			await this.app.vault.createFolder(folder).catch(() => {});
		}
		const base = `${folder}/配置包-${snapshotStamp(new Date())}`;
		let target = `${base}.json`;
		for (let i = 1; i < 100; i++) {
			if (!(await this.app.vault.adapter.exists(target))) break;
			target = `${base}-${i}.json`;
		}
		await this.app.vault.create(target, JSON.stringify(pack, null, 2));
		return target;
	}

	currentAppVersion(): string {
		return this.appVersion();
	}

	async comparePack(pack: ConfigPack): Promise<PackCompare> {
		const current = await this.readInventory();
		const previous: Record<string, string> = {};
		for (const p of pack.plugins ?? []) if (p.id && p.version) previous[p.id] = p.version;
		const packEnabled = new Map((pack.plugins ?? []).map((p) => [p.id, p.enabled]));
		const enabledChanges: string[] = [];
		for (const p of current) {
			if (packEnabled.has(p.id) && packEnabled.get(p.id) !== p.enabled) {
				enabledChanges.push(`${p.id}：${p.enabled ? "本机启用" : "本机停用"} / 配置包${packEnabled.get(p.id) ? "启用" : "停用"}`);
			}
		}
		const configChanged: string[] = [];
		for (const rel of CONFIG_FILES) {
			if (!(rel in (pack.config ?? {}))) continue;
			try {
				const raw = await fsp.readFile(path.join(this.configDirAbs(), rel), "utf8");
				const currentValue = (() => {
					try {
						return JSON.parse(raw) as unknown;
					} catch {
						return raw;
					}
				})();
				if (JSON.stringify(currentValue) !== JSON.stringify(pack.config?.[rel])) configChanged.push(rel);
			} catch {
				configChanged.push(rel);
			}
		}
		const treeChanged: string[] = [];
		for (const dir of CONFIG_DIRS) {
			const packTree = pack.trees?.[dir] ?? {};
			const local = await this.readConfigTree(path.join(this.configDirAbs(), dir), dir);
			const keys = new Set([...Object.keys(packTree), ...Object.keys(local)]);
			for (const key of keys) if (packTree[key] !== local[key]) treeChanged.push(key);
		}
		return {
			appChanged: !!pack.appVersion && pack.appVersion !== this.appVersion(),
			pluginChanges: diffPluginVersions(previous, current),
			enabledChanges,
			configChanged,
			treeChanged,
			packPlugins: pack.plugins?.length ?? 0,
		};
	}

	/** 以配置包为准覆盖核心配置、主题与 snippets；覆盖前自动快照。 */
	async applyPack(pack: ConfigPack): Promise<{ files: number; trees: number }> {
		if (pack.kind !== "myobsidian-config-pack" || !pack.config) {
			throw new Error("不是有效的 My Obsidian 配置包");
		}
		await this.createSnapshot("应用配置包前", { prune: false });
		let files = 0;
		const installed = new Set((await this.readInventory()).map((p) => p.id));
		for (const rel of CONFIG_FILES) {
			if (!(rel in pack.config)) continue;
			let value = pack.config[rel];
			if (rel === "community-plugins.json" && Array.isArray(value)) {
				// 别把另一台设备独有的插件写进启用表：本机没装，启用只会报错。
				value = value.filter((id): id is string => typeof id === "string" && installed.has(id));
			}
			const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
			await fsp.mkdir(path.dirname(path.join(this.configDirAbs(), rel)), { recursive: true });
			await fsp.writeFile(path.join(this.configDirAbs(), rel), text, "utf8");
			files++;
		}
		let trees = 0;
		for (const dir of CONFIG_DIRS) {
			const tree = pack.trees?.[dir];
			if (!tree) continue;
			const abs = path.join(this.configDirAbs(), dir);
			await fsp.rm(abs, { recursive: true, force: true });
			const root = path.resolve(this.configDirAbs(), dir);
			for (const [rel, text] of Object.entries(tree)) {
				const dest = path.resolve(this.configDirAbs(), rel.split("/").join(path.sep));
				if (dest !== root && !dest.startsWith(root + path.sep)) continue;
				await fsp.mkdir(path.dirname(dest), { recursive: true });
				await fsp.writeFile(dest, text, "utf8");
				trees++;
			}
		}
		return { files, trees };
	}

	async compareSnapshot(snap: SnapshotInfo): Promise<DeviceCompare> {
		const pluginChanges = diffPluginVersions(snap.plugins, await this.readInventory());
		const appChanged = !!snap.appVersion && snap.appVersion !== this.appVersion();
		const configChanged: string[] = [];
		for (const entry of snap.entries) {
			if (!entry.path.startsWith("config/")) continue;
			const rel = entry.path.slice("config/".length);
			const abs = path.join(this.configDirAbs(), ...rel.split("/"));
			try {
				if ((await hashFile(abs, entry.size)) !== entry.sha256) configChanged.push(rel);
			} catch {
				configChanged.push(rel);
			}
		}
		configChanged.sort();
		return { snapshot: snap, pluginChanges, appChanged, configChanged };
	}

	async remapMounts(oldBase: string, newBase: string): Promise<{ changed: number; total: number }> {
		const vt = this.virtualTree();
		const settings = vt?.virtualTreeSettings?.();
		const mounts = settings?.externalMounts ?? [];
		if (!vt || !mounts.length) return { changed: 0, total: 0 };
		// 迁移前先留一份配置快照；失败也继续，因为只改虚拟树路径，不改文件。
		await this.createSnapshot("迁移挂载路径前", { prune: false }).catch(() => {});
		let changed = 0;
		for (const m of mounts) {
			if (m.kind === "vault" || m.kind === "remote") continue;
			const next = remapPath(m.path, oldBase, newBase);
			if (next) {
				m.path = next;
				changed++;
			}
			if (Array.isArray(m.sources)) {
				m.sources = m.sources.map((s) => {
					const next = remapPath(s, oldBase, newBase);
					if (next && next !== s) {
						changed++;
						return next;
					}
					return s;
				});
			}
		}
		if (changed) {
			await vt.saveSettings?.();
			vt.refreshMounts?.();
		}
		return { changed, total: mounts.length };
	}
}

// ---------------------------------------------------------------- 视图

type Tab = "overview" | "backup" | "space" | "dedupe" | "health" | "plan" | "device";

class MaintenanceView extends ItemView {
	private tab: Tab = "overview";
	private snapshots: SnapshotInfo[] = [];
	private changes: PluginChange[] = [];
	private health: { mounts: MountHealth[]; sync: SyncHealth[] } | null = null;
	private space: SpaceReport | null = null;
	private dedupe: DedupeReport | null = null;
	private dedupeOptions: DedupeOptions;
	private dedupeLoading = false;
	private dedupeProgress = { done: 0, total: 0 };
	private dedupeProgressEl: HTMLElement | null = null;
	private dedupeLimit = 20;
	/** 收起状态的文件夹分组，切换页面后仍保持。 */
	private dedupeCollapsed = new Set<string>();
	/** 已手动展开全部行的重复组（按内容哈希记）。 */
	private dedupeExpanded = new Set<string>();
	private static readonly DUP_ROWS_PREVIEW = 12;
	private compare: DeviceCompare | null = null;
	private pack: { path: string; data: ConfigPack; compare: PackCompare } | null = null;
	private packPath = "";
	private watchdog: WatchdogSnapshot | null = null;
	private loading = false;
	private healthLoading = false;
	private spaceLoading = false;
	private error = "";

	constructor(leaf: WorkspaceLeaf, private plugin: MaintenancePlugin) {
		super(leaf);
		this.dedupeOptions = { ...plugin.data.dedupe };
	}

	/** 命令 / 快捷入口切页；调用方保证视图已挂载。 */
	showTab(tab: Tab): void {
		if (this.tab === tab) return;
		this.tab = tab;
		this.render();
		if (tab === "health" && !this.health && !this.healthLoading) void this.refreshHealth();
	}

	getViewType(): string {
		return VIEW_MAINTENANCE;
	}
	getDisplayText(): string {
		return "维护中心";
	}
	getIcon(): string {
		return "shield-check";
	}

	async onOpen(): Promise<void> {
		await this.refresh();
	}

	private async refresh(): Promise<void> {
		this.loading = true;
		this.error = "";
		this.watchdog = this.plugin.watchdogSnapshot();
		this.render();
		try {
			const [snapshots, changes] = await Promise.all([
				this.plugin.listSnapshots(),
				this.plugin.currentChanges(),
			]);
			this.snapshots = snapshots;
			this.changes = changes;
		} catch (err) {
			this.error = `读取维护数据失败：${(err as Error).message}`;
		} finally {
			this.loading = false;
			this.render();
		}
	}

	private async refreshHealth(): Promise<void> {
		this.healthLoading = true;
		this.render();
		try {
			this.health = await this.plugin.scanHealth();
		} catch (err) {
			this.error = `体检失败：${(err as Error).message}`;
		} finally {
			this.healthLoading = false;
			this.render();
		}
	}

	private async refreshSpace(): Promise<void> {
		this.spaceLoading = true;
		this.error = "";
		this.render();
		try {
			this.space = await this.plugin.scanSpace();
		} catch (err) {
			this.error = `空间扫描失败：${(err as Error).message}`;
		} finally {
			this.spaceLoading = false;
			this.render();
		}
	}

	/** 开始（或重新开始）重复文件扫描；命令入口也走这里。 */
	async runDedupeScan(): Promise<void> {
		if (this.dedupeLoading) return;
		const options = sanitizeDedupeOptions(this.dedupeOptions);
		const patternError = dedupePatternError(options);
		if (patternError) {
			this.error = patternError;
			this.render();
			return;
		}
		this.dedupeOptions = options;
		this.dedupeLoading = true;
		this.error = "";
		this.dedupeProgress = { done: 0, total: 0 };
		this.dedupeLimit = 20;
		this.dedupeExpanded.clear();
		this.render();
		this.plugin.data.dedupe = options;
		void this.plugin.save();
		try {
			this.dedupe = await this.plugin.scanDuplicates(options, (done, total) => {
				this.dedupeProgress = { done, total };
				this.paintDedupeProgress();
			});
		} catch (err) {
			this.error = `重复文件扫描失败：${(err as Error).message}`;
		} finally {
			this.dedupeLoading = false;
			this.dedupeProgressEl = null;
			this.render();
		}
	}

	private paintDedupeProgress(): void {
		if (!this.dedupeProgressEl) return;
		const { done, total } = this.dedupeProgress;
		this.dedupeProgressEl.setText(
			total ? `正在比对 ${done} / ${total} 个同尺寸文件…` : "正在整理候选文件…",
		);
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-maint");

		const bar = contentEl.createDiv({ cls: "myobs-maint__bar" });
		bar.createEl("h2", { text: "维护中心" });
		const tabs = bar.createDiv({ cls: "myobs-maint__tabs" });
		for (const [id, label] of [
			["overview", "概览"],
			["backup", "备份"],
			["space", "空间"],
			["dedupe", "重复"],
			["health", "同步"],
			["plan", "计划"],
			["device", "设备与运行"],
		] as const) {
			const b = tabs.createEl("button", {
				text: label,
				cls: `myobs-maint__tab${this.tab === id ? " is-active" : ""}`,
			});
			b.type = "button";
			b.addEventListener("click", () => {
				this.tab = id;
				this.render();
				if (id === "health" && !this.health && !this.healthLoading) void this.refreshHealth();
			});
		}

		if (this.error) contentEl.createDiv({ cls: "myobs-maint__error", text: this.error });

		if (this.tab === "overview") this.renderOverview(contentEl);
		else if (this.tab === "backup") this.renderBackup(contentEl);
		else if (this.tab === "space") this.renderSpace(contentEl);
		else if (this.tab === "dedupe") this.renderDedupe(contentEl);
		else if (this.tab === "health") this.renderHealth(contentEl);
		else if (this.tab === "plan") this.renderPlan(contentEl);
		else this.renderDevice(contentEl);
	}

	private action(parent: HTMLElement, label: string, cb: () => void, cta = false): void {
		const b = parent.createEl("button", { text: label, cls: cta ? "mod-cta" : "" });
		b.type = "button";
		b.addEventListener("click", cb);
	}

	private renderOverview(contentEl: HTMLElement): void {
		if (this.plugin.isSafeMode()) {
			const safe = contentEl.createDiv({ cls: "myobs-maint__safe" });
			const text = safe.createDiv({ cls: "myobs-maint__safe-text" });
			text.createEl("strong", { text: "安全模式" });
			text.createSpan({
				text: this.changes.length
					? `检测到 ${this.changes.length} 个插件版本变化，可回滚到最近一次可用基线。`
					: "本次只加载了核心模块，可回滚到最近一次可用基线。",
			});
			this.action(safe, "回滚最近快照", () => void this.rollbackLatest(), true);
		}

		const latest = this.snapshots[0];
		const cards = contentEl.createDiv({ cls: "myobs-maint__cards" });
		this.card(
			cards,
			"最近备份",
			latest ? formatTime(latest.createdAt) : "还没有",
			latest?.reason ?? "手动创建，或开启自动快照后建立",
		);
		this.card(
			cards,
			"上次同步",
			this.plugin.data.lastSyncAt ? formatTime(this.plugin.data.lastSyncAt) : "未体检",
			this.plugin.data.lastSyncState === "warn"
				? "有需要处理的项"
				: this.plugin.data.lastSyncState === "off"
					? "未检测到同步工具"
					: "打开「同步」页重新体检",
		);
		this.card(
			cards,
			"可用空间",
			typeof this.plugin.data.lastSpaceFree === "number"
				? formatBytes(this.plugin.data.lastSpaceFree)
				: "未扫描",
			this.plugin.data.lastSpaceBytes
				? `库占用 ${formatBytes(this.plugin.data.lastSpaceBytes)}`
				: "打开「空间」页扫描",
		);
		const pending =
			(this.plugin.data.lastHealthWarn ?? 0) +
			this.changes.length +
			((this.plugin.data.planLastResult ?? "").includes("失败") ? 1 : 0);
		this.card(
			cards,
			"待处理",
			String(pending),
			this.changes.length
				? `${this.changes.length} 个插件版本变化`
				: (this.plugin.data.planLastResult ?? "").includes("失败")
					? "上次保养有失败项"
					: "插件与基线一致",
		);

		const actions = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(actions, "立即备份", () => void this.backupNow(), true);
		this.action(actions, latest ? "校验最近快照" : "刷新", () => {
			if (latest) void this.verify(latest);
			else void this.refresh();
		});
		this.action(actions, "空间扫描", () => {
			this.tab = "space";
			this.render();
			void this.refreshSpace();
		});
		this.action(actions, "查重复文件", () => {
			this.tab = "dedupe";
			this.render();
		});
		this.action(actions, "同步体检", () => {
			this.tab = "health";
			this.render();
			void this.refreshHealth();
		});
		this.action(actions, "执行保养", () => void this.runPlanNow());

		if (this.changes.length) {
			contentEl.createEl("h3", { text: "检测到的插件变化" });
			const list = contentEl.createDiv({ cls: "myobs-maint__list" });
			for (const c of this.changes) {
				const row = list.createDiv({ cls: "myobs-maint__row" });
				row.createSpan({ cls: "myobs-maint__name", text: c.id });
				row.createSpan({
					cls: "myobs-maint__meta",
					text:
						c.kind === "added"
							? `新增 ${c.to}`
							: c.kind === "removed"
								? `已移除（基线 ${c.from}）`
								: `${c.from} → ${c.to}`,
				});
			}
		}

		contentEl.createEl("h3", { text: "最近快照" });
		if (this.loading) {
			contentEl.createDiv({ cls: "myobs-maint__empty", text: "正在读取快照…" });
			return;
		}
		if (!this.snapshots.length) {
			contentEl.createDiv({
				cls: "myobs-maint__empty",
				text: "还没有快照。自动快照默认关闭，可以点「立即备份」手动创建。",
			});
			return;
		}
		const list = contentEl.createDiv({ cls: "myobs-maint__list" });
		for (const snap of this.snapshots.slice(0, 5)) {
			this.snapshotRow(list, snap, false);
		}
	}

	private card(parent: HTMLElement, label: string, value: string, detail: string): void {
		const card = parent.createDiv({ cls: "myobs-maint__card" });
		card.createDiv({ cls: "myobs-maint__card-label", text: label });
		card.createDiv({ cls: "myobs-maint__card-value", text: value });
		card.createDiv({ cls: "myobs-maint__card-detail", text: detail });
	}

	private renderBackup(contentEl: HTMLElement): void {
		const settings = contentEl.createDiv({ cls: "myobs-maint__form" });
		const autoRow = settings.createDiv({ cls: "myobs-maint__form-row" });
		autoRow.createSpan({ text: "自动快照" });
		const autoWrap = autoRow.createDiv({ cls: "myobs-maint__keep" });
		autoWrap.createSpan({ text: "开启" });
		const auto = autoWrap.createEl("input", { type: "checkbox" });
		auto.checked = this.plugin.data.autoSnapshot;
		auto.addEventListener("change", () => {
			void this.plugin.setAutoSnapshot(auto.checked).then(() => {
				new Notice(auto.checked ? "已开启自动快照" : "已关闭自动快照");
			});
		});
		contentEl.createDiv({
			cls: "myobs-maint__hint",
			text: "默认关闭。关闭后只在点「立即创建快照」时生成插件与配置快照；开启后启动时检测到插件或配置变化才建基线。",
		});

		const pathRow = settings.createDiv({ cls: "myobs-maint__form-row" });
		pathRow.createSpan({ text: "存储路径" });
		const pathInput = pathRow.createEl("input", { type: "text" });
		pathInput.value = this.plugin.data.backupRoot;
		pathInput.placeholder = `留空 = ${this.plugin.defaultBackupRootLabel()}`;
		pathInput.setAttribute("aria-label", "快照存储路径");
		this.action(pathRow, "应用路径", () => void this.saveBackupRoot(pathInput.value));
		contentEl.createDiv({
			cls: "myobs-maint__hint",
			text: `当前使用：${this.plugin.backupRootLabel()}。可填库外绝对路径；修改后旧路径的快照不会自动迁移。`,
		});

		const bar = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(bar, "立即创建快照", () => void this.backupNow(), true);
		this.action(bar, "刷新", () => void this.refresh());
		const keepWrap = bar.createDiv({ cls: "myobs-maint__keep" });
		keepWrap.createSpan({ text: "保留" });
		const keep = keepWrap.createEl("input", { type: "number" });
		keep.value = String(this.plugin.data.maxSnapshots);
		keep.min = "1";
		keep.max = "20";
		keep.addEventListener("change", () => {
			const n = Math.max(1, Math.min(20, Math.round(Number(keep.value) || 3)));
			this.plugin.data.maxSnapshots = n;
			keep.value = String(n);
			void this.plugin.save();
			void this.plugin.pruneSnapshots().then(() => this.refresh());
		});
		keepWrap.createSpan({ text: "份" });

		const note = contentEl.createDiv({ cls: "myobs-maint__hint" });
		note.setText(
			"快照包含社区插件的 main.js / manifest / data，以及 appearance、app、主题、snippets、快捷键；不含本插件自身 main.js/data.json。回滚后需要重启 Obsidian 才会加载旧插件代码。",
		);

		if (this.loading) {
			contentEl.createDiv({ cls: "myobs-maint__empty", text: "正在读取快照…" });
			return;
		}
		if (!this.snapshots.length) {
			contentEl.createDiv({ cls: "myobs-maint__empty", text: "还没有快照。" });
			return;
		}
		const list = contentEl.createDiv({ cls: "myobs-maint__list" });
		for (const snap of this.snapshots) this.snapshotRow(list, snap, true);
	}

	private snapshotRow(parent: HTMLElement, snap: SnapshotInfo, full: boolean): void {
		const row = parent.createDiv({ cls: "myobs-maint__row" });
		const body = row.createDiv({ cls: "myobs-maint__body" });
		body.createDiv({ cls: "myobs-maint__name", text: snap.name });
		body.createDiv({
			cls: "myobs-maint__meta",
			text: `${formatTime(snap.createdAt)} · ${snap.reason} · ${Object.keys(snap.plugins).length} 个插件 · ${snap.entries.length} 个文件 · ${formatBytes(snap.bytes)}`,
		});
		if (full && snap.appVersion) {
			body.createDiv({ cls: "myobs-maint__detail", text: `Obsidian ${snap.appVersion}` });
		}
		const ops = row.createDiv({ cls: "myobs-maint__ops" });
		this.action(ops, "校验", () => void this.verify(snap));
		this.action(ops, "演练", () => void this.drill(snap));
		this.action(ops, "回滚", () => void this.restore(snap).then(() => undefined));
		this.action(ops, "删除", () => void this.remove(snap));
	}

	private renderSpace(contentEl: HTMLElement): void {
		const bar = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(bar, "扫描空间", () => void this.refreshSpace(), true);
		this.action(bar, "刷新列表", () => void this.refreshSpace());
		if (this.spaceLoading) {
			contentEl.createDiv({ cls: "myobs-maint__empty", text: "正在扫描库与附件…" });
			return;
		}
		const space = this.space;
		if (!space) {
			contentEl.createDiv({
				cls: "myobs-maint__empty",
				text: "点「扫描空间」统计库、附件、插件数据、快照与回收站占用，并找出重复附件。",
			});
			return;
		}

		const cards = contentEl.createDiv({ cls: "myobs-maint__cards" });
		this.card(cards, "库占用", formatBytes(space.totalBytes), `${space.files} 个文件`);
		this.card(cards, "附件", formatBytes(space.attachmentBytes), `${space.attachments} 个非 Markdown 文件`);
		this.card(
			cards,
			"重复附件",
			formatBytes(space.duplicates.reduce((n, d) => n + d.wasted, 0)),
			`${space.duplicates.length} 组可清理`,
		);
		this.card(cards, "可用空间", space.freeBytes === null ? "未知" : formatBytes(space.freeBytes), "库所在磁盘");

		const categories = contentEl.createDiv({ cls: "myobs-maint__categories" });
		for (const [label, bytes] of [
			["回收站", space.trashBytes],
			["配置快照", space.backupBytes],
			["缓存", space.cacheBytes],
			["插件数据", space.pluginDataBytes],
			["笔记", space.noteBytes],
		] as const) {
			const row = categories.createDiv({ cls: "myobs-maint__category" });
			row.createSpan({ text: label });
			row.createSpan({ cls: "myobs-maint__category-value", text: formatBytes(bytes) });
		}

		contentEl.createEl("h3", { text: "目录占用" });
		const folders = contentEl.createDiv({ cls: "myobs-maint__list" });
		for (const f of space.folders.slice(0, 10)) {
			const row = folders.createDiv({ cls: "myobs-maint__row" });
			const body = row.createDiv({ cls: "myobs-maint__body" });
			body.createDiv({ cls: "myobs-maint__name", text: f.folder });
			body.createDiv({ cls: "myobs-maint__meta", text: `${f.files} 个文件` });
			row.createSpan({ cls: "myobs-maint__size", text: formatBytes(f.bytes) });
		}

		contentEl.createEl("h3", { text: "重复附件（按 SHA-256）" });
		const dupBar = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(dupBar, "去「重复」页逐个核对", () => {
			this.tab = "dedupe";
			this.render();
		});
		const dup = contentEl.createDiv({ cls: "myobs-maint__list" });
		if (!space.duplicates.length) {
			dup.createDiv({ cls: "myobs-maint__empty", text: "没有发现内容完全相同的附件。" });
		}
		for (const group of space.duplicates.slice(0, 20)) {
			const row = dup.createDiv({ cls: "myobs-maint__row myobs-maint__row--tall" });
			const body = row.createDiv({ cls: "myobs-maint__body" });
			body.createDiv({
				cls: "myobs-maint__name",
				text: `${group.paths.length} 份相同文件 · 可省 ${formatBytes(group.wasted)}`,
			});
			body.createDiv({ cls: "myobs-maint__meta", text: group.paths.slice(0, 4).join(" · ") });
			const ops = row.createDiv({ cls: "myobs-maint__ops" });
			this.action(ops, "保留首份", () => void this.trashDuplicate(group));
		}

		contentEl.createEl("h3", { text: "零字节文件" });
		const zero = contentEl.createDiv({ cls: "myobs-maint__list" });
		if (!space.zero.length) {
			zero.createDiv({ cls: "myobs-maint__empty", text: "没有零字节文件。" });
		} else {
			const actions = zero.createDiv({ cls: "myobs-maint__actions" });
			this.action(actions, `全部移入回收站（${space.zero.length}）`, () => void this.trashZero(), false);
			for (const f of space.zero.slice(0, 30)) {
				const row = zero.createDiv({ cls: "myobs-maint__row" });
				const body = row.createDiv({ cls: "myobs-maint__body" });
				body.createDiv({ cls: "myobs-maint__name", text: f.path });
				body.createDiv({ cls: "myobs-maint__meta", text: "0 B" });
				const ops = row.createDiv({ cls: "myobs-maint__ops" });
				this.action(ops, "打开", () => void this.openPath(f.path));
			}
		}

		contentEl.createEl("h3", { text: "孤立附件" });
		const orphans = contentEl.createDiv({ cls: "myobs-maint__list" });
		if (!space.orphans.length) {
			orphans.createDiv({
				cls: "myobs-maint__empty",
				text: "没有孤立附件；如果还没跑过库巡检，先跑一次再扫描空间。",
			});
		} else {
			const actions = orphans.createDiv({ cls: "myobs-maint__actions" });
			this.action(actions, `全部移入回收站（${space.orphans.length}）`, () => void this.trashOrphans(), false);
			for (const f of space.orphans.slice(0, 30)) {
				const row = orphans.createDiv({ cls: "myobs-maint__row" });
				const body = row.createDiv({ cls: "myobs-maint__body" });
				body.createDiv({ cls: "myobs-maint__name", text: f.path });
				body.createDiv({ cls: "myobs-maint__meta", text: formatBytes(f.size) });
				const ops = row.createDiv({ cls: "myobs-maint__ops" });
				this.action(ops, "打开", () => void this.openPath(f.path));
			}
		}

		contentEl.createEl("h3", { text: "最大文件" });
		const largest = contentEl.createDiv({ cls: "myobs-maint__list" });
		for (const f of space.largest.slice(0, 20)) {
			const row = largest.createDiv({ cls: "myobs-maint__row" });
			const body = row.createDiv({ cls: "myobs-maint__body" });
			body.createDiv({ cls: "myobs-maint__name", text: f.path });
			body.createDiv({ cls: "myobs-maint__meta", text: formatBytes(f.size) });
			const ops = row.createDiv({ cls: "myobs-maint__ops" });
			this.action(ops, "打开", () => void this.openPath(f.path));
		}
	}

	private dedupeFolderChoices(): string[] {
		const folders: string[] = [];
		for (const item of this.app.vault.getAllLoadedFiles()) {
			if (item instanceof TFolder && item.path && item.path !== "/") folders.push(item.path);
		}
		return folders.sort((a, b) => a.localeCompare(b)).slice(0, 400);
	}

	private renderDedupeFolderChips(parent: HTMLElement): void {
		parent.empty();
		if (!this.dedupeOptions.folders.length) {
			parent.createSpan({ cls: "myobs-maint__chip myobs-maint__chip--empty", text: "留空 = 全库" });
			return;
		}
		for (const folder of [...this.dedupeOptions.folders]) {
			const chip = parent.createSpan({ cls: "myobs-maint__chip" });
			chip.createSpan({ text: folder });
			const remove = chip.createEl("button", { text: "×" });
			remove.type = "button";
			remove.setAttribute("aria-label", `移除 ${folder}`);
			remove.addEventListener("click", () => {
				this.dedupeOptions.folders = this.dedupeOptions.folders.filter((item) => item !== folder);
				this.renderDedupeFolderChips(parent);
			});
		}
	}

	private renderDedupe(contentEl: HTMLElement): void {
		const bar = contentEl.createDiv({ cls: "myobs-maint__actions" });
		if (this.dedupeLoading) {
			this.action(bar, "取消扫描", () => {
				this.plugin.cancelDedupe();
				new Notice("正在取消，等当前文件读完…");
			});
		} else {
			this.action(
				bar,
				this.dedupe ? "重新扫描" : "开始扫描",
				() => void this.runDedupeScan(),
				true,
			);
		}

		const form = contentEl.createDiv({ cls: "myobs-maint__form" });
		const scopeRow = form.createDiv({ cls: "myobs-maint__form-row" });
		scopeRow.createSpan({ text: "比对范围" });
		const scope = scopeRow.createEl("select");
		for (const [value, label] of [
			["attachments", "仅附件（推荐）"],
			["all", "全部文件（含笔记）"],
		] as const) {
			const opt = scope.createEl("option", { text: label });
			opt.value = value;
		}
		scope.value = this.dedupeOptions.scope;
		scope.addEventListener("change", () => {
			this.dedupeOptions.scope = scope.value === "all" ? "all" : "attachments";
		});

		const fillBytes = (
			select: HTMLSelectElement,
			values: Array<readonly [number, string]>,
			current: number,
		): void => {
			for (const [value, label] of values) {
				const opt = select.createEl("option", { text: label });
				opt.value = String(value);
			}
			if (!values.some(([value]) => value === current)) {
				const opt = select.createEl("option", { text: formatBytes(current) });
				opt.value = String(current);
			}
			select.value = String(current);
		};

		const minRow = form.createDiv({ cls: "myobs-maint__form-row" });
		minRow.createSpan({ text: "体积下限" });
		const min = minRow.createEl("select");
		fillBytes(
			min,
			[
				[0, "不设下限"],
				[1024, "≥ 1 KB"],
				[10240, "≥ 10 KB"],
				[102400, "≥ 100 KB"],
				[1048576, "≥ 1 MB"],
				[5 * 1048576, "≥ 5 MB"],
				[50 * 1048576, "≥ 50 MB"],
				[200 * 1048576, "≥ 200 MB"],
			],
			this.dedupeOptions.minBytes,
		);
		min.addEventListener("change", () => {
			this.dedupeOptions.minBytes = Number(min.value) || 0;
		});

		const maxRow = form.createDiv({ cls: "myobs-maint__form-row" });
		maxRow.createSpan({ text: "体积上限" });
		const max = maxRow.createEl("select");
		fillBytes(
			max,
			[
				[0, "不设上限"],
				[100 * 1024, "≤ 100 KB"],
				[1048576, "≤ 1 MB"],
				[5 * 1048576, "≤ 5 MB"],
				[50 * 1048576, "≤ 50 MB"],
				[200 * 1048576, "≤ 200 MB"],
				[1024 * 1048576, "≤ 1 GB"],
				[4096 * 1048576, "≤ 4 GB"],
			],
			this.dedupeOptions.maxBytes,
		);
		max.addEventListener("change", () => {
			this.dedupeOptions.maxBytes = Number(max.value) || 0;
		});

		const folderRow = form.createDiv({ cls: "myobs-maint__form-row" });
		folderRow.createSpan({ text: "限定文件夹" });
		const picker = folderRow.createDiv({ cls: "myobs-maint__folder-picker" });
		const folderSelect = picker.createEl("select");
		folderSelect.createEl("option", { text: "选择文件夹…", value: "" });
		for (const folder of this.dedupeFolderChoices()) {
			folderSelect.createEl("option", { text: folder, value: folder });
		}
		const addFolder = picker.createEl("button", { text: "添加" });
		addFolder.type = "button";
		const chips = form.createDiv({ cls: "myobs-maint__chips" });
		this.renderDedupeFolderChips(chips);
		addFolder.addEventListener("click", () => {
			const value = folderSelect.value;
			if (!value || this.dedupeOptions.folders.includes(value)) return;
			this.dedupeOptions.folders.push(value);
			this.renderDedupeFolderChips(chips);
		});

		const includeRow = form.createDiv({ cls: "myobs-maint__form-row" });
		includeRow.createSpan({ text: "白名单正则" });
		const include = includeRow.createEl("input", {
			type: "text",
			placeholder: "留空不限，如 ^附件/",
		});
		include.value = this.dedupeOptions.include;

		const excludeRow = form.createDiv({ cls: "myobs-maint__form-row" });
		excludeRow.createSpan({ text: "黑名单正则" });
		const exclude = excludeRow.createEl("input", {
			type: "text",
			placeholder: "命中即排除，如 /\\.tmp$|\\.bak$/",
		});
		exclude.value = this.dedupeOptions.exclude;

		const patternHint = form.createDiv({ cls: "myobs-maint__hint" });
		const validatePatterns = (): void => {
			const message = dedupePatternError(this.dedupeOptions);
			patternHint.setText(
				message || "白名单只保留命中路径，黑名单优先排除；对库内完整路径做不区分大小写匹配。",
			);
			patternHint.toggleClass("is-error", Boolean(message));
		};
		include.addEventListener("input", () => {
			this.dedupeOptions.include = include.value.trim();
			validatePatterns();
		});
		exclude.addEventListener("input", () => {
			this.dedupeOptions.exclude = exclude.value.trim();
			validatePatterns();
		});
		validatePatterns();

		const sameRow = form.createDiv({ cls: "myobs-maint__form-row" });
		sameRow.createSpan({ text: "同时列出同名文件" });
		const same = sameRow.createEl("input", { type: "checkbox" });
		same.checked = this.dedupeOptions.sameName;
		same.addEventListener("change", () => {
			this.dedupeOptions.sameName = same.checked;
		});

		contentEl.createDiv({
			cls: "myobs-maint__hint",
			text: "先按体积分组排除大部分文件，再对同尺寸文件算 SHA-256；只读不写。清理动作统一移入系统回收站，可从回收站撤回。",
		});

		if (this.dedupeLoading) {
			this.dedupeProgressEl = contentEl.createDiv({ cls: "myobs-maint__progress" });
			this.paintDedupeProgress();
		}

		const report = this.dedupe;
		if (!report) {
			if (!this.dedupeLoading) {
				contentEl.createDiv({
					cls: "myobs-maint__empty",
					text: "选好范围、体积和名单后点「开始扫描」；默认只比附件，不碰笔记。",
				});
			}
			return;
		}

		const meta = contentEl.createDiv({ cls: "myobs-maint__hint" });
		meta.setText(
			`上次扫描 ${formatTime(report.scannedAt)} · 候选 ${report.candidates} 个 · 已比对 ${report.hashed} 个` +
				`${report.skippedLarge ? ` · 跳过超大 ${report.skippedLarge} 个` : ""}` +
				`${report.unreadable ? ` · 读取失败 ${report.unreadable} 个` : ""}` +
				`${report.cancelled ? " · 已取消（以下是部分结果）" : ""}` +
				`${report.patternError ? ` · ${report.patternError}` : ""}`,
		);

		const summary = duplicateSummary(
			report.groups.map((group) => ({ wasted: group.wasted, paths: group.entries.map((e) => e.path) })),
		);
		const cards = contentEl.createDiv({ cls: "myobs-maint__cards" });
		this.card(cards, "内容重复", `${summary.groups} 组`, `${summary.files} 个文件`);
		this.card(cards, "可释放", formatBytes(summary.wasted), "每组只留一份时");
		this.card(
			cards,
			"同名文件",
			report.options.sameName ? `${report.sameName.length} 组` : "未开启",
			report.options.sameName ? "同名不代表内容相同" : "在筛选里开启后显示",
		);
		this.card(cards, "候选文件", String(report.candidates), `已哈希 ${report.hashed}`);

		contentEl.createEl("h3", { text: "内容重复（按 SHA-256）" });
		contentEl.createDiv({
			cls: "myobs-maint__hint",
			text: "「硬链接」让多份路径共用同一份磁盘数据：只省空间、路径都还在，但要求同一磁盘，编辑任意一份会影响全部；百度网盘/OneDrive 等同步盘可能不识别硬链接。",
		});
		if (!report.groups.length) {
			const empty = contentEl.createDiv({ cls: "myobs-maint__dup-list" });
			empty.createDiv({
				cls: "myobs-maint__empty",
				text: report.cancelled ? "扫描已取消，还没有完整结果。" : "没有发现内容完全相同的文件。",
			});
		} else {
			const bulk = contentEl.createDiv({ cls: "myobs-maint__actions" });
			this.action(
				bulk,
				`每组保留最早一份（省 ${formatBytes(summary.wasted)}）`,
				() => void this.keepEarliestAll(),
			);
			this.action(bulk, "全部展开", () => this.setDedupeFoldersOpen(true));
			this.action(bulk, "全部收起", () => this.setDedupeFoldersOpen(false));

			const buckets = new Map<string, DedupeGroup[]>();
			for (const group of report.groups.slice(0, this.dedupeLimit)) {
				const folder = this.dedupeFolderOf(group.keeper || group.entries[0]?.path || "");
				const rows = buckets.get(folder) ?? [];
				rows.push(group);
				buckets.set(folder, rows);
			}
			const ordered = [...buckets.entries()].sort(
				(a, b) =>
					b[1].reduce((n, group) => n + group.wasted, 0) -
						a[1].reduce((n, group) => n + group.wasted, 0) || a[0].localeCompare(b[0]),
			);
			const list = contentEl.createDiv({ cls: "myobs-maint__dup-list" });
			for (const [folder, groups] of ordered) {
				const details = list.createEl("details", { cls: "myobs-maint__dup-folder" });
				details.dataset.folder = folder;
				details.open = !this.dedupeCollapsed.has(folder);
				const head = details.createEl("summary", { cls: "myobs-maint__dup-folder-head" });
				head.createSpan({ cls: "myobs-maint__dup-folder-name", text: folder });
				const wasted = groups.reduce((n, group) => n + group.wasted, 0);
				head.createSpan({
					cls: "myobs-maint__dup-waste",
					text: `${groups.length} 组 · 可省 ${formatBytes(wasted)}`,
				});
				details.addEventListener("toggle", () => {
					if (details.open) this.dedupeCollapsed.delete(folder);
					else this.dedupeCollapsed.add(folder);
				});
				for (const group of groups) this.renderDuplicateGroup(details, group);
			}
			if (report.groups.length > this.dedupeLimit) {
				this.action(
					list,
					`显示更多（还有 ${report.groups.length - this.dedupeLimit} 组）`,
					() => {
						this.dedupeLimit += 20;
						this.render();
					},
				);
			}
		}

		contentEl.createEl("h3", { text: "同名文件（不看内容）" });
		if (!report.options.sameName) {
			contentEl.createDiv({
				cls: "myobs-maint__hint",
				text: "没有开启同名扫描。同名文件常常是不同版本，勾选上方选项后再扫一次即可列出。",
			});
			return;
		}
		const sameList = contentEl.createDiv({ cls: "myobs-maint__list" });
		if (!report.sameName.length) {
			sameList.createDiv({ cls: "myobs-maint__empty", text: "没有发现重名的文件。" });
			return;
		}
		contentEl.createDiv({
			cls: "myobs-maint__hint",
			text: "同名不等于重复，这里只列出来方便人工判断，不提供一键清理。",
		});
		for (const group of report.sameName.slice(0, this.dedupeLimit)) {
			const card = sameList.createDiv({ cls: "myobs-maint__dup" });
			const head = card.createDiv({ cls: "myobs-maint__dup-head" });
			head.createSpan({ text: `${group.name} · ${group.entries.length} 份` });
			const key = `same:${group.name}`;
			const expanded = this.dedupeExpanded.has(key);
			const initial = expanded
				? group.entries
				: group.entries.slice(0, MaintenanceView.DUP_ROWS_PREVIEW);
			this.appendSameNameRows(card, initial);
			if (initial.length < group.entries.length) {
				const more = card.createDiv({ cls: "myobs-maint__dup-more" });
				this.action(more, `显示其余 ${group.entries.length - initial.length} 份`, () => {
					this.dedupeExpanded.add(key);
					this.appendSameNameRows(card, group.entries.slice(initial.length));
					more.remove();
				});
			}
		}
	}

	private appendSameNameRows(card: HTMLElement, entries: DedupeEntry[]): void {
		for (const entry of entries) {
			const row = card.createDiv({ cls: "myobs-maint__dup-row" });
			const body = row.createDiv({ cls: "myobs-maint__body" });
			body.createDiv({ cls: "myobs-maint__name", text: entry.path });
			body.createDiv({
				cls: "myobs-maint__meta",
				text: `${formatBytes(entry.size)} · ${formatTime(entry.mtime)}`,
			});
			const ops = row.createDiv({ cls: "myobs-maint__ops" });
			this.action(ops, "打开", () => void this.openPath(entry.path));
		}
	}

	private dedupeFolderOf(filePath: string): string {
		const cut = filePath.lastIndexOf("/");
		return cut > 0 ? filePath.slice(0, cut) : "库根";
	}

	private setDedupeFoldersOpen(open: boolean): void {
		for (const el of this.containerEl.querySelectorAll<HTMLDetailsElement>(".myobs-maint__dup-folder")) {
			const folder = el.dataset.folder ?? "";
			el.open = open;
			if (open) this.dedupeCollapsed.delete(folder);
			else this.dedupeCollapsed.add(folder);
		}
	}

	private renderDuplicateGroup(parent: HTMLElement, group: DedupeGroup): void {
		const card = parent.createDiv({ cls: "myobs-maint__dup" });
		const head = card.createDiv({ cls: "myobs-maint__dup-head" });
		head.createSpan({ text: `${group.entries.length} 份相同 · ${formatBytes(group.size)}` });
		const headOps = head.createDiv({ cls: "myobs-maint__dup-head-ops" });
		headOps.createSpan({ cls: "myobs-maint__dup-waste", text: `可省 ${formatBytes(group.wasted)}` });
		this.action(headOps, "硬链接", () => void this.linkDuplicateGroup(group));
		const expanded = this.dedupeExpanded.has(group.hash);
		const initial = expanded
			? group.entries
			: group.entries.slice(0, MaintenanceView.DUP_ROWS_PREVIEW);
		this.appendDuplicateRows(card, group, initial);
		if (initial.length < group.entries.length) {
			const more = card.createDiv({ cls: "myobs-maint__dup-more" });
			this.action(more, `显示其余 ${group.entries.length - initial.length} 份`, () => {
				this.dedupeExpanded.add(group.hash);
				this.appendDuplicateRows(card, group, group.entries.slice(initial.length));
				more.remove();
			});
		}
	}

	private appendDuplicateRows(card: HTMLElement, group: DedupeGroup, entries: DedupeEntry[]): void {
		for (const entry of entries) {
			const row = card.createDiv({ cls: "myobs-maint__dup-row" });
			const body = row.createDiv({ cls: "myobs-maint__body" });
			const name = entry.path.split("/").pop() ?? entry.path;
			const folder = this.dedupeFolderOf(entry.path);
			body.createDiv({
				cls: "myobs-maint__name",
				text: entry.path === group.keeper ? `${name} · 建议保留` : name,
			});
			body.createDiv({
				cls: "myobs-maint__meta",
				text: `${folder} · ${formatBytes(entry.size)} · ${formatTime(entry.mtime)}`,
			});
			const ops = row.createDiv({ cls: "myobs-maint__ops" });
			this.action(ops, "打开", () => void this.openPath(entry.path));
			this.action(ops, "保留此份", () => void this.keepDuplicate(group, entry.path));
			this.action(ops, "移入回收站", () => void this.trashOneDuplicate(entry, group));
		}
	}

	private async linkDuplicateGroup(group: DedupeGroup): Promise<void> {
		const others = group.entries.filter((entry) => entry.path !== group.keeper);
		if (!others.length) return;
		const message =
			`把其余 ${others.length} 份替换为指向「${group.keeper}」的硬链接？\n\n` +
			"硬链接共用同一份磁盘数据：编辑任意一份都会影响全部；跨磁盘的文件会跳过；" +
			"百度网盘/OneDrive 等同步盘可能不识别硬链接，之后可能重新上传成多份。";
		if (typeof window.confirm === "function" && !window.confirm(message)) return;
		const result = await this.plugin.linkDuplicates(group, group.keeper);
		const skipped = result.cross + result.failed;
		new Notice(
			`已硬链接 ${result.done} 个` +
				`${result.same ? `，已是硬链接 ${result.same} 个` : ""}` +
				`${skipped ? `，跳过 ${skipped} 个` : ""}`,
		);
		if (result.resolved.length) this.forgetDedupePaths(result.resolved);
	}

	/** 硬链接后路径还在，只从内容重复组里移除，同名文件列表保留。 */
	private forgetDedupePaths(paths: string[]): void {
		const report = this.dedupe;
		if (!report || !paths.length) return;
		const gone = new Set(paths);
		const groups: DedupeGroup[] = [];
		for (const group of report.groups) {
			const entries = group.entries.filter((entry) => !gone.has(entry.path));
			if (entries.length < 2) continue;
			groups.push({
				...group,
				entries,
				keeper: entries.some((entry) => entry.path === group.keeper)
					? group.keeper
					: pickKeeper(entries),
				wasted: group.size * (entries.length - 1),
			});
		}
		report.groups = groups;
		this.render();
	}

	private async keepDuplicate(group: DedupeGroup, keepPath: string): Promise<void> {
		const others = group.entries.filter((entry) => entry.path !== keepPath).map((entry) => entry.path);
		if (!others.length) return;
		if (
			typeof window.confirm === "function" &&
			!window.confirm(`保留 ${keepPath}，其余 ${others.length} 份移入系统回收站？`)
		)
			return;
		const result = await this.plugin.keepDuplicate(group, keepPath);
		new Notice(`已移入回收站 ${result.done} 个${result.skipped ? `，跳过 ${result.skipped} 个` : ""}`);
		this.dropDedupePaths(others);
	}

	private async trashOneDuplicate(entry: DedupeEntry, group: DedupeGroup): Promise<void> {
		if (
			typeof window.confirm === "function" &&
			!window.confirm(`把 ${entry.path} 移入系统回收站？同组还有 ${group.entries.length - 1} 份。`)
		)
			return;
		const result = await this.plugin.trashFiles([entry.path]);
		new Notice(`已移入回收站 ${result.done} 个${result.skipped ? `，跳过 ${result.skipped} 个` : ""}`);
		this.dropDedupePaths([entry.path]);
	}

	private async keepEarliestAll(): Promise<void> {
		const report = this.dedupe;
		if (!report?.groups.length) return;
		const paths = report.groups.flatMap((group) =>
			group.entries.filter((entry) => entry.path !== group.keeper).map((entry) => entry.path),
		);
		if (!paths.length) return;
		if (
			typeof window.confirm === "function" &&
			!window.confirm(`每组保留最早修改的一份，其余 ${paths.length} 份移入系统回收站？可从这里撤回。`)
		)
			return;
		const result = await this.plugin.trashFiles(paths);
		new Notice(`已移入回收站 ${result.done} 个${result.skipped ? `，跳过 ${result.skipped} 个` : ""}`);
		this.dropDedupePaths(paths);
	}

	/** 删除成功后同步内存结果，避免为了刷新再全量扫描一遍。 */
	private dropDedupePaths(paths: string[]): void {
		const report = this.dedupe;
		if (!report || !paths.length) return;
		const gone = new Set(paths);
		const groups: DedupeGroup[] = [];
		for (const group of report.groups) {
			const entries = group.entries.filter((entry) => !gone.has(entry.path));
			if (entries.length < 2) continue;
			groups.push({
				...group,
				entries,
				keeper: entries.some((entry) => entry.path === group.keeper)
					? group.keeper
					: pickKeeper(entries),
				wasted: group.size * (entries.length - 1),
			});
		}
		report.groups = groups;
		report.sameName = report.sameName
			.map((group) => ({ ...group, entries: group.entries.filter((entry) => !gone.has(entry.path)) }))
			.filter((group) => group.entries.length > 1);
		this.render();
	}

	private renderPlan(contentEl: HTMLElement): void {
		const plan = this.plugin.data.plan;
		const actions = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(actions, "立即执行一次", () => void this.runPlanNow(), true);
		this.action(actions, "刷新", () => this.render());

		const form = contentEl.createDiv({ cls: "myobs-maint__form" });
		const enabled = form.createEl("input", { type: "checkbox" });
		enabled.checked = plan.enabled;
		this.formRow(form, "启用定期保养", enabled);

		const freq = form.createEl("select");
		for (const [value, label] of [
			["weekly", "每周"],
			["monthly", "每月"],
		] as const) {
			const opt = freq.createEl("option", { text: label });
			opt.value = value;
		}
		freq.value = plan.frequency;
		this.formRow(form, "频率", freq);

		const weekday = form.createEl("select");
		for (const [value, label] of ["周日", "周一", "周二", "周三", "周四", "周五", "周六"].entries()) {
			const opt = weekday.createEl("option", { text: label });
			opt.value = String(value);
		}
		weekday.value = String(plan.weekday);
		weekday.disabled = plan.frequency !== "weekly";
		this.formRow(form, "星期", weekday);

		const day = form.createEl("input", { type: "number" });
		day.min = "1";
		day.max = "28";
		day.value = String(plan.day);
		day.disabled = plan.frequency !== "monthly";
		this.formRow(form, "每月几号", day);

		const hour = form.createEl("input", { type: "number" });
		hour.min = "0";
		hour.max = "23";
		hour.value = String(plan.hour);
		this.formRow(form, "几点（0–23）", hour);

		const taskBoxes = new Map<keyof PlanTasks, HTMLInputElement>();
		const taskLabels: Array<[keyof PlanTasks, string]> = [
			["backup", "创建配置快照"],
			["prune", "修剪旧快照"],
			["trash", "清理过期回收站"],
			["lint", "运行库巡检"],
			["drill", "恢复演练（每 25 天）"],
			["space", "扫描空间"],
			["report", "生成保养报告"],
		];
		const taskWrap = contentEl.createDiv({ cls: "myobs-maint__tasks" });
		for (const [key, label] of taskLabels) {
			const row = taskWrap.createEl("label", { cls: "myobs-maint__task" });
			const box = row.createEl("input", { type: "checkbox" });
			box.checked = plan.tasks[key];
			row.createSpan({ text: label });
			taskBoxes.set(key, box);
		}

		const save = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(save, "保存计划", () => {
			plan.enabled = enabled.checked;
			plan.frequency = freq.value === "monthly" ? "monthly" : "weekly";
			plan.weekday = Math.min(6, Math.max(0, Math.round(Number(weekday.value) || 0)));
			plan.day = Math.min(28, Math.max(1, Math.round(Number(day.value) || 1)));
			plan.hour = Math.min(23, Math.max(0, Math.round(Number(hour.value) || 0)));
			for (const [key] of taskLabels) plan.tasks[key] = taskBoxes.get(key)?.checked ?? true;
			this.plugin.data.planNextAt = nextPlanRun(plan, Date.now());
			void this.plugin.save().then(() => {
				new Notice(`保养计划已保存：${planLabel(plan)}`);
				this.render();
			});
		}, true);

		const info = contentEl.createDiv({ cls: "myobs-maint__hint" });
		info.setText(
			`当前计划：${plan.enabled ? planLabel(plan) : "未启用"}。下次执行：${
				plan.enabled
					? formatTime(this.plugin.data.planNextAt ?? nextPlanRun(plan, Date.now()))
					: "—"
			}。只在闲置至少 2 分钟时自动运行。`,
		);
		if (this.plugin.data.planLastAt) {
			const last = contentEl.createDiv({ cls: "myobs-maint__hint" });
			last.setText(
				`上次执行：${formatTime(this.plugin.data.planLastAt)} · ${this.plugin.data.planLastResult ?? "完成"}`,
			);
		}
		const note = contentEl.createDiv({ cls: "myobs-maint__hint" });
		note.setText(
			"保养只调用现有能力：配置快照、快照修剪、回收站清理、库巡检、恢复演练和空间扫描；所有清理动作都进回收站或保留快照，失败会写进保养报告。",
		);
	}

	private renderDevice(contentEl: HTMLElement): void {
		const actions = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(actions, "导出配置包", () => void this.exportPack(), true);
		this.action(actions, "与最近快照对比", () => void this.compareLatest());

		const note = contentEl.createDiv({ cls: "myobs-maint__hint" });
		note.setText(
			"配置包包含插件版本/启用状态、核心配置、主题与 snippets；不含社区插件的 data.json 和 API key。导出不会改动本机；「按配置包对齐」会在确认后覆盖核心配置、主题与 snippets。",
		);

		contentEl.createEl("h3", { text: "从另一台设备对齐" });
		const packForm = contentEl.createDiv({ cls: "myobs-maint__form" });
		const packInput = packForm.createEl("input", { type: "text" });
		packInput.placeholder = "维护中心/配置包-YYYYMMDD-HHMMSS.json";
		packInput.value = this.packPath;
		packInput.addEventListener("input", () => {
			this.packPath = packInput.value;
		});
		this.formRow(packForm, "配置包路径", packInput);
		const packActions = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(
			packActions,
			"读取并对比",
			() => void this.loadPack(packInput.value.trim()),
			true,
		);
		if (this.pack) {
			const c = this.pack.compare;
			this.card(
				contentEl.createDiv({ cls: "myobs-maint__cards" }),
				"配置包",
				`${c.packPlugins} 个插件`,
				this.pack.path,
			);
			const cards = contentEl.createDiv({ cls: "myobs-maint__cards" });
			this.card(cards, "插件版本差异", String(c.pluginChanges.length), c.pluginChanges.slice(0, 4).map((x) => x.id).join(" · ") || "一致");
			this.card(cards, "启用状态差异", String(c.enabledChanges.length), c.enabledChanges.slice(0, 3).join(" · ") || "一致");
			this.card(cards, "核心配置差异", String(c.configChanged.length), c.configChanged.slice(0, 3).join(" · ") || "一致");
			this.card(cards, "主题/snippets 差异", String(c.treeChanged.length), c.treeChanged.slice(0, 2).join(" · ") || "一致");
			if (c.pluginChanges.length) {
				const list = contentEl.createDiv({ cls: "myobs-maint__list" });
				for (const ch of c.pluginChanges.slice(0, 20)) {
					const row = list.createDiv({ cls: "myobs-maint__row" });
					row.createSpan({ cls: "myobs-maint__name", text: ch.id });
					row.createSpan({
						cls: "myobs-maint__meta",
						text: ch.kind === "added" ? `仅本机有 ${ch.to}` : ch.kind === "removed" ? `仅配置包有 ${ch.from}` : `${ch.from} → ${ch.to}`,
					});
				}
			}
			const otherDiff = [
				...c.enabledChanges.map((x) => `启用状态 · ${x}`),
				...c.configChanged.map((x) => `核心配置 · ${x}`),
				...c.treeChanged.map((x) => `主题/snippets · ${x}`),
			];
			if (otherDiff.length) {
				const list = contentEl.createDiv({ cls: "myobs-maint__list" });
				for (const text of otherDiff.slice(0, 30)) {
					list.createDiv({ cls: "myobs-maint__row", text });
				}
				if (otherDiff.length > 30) {
					list.createDiv({ cls: "myobs-maint__meta", text: `…另有 ${otherDiff.length - 30} 项` });
				}
			}
			const choose = contentEl.createDiv({ cls: "myobs-maint__actions" });
			this.action(choose, "以本机为准（导出）", () => void this.exportPack());
			this.action(choose, "按配置包对齐", () => void this.applyPack(), true);
			contentEl.createDiv({
				cls: "myobs-maint__hint",
				text: "对齐会覆盖核心配置、主题与 snippets；覆盖前自动建快照。插件版本差异只展示，不自动换 main.js。",
			});
		}

		if (this.compare) {
			const c = this.compare;
			contentEl.createEl("h3", { text: `与「${c.snapshot.name}」的差异` });
			const cards = contentEl.createDiv({ cls: "myobs-maint__cards" });
			const currentApp = this.plugin.currentAppVersion();
			this.card(cards, "插件变化", String(c.pluginChanges.length), c.pluginChanges.map((x) => x.id).slice(0, 4).join(" · ") || "一致");
			this.card(cards, "Obsidian", c.appChanged ? "版本不同" : "一致", `${c.snapshot.appVersion || "?"} → ${currentApp || "?"}`);
			this.card(cards, "配置文件", String(c.configChanged.length), c.configChanged.slice(0, 3).join(" · ") || "一致");
			const list = contentEl.createDiv({ cls: "myobs-maint__list" });
			for (const ch of c.pluginChanges) {
				const row = list.createDiv({ cls: "myobs-maint__row" });
				row.createSpan({ cls: "myobs-maint__name", text: ch.id });
				row.createSpan({
					cls: "myobs-maint__meta",
					text: ch.kind === "added" ? `新增 ${ch.to}` : ch.kind === "removed" ? `移除（基线 ${ch.from}）` : `${ch.from} → ${ch.to}`,
				});
			}
		}

		contentEl.createEl("h3", { text: "虚拟树路径迁移" });
		const migrate = contentEl.createDiv({ cls: "myobs-maint__form" });
		const oldBase = migrate.createEl("input", { type: "text" });
		oldBase.placeholder = "旧库根，例如 E:\\HOME\\Notes";
		this.formRow(migrate, "旧库路径", oldBase);
		const newBase = migrate.createEl("input", { type: "text" });
		newBase.placeholder = "新库根，例如 D:\\Notes";
		this.formRow(migrate, "新库路径", newBase);
		const migrateActions = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(migrateActions, "修正挂载路径", () => void this.remapMounts(oldBase.value, newBase.value));
		contentEl.createDiv({
			cls: "myobs-maint__hint",
			text: "只改虚拟树里以旧库根开头的本地挂载路径/合并来源；远端与库内挂载跳过。执行前会先留一份配置快照。",
		});

		contentEl.createEl("h3", { text: "运行看门狗" });
		const w = this.watchdog ?? this.plugin.watchdogSnapshot();
		const cards = contentEl.createDiv({ cls: "myobs-maint__cards" });
		this.card(cards, "长任务", String(w.longTasks), `最长 ${w.maxLongTask} ms`);
		this.card(cards, "未捕获错误", String(w.errors), w.repeatedErrors ? `重复 ${w.repeatedErrors} 次 · ${w.lastError}` : w.lastError || "没有记录");
		this.card(cards, "JS 堆峰值", formatBytes(w.heapPeak), `当前 ${formatBytes(w.heapLast)} · 增长 ${formatBytes(Math.max(0, w.heapGrowth))}`);
		this.card(cards, "启动耗时", w.bootMs === undefined ? "—" : `${Math.round(w.bootMs)} ms`, "宿主 onload");
		this.card(cards, "慢模块", String(w.slowModules.length), w.slowModules.slice(0, 3).map((m) => `${m.name} ${m.initMs}ms`).join(" · ") || "没有超过 150ms");
		const wActions = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(wActions, "刷新指标", () => {
			this.watchdog = this.plugin.watchdogSnapshot();
			this.render();
		});
		this.action(wActions, "打开模块体检", () => this.openDiagnostics());
		if (
			w.maxLongTask >= 200 ||
			w.errors >= 3 ||
			w.heapPeak > 2 * 1024 * 1024 * 1024 ||
			w.heapGrowth > 512 * 1024 * 1024 ||
			(w.bootMs ?? 0) > 5000
		) {
			contentEl.createDiv({
				cls: "myobs-maint__warn",
				text: "检测到运行异常。先打开模块体检按启动耗时排查；看门狗只提示，不会自动禁用模块。",
			});
		}
	}

	private formRow(parent: HTMLElement, label: string, control: HTMLElement): void {
		const row = parent.createDiv({ cls: "myobs-maint__form-row" });
		row.createSpan({ text: label });
		row.appendChild(control);
	}

	private renderHealth(contentEl: HTMLElement): void {
		const bar = contentEl.createDiv({ cls: "myobs-maint__actions" });
		this.action(bar, "重新体检", () => void this.refreshHealth(), true);
		if (!this.health && !this.healthLoading) {
			contentEl.createDiv({
				cls: "myobs-maint__empty",
				text: "点「重新体检」检查同步工具与虚拟树挂载。",
			});
			return;
		}
		if (this.healthLoading) {
			contentEl.createDiv({ cls: "myobs-maint__empty", text: "正在体检…" });
			return;
		}
		const health = this.health;
		if (!health) return;

		contentEl.createEl("h3", { text: "同步工具" });
		const sync = contentEl.createDiv({ cls: "myobs-maint__list" });
		if (!health.sync.length) {
			sync.createDiv({ cls: "myobs-maint__empty", text: "没有检测到已启用的同步工具。" });
		}
		for (const s of health.sync) {
			const row = sync.createDiv({ cls: "myobs-maint__row" });
			const body = row.createDiv({ cls: "myobs-maint__body" });
			body.createDiv({ cls: "myobs-maint__name", text: s.name });
			const parts = [s.detail];
			if (s.lastSync) parts.push(`上次：${formatTime(s.lastSync)}`);
			if (typeof s.pending === "number") parts.push(`待处理 ${s.pending}`);
			body.createDiv({ cls: "myobs-maint__meta", text: parts.join(" · ") });
			body.createDiv({ cls: `myobs-maint__badge is-${s.state}`, text: this.syncLabel(s.state) });
			const ops = row.createDiv({ cls: "myobs-maint__ops" });
			this.action(ops, "重试", () => void this.refreshHealth());
			this.action(ops, "日志", () => void this.openHealthLog(s.name));
		}

		contentEl.createEl("h3", { text: "虚拟树挂载" });
		const mounts = contentEl.createDiv({ cls: "myobs-maint__list" });
		if (!health.mounts.length) {
			mounts.createDiv({ cls: "myobs-maint__empty", text: "当前没有外部挂载。" });
		}
		for (const m of health.mounts) {
			const row = mounts.createDiv({ cls: "myobs-maint__row" });
			const body = row.createDiv({ cls: "myobs-maint__body" });
			body.createDiv({ cls: "myobs-maint__name", text: m.label });
			body.createDiv({
				cls: "myobs-maint__meta",
				text: `${m.kind} · ${m.detail}`,
			});
			body.createDiv({ cls: `myobs-maint__badge is-${m.state}`, text: this.mountLabel(m.state) });
			const ops = row.createDiv({ cls: "myobs-maint__ops" });
			this.action(ops, m.enabled ? "暂停" : "启用", () => void this.toggleMount(m));
			this.action(ops, "重试", () => void this.refreshHealth());
			this.action(ops, "日志", () => void this.openHealthLog(m.label));
		}
	}

	private syncLabel(state: SyncState): string {
		return state === "ok" ? "正常" : state === "warn" ? "需处理" : state === "off" ? "停用" : "未取得状态";
	}

	private mountLabel(state: MountState): string {
		return state === "ok"
			? "可用"
			: state === "missing"
				? "路径不存在"
				: state === "partial"
					? "部分来源缺失"
					: state === "disabled"
						? "已暂停"
						: "远端";
	}

	private async backupNow(): Promise<void> {
		await this.plugin.backupNow();
		await this.refresh();
	}

	private async saveBackupRoot(value: string): Promise<void> {
		const result = await this.plugin.setBackupRoot(value);
		if (!result.ok) {
			new Notice(`路径不可用：${result.message}`);
			return;
		}
		new Notice(`快照存储路径已切换到：${result.path}`);
		await this.refresh();
	}

	private async verify(snap: SnapshotInfo): Promise<void> {
		const result = await this.plugin.verifySnapshot(snap);
		new Notice(
			result.missing || result.mismatch
				? `快照校验失败：缺失 ${result.missing}，哈希不符 ${result.mismatch}`
				: `快照校验通过：${result.checked} 个文件全部一致`,
		);
	}

	private async drill(snap: SnapshotInfo): Promise<void> {
		const result = await this.plugin.drillSnapshot(snap);
		new Notice(
			result.missing || result.mismatch
				? `演练失败：缺失 ${result.missing}，哈希不符 ${result.mismatch}`
				: `演练通过：临时目录内 ${result.checked} 个文件全部一致`,
		);
	}

	private async restore(snap: SnapshotInfo): Promise<void> {
		if (
			typeof window.confirm === "function" &&
			!window.confirm(`回滚到「${snap.name}」？当前插件配置会先自动备份。回滚后需要重启 Obsidian。`)
		)
			return;
		try {
			const result = await this.plugin.restoreSnapshot(snap);
			new Notice(`已回滚 ${result.restored} 个文件${result.skipped ? `，跳过 ${result.skipped}` : ""}；重启 Obsidian 后生效`);
			await this.refresh();
		} catch (err) {
			new Notice(`回滚失败：${(err as Error).message}`);
		}
	}

	private async rollbackLatest(): Promise<void> {
		const latest = this.snapshots[0] ?? (await this.plugin.listSnapshots())[0];
		if (!latest) {
			new Notice("还没有可回滚的快照");
			return;
		}
		await this.restore(latest);
	}

	private async remove(snap: SnapshotInfo): Promise<void> {
		if (typeof window.confirm === "function" && !window.confirm(`删除快照「${snap.name}」？`)) return;
		await this.plugin.deleteSnapshot(snap);
		await this.refresh();
	}

	private async toggleMount(m: MountHealth): Promise<void> {
		await this.plugin.toggleMount(m.id);
		await this.refreshHealth();
	}

	/** 把当前同步/挂载体检结果落成一篇日志并打开，便于对照时间点排查静默失败。 */
	private async openHealthLog(focus: string): Promise<string> {
		const health = this.health;
		if (!health) {
			new Notice("还没有体检结果，先点「重新体检」");
			return "";
		}
		const folder = "维护中心";
		if (!(await this.app.vault.adapter.exists(folder))) {
			await this.app.vault.createFolder(folder).catch(() => {});
		}
		const base = `${folder}/同步体检-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`;
		let target = `${base}.md`;
		for (let i = 1; i < 100; i++) {
			if (!(await this.app.vault.adapter.exists(target))) break;
			target = `${base}-${i}.md`;
		}
		const lines = [
			"# 同步与挂载体检",
			"",
			`- 时间：${new Date().toLocaleString()}`,
			`- 聚焦：${focus}`,
			"",
			"## 同步工具",
			"",
			...health.sync.map(
				(s) =>
					`- ${s.name}｜${this.syncLabel(s.state)}｜${s.detail}${
						s.lastSync ? `｜上次 ${formatTime(s.lastSync)}` : ""
					}${typeof s.pending === "number" ? `｜待处理 ${s.pending}` : ""}`,
			),
			"",
			"## 虚拟树挂载",
			"",
			...health.mounts.map(
				(m) => `- ${m.label}｜${this.mountLabel(m.state)}｜${m.kind}｜${m.detail}`,
			),
		];
		const file = await this.app.vault.create(target, lines.join("\n"));
		await this.app.workspace.getLeaf("tab").openFile(file);
		return target;
	}

	private async trashDuplicate(group: DuplicateGroup): Promise<void> {
		if (
			typeof window.confirm === "function" &&
			!window.confirm(`保留第一份，其余 ${group.paths.length - 1} 份移入系统回收站？`)
		)
			return;
		const r = await this.plugin.trashDuplicateGroup(group);
		new Notice(`已移入回收站 ${r.done} 个${r.skipped ? `，跳过 ${r.skipped} 个` : ""}`);
		await this.refreshSpace();
	}

	private async trashZero(): Promise<void> {
		const paths = this.space?.zero.map((f) => f.path) ?? [];
		if (!paths.length) return;
		if (
			typeof window.confirm === "function" &&
			!window.confirm(`把 ${paths.length} 个零字节文件全部移入系统回收站？`)
		)
			return;
		const r = await this.plugin.trashFiles(paths);
		new Notice(`已移入回收站 ${r.done} 个${r.skipped ? `，跳过 ${r.skipped} 个` : ""}`);
		await this.refreshSpace();
	}

	private async trashOrphans(): Promise<void> {
		const paths = this.space?.orphans.map((f) => f.path) ?? [];
		if (!paths.length) return;
		if (
			typeof window.confirm === "function" &&
			!window.confirm(`把 ${paths.length} 个孤立附件全部移入系统回收站？`)
		)
			return;
		const r = await this.plugin.trashFiles(paths);
		new Notice(`已移入回收站 ${r.done} 个${r.skipped ? `，跳过 ${r.skipped} 个` : ""}`);
		await this.refreshSpace();
	}

	private async openPath(path: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) await this.app.workspace.getLeaf("tab").openFile(file);
		else new Notice("文件已不存在");
	}

	private async runPlanNow(): Promise<void> {
		await this.plugin.runPlan(true);
		await this.refresh();
	}

	private async loadPack(file: string): Promise<void> {
		if (!file) {
			new Notice("请填写配置包路径");
			return;
		}
		try {
			let text = "";
			if (path.isAbsolute(file)) {
				text = await fsp.readFile(file, "utf8");
			} else {
				text = await this.app.vault.adapter.read(file);
			}
			const data = JSON.parse(text) as ConfigPack;
			if (data.kind !== "myobsidian-config-pack") throw new Error("不是 My Obsidian 配置包");
			const compare = await this.plugin.comparePack(data);
			this.pack = { path: file, data, compare };
			this.packPath = file;
			this.render();
		} catch (err) {
			new Notice(`读取配置包失败：${(err as Error).message}`);
		}
	}

	private async applyPack(): Promise<void> {
		if (!this.pack) return;
		if (
			typeof window.confirm === "function" &&
			!window.confirm("按配置包覆盖本机的核心配置、主题与 snippets？覆盖前会自动建快照，重启后生效。")
		)
			return;
		try {
			const result = await this.plugin.applyPack(this.pack.data);
			new Notice(`已对齐 ${result.files} 个配置文件、${result.trees} 个主题/snippet 文件；重启 Obsidian 生效`);
			this.pack = null;
			this.render();
		} catch (err) {
			new Notice(`应用配置包失败：${(err as Error).message}`);
		}
	}

	private async exportPack(): Promise<void> {
		try {
			const path = await this.plugin.exportDevicePack();
			new Notice(`已导出配置包：${path}`);
		} catch (err) {
			new Notice(`导出配置包失败：${(err as Error).message}`);
		}
	}

	private async compareLatest(): Promise<void> {
		const latest = this.snapshots[0];
		if (!latest) {
			new Notice("还没有快照可对比");
			return;
		}
		try {
			this.compare = await this.plugin.compareSnapshot(latest);
			this.render();
		} catch (err) {
			new Notice(`对比失败：${(err as Error).message}`);
		}
	}

	private async remapMounts(oldBase: string, newBase: string): Promise<void> {
		if (!oldBase.trim() || !newBase.trim()) {
			new Notice("请填写旧库路径和新库路径");
			return;
		}
		if (
			typeof window.confirm === "function" &&
			!window.confirm("按这两个路径修正虚拟树挂载？会先创建一份配置快照。")
		)
			return;
		try {
			const result = await this.plugin.remapMounts(oldBase.trim(), newBase.trim());
			new Notice(`已修正 ${result.changed} 处路径（${result.total} 个挂载）`);
			this.render();
		} catch (err) {
			new Notice(`修正挂载路径失败：${(err as Error).message}`);
		}
	}
	private openDiagnostics(): void {
		const id = "obsidian-my-obsidian:open-module-diagnostics";
		try {
			this.app.commands.executeCommandById(id);
		} catch {
			new Notice("模块体检命令不可用，请从命令面板打开");
		}
	}
}
