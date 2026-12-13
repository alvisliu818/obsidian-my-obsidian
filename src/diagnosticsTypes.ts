/**
 * 模块体检面板与宿主之间的一屏快照（2026-12-04）。
 *
 * 面板是普通模块，不能直接摸宿主的私有字段；宿主把这张表一次算好交出去，
 * 面板只负责渲染与「导出/导入/重置」三个动作的回调。
 */
export type ModuleRuntimeState =
	/** onload 已返回、实例挂在 live 里 */
	| 'live'
	/** 正在 onload */
	| 'booting'
	/** 设置里开着，但还没轮到启动 */
	| 'pending'
	/** 设置里开着，但独立版还启用着，本模块主动让位 */
	| 'standalone'
	/** onload 抛错 */
	| 'failed'
	/** 开关关着 */
	| 'disabled'
	/** 安全模式主动跳过 */
	| 'safe-skip'
	/** 桌面专用模块在移动端被跳过 */
	| 'mobile-skip';

export interface ModuleDiagnosticRow {
	id: string;
	name: string;
	/** 设置页里的开关值 */
	enabled: boolean;
	state: ModuleRuntimeState;
	/** onload 同步段耗时（ms）；未启动为 null */
	initMs: number | null;
	/** 数据片 JSON 的 UTF-8 字节数（近似 data.json 增量） */
	dataBytes: number;
	/** 数据片顶层键数量 */
	dataKeys: number;
	/** 本模块注册的视图类型 */
	viewTypes: string[];
	/** 本模块注册的命令 id（不带插件前缀） */
	commands: string[];
	/** 是否注册了设置页 */
	hasSettingsTab: boolean;
	/** 设置页「附属页」（descriptor.subPages） */
	subPages: string[];
	/** 启动顺序（descriptors 下标） */
	order: number;
	desktopOnly: boolean;
	/** 失败原因摘要 */
	error?: string;
	/** 独立版 id（descriptor.skipWhenPluginEnabled） */
	standaloneId?: string;
}

export interface DiagnosticsConflict {
	kind: 'view' | 'command';
	/** 视图类型或命令 id */
	key: string;
	/** 同时注册它的模块 id */
	modules: string[];
}

/** 设置快照文件（data.json 的整份备份）。 */
export interface SettingsSnapshotInfo {
	name: string;
	bytes: number;
	/** 文件 mtime（ms） */
	mtime: number;
}

/** 已从 descriptors 消失、但 data.json 里仍有数据片的模块。 */
export interface OrphanSliceInfo {
	id: string;
	bytes: number;
	keys: number;
}

export interface DiagnosticsSnapshot {
	/** 宿主插件 id */
	pluginId: string;
	/** 宿主 manifest 版本 */
	version: string;
	/** 宿主 onload 到 registerInterval 的整段耗时（ms） */
	hostOnloadMs: number | null;
	/** 已启动模块数 / 启用模块数 / 模块总数 */
	live: number;
	enabled: number;
	total: number;
	/** 数据片总字节 */
	dataBytes: number;
	rows: ModuleDiagnosticRow[];
	conflicts: DiagnosticsConflict[];
	/** 当前 boot 是否已结束（layout-ready + 队列清空） */
	bootFinished: boolean;
	/** 本次是否处于安全模式 */
	safeMode: boolean;
	/** 自动熔断原因 / 手动 */
	safeModeReason?: string;
	/** 安全模式跳过的模块数 */
	safeModeSkipped: number;
	/** 没有 descriptor 的数据片（已归档到 _trash/plugin-data 的仍会显示，直到重启） */
	orphanSlices: OrphanSliceInfo[];
}

/** 运行时内存（字节）。rss 不可用时为 0；JS 堆是渲染进程 performance.memory。 */
export interface RuntimeMemorySnapshot {
	rssBytes: number;
	heapTotalBytes: number;
	heapUsedBytes: number;
	externalBytes: number;
	arrayBuffersBytes: number;
	/** 渲染进程 JS 堆；部分平台不暴露 */
	jsHeapUsedBytes?: number;
	jsHeapTotalBytes?: number;
}

/**
 * 状态栏用的轻量运行时快照（2026-12-13）。
 *
 * 与 `diagnosticsSnapshot()` 分开：后者为了算数据片体积会 JSON.stringify
 * 90 个模块，不能 3 秒一次；这里只读宿主计数 + 进程内存，供状态栏轮询。
 */
export interface RuntimeSnapshot {
	/** 采样时间（Date.now） */
	at: number;
	version: string;
	/** 宿主 onload 至今（performance.now - bootStartedAt） */
	uptimeMs: number;
	hostOnloadMs: number | null;
	live: number;
	enabled: number;
	total: number;
	failed: number;
	/** 启用但尚未 live、也未失败（启动中/待启动/让位/跳过） */
	pending: number;
	safeMode: boolean;
	bootFinished: boolean;
	/** 宿主进程 CPU 占用（%）；Electron 不可用时为 null */
	cpuPercent: number | null;
	memory: RuntimeMemorySnapshot;
	vaultFiles: number;
	vaultMarkdown: number;
	/** 库规模缓存时间（Date.now）；每 30 秒最多扫一次 */
	vaultScannedAt: number;
}

/** 导入前的「预演」结果：不写盘，只报差异。 */
export interface DataPreview {
	ok: boolean;
	/** 解析失败原因 */
	error?: string;
	/** 顶层键的新增 / 删除 / 类型变化 */
	addedKeys: string[];
	removedKeys: string[];
	typeChangedKeys: string[];
	/** 新旧字节数 */
	oldBytes: number;
	newBytes: number;
}
