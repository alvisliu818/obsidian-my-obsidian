/**
 * 模块体检 / 模块数据中心（2026-12-04）。
 *
 * 这个插件把 50+ 个模块塞进一个 main.js，所有模块共用同一个插件 id、同一套
 * Obsidian 内部方法。出问题时肉眼可见的只有「某个功能没了」，原因要么在
 * 控制台、要么在各模块自己的 data.json 片里。本模块把这些事实集中到一屏：
 *
 *   - 每个模块的启动状态与 onload 耗时（宿主 startModule 逐模块计时）；
 *   - 注册了多少视图类型/命令、有没有和别的模块撞车（后者在单插件 id 下是
 *     静默覆盖，最难受的一类 bug）；
 *   - 数据片有多大、有几个键（data.json 膨胀的定位入口）；
 *   - 导出 / 导入预演 / 重置：改坏某个模块的配置时不用整份 data.json 回滚。
 *
 * 只读宿主暴露的 `diagnosticsSnapshot / moduleDataSlice / setModuleData /
 * previewModuleData / reloadModule`，不直接摸宿主的私有字段。
 */
import { ItemView, Modal, Notice, Plugin, WorkspaceLeaf } from "obsidian";
import type {
	DataPreview,
	DiagnosticsSnapshot,
	ModuleDiagnosticRow,
	RuntimeSnapshot,
	SettingsSnapshotInfo,
} from "../../../src/diagnosticsTypes";
import { emptyIndexSnapshot, type IndexJobResult, type IndexRuntimeSnapshot } from "../../shared/indexRuntime";
import {
	formatRuntimeBytes as formatBytes,
	formatRuntimeCount as formatCount,
	formatRuntimeDuration as formatDuration,
	formatRuntimePercent as formatPercent,
} from "../../../src/runtimeStatus";

export const VIEW_DIAGNOSTICS = "myobsidian-diagnostics";

/** 宿主实例（与模块同一个 app.plugins 表，只是取到的是宿主插件对象）。 */
interface DiagnosticsHost {
	diagnosticsSnapshot(): DiagnosticsSnapshot;
	/** 状态栏轮询用的轻量快照；不读模块数据片。 */
	runtimeSnapshot(): RuntimeSnapshot;
	moduleDataSlice(id: string): unknown;
	previewModuleData(id: string, text: string): DataPreview;
	setModuleData(id: string, data: unknown, reload?: boolean): Promise<boolean>;
	reloadModule(id: string): Promise<void>;
	/** 停用并从内存卸载该模块（下次启动不再加载）。 */
	disableModule?(id: string): Promise<boolean>;
	loadedModuleIds(): string[];
	// 2026-12-04 运维三件套
	createSettingsSnapshot?(reason?: string): Promise<string | null>;
	listSettingsSnapshots?(): Promise<SettingsSnapshotInfo[]>;
	restoreSettingsSnapshot?(name: string): Promise<boolean>;
	exportOrphanSlice?(id: string): string | null;
	purgeOrphanSlice?(id: string): Promise<boolean>;
	setSafeMode?(enabled: boolean): Promise<void>;
	/** 安全模式横幅：回滚维护中心的最近一份社区插件/配置基线。 */
	rollbackLatestMaintenanceBackup?(): Promise<string | null>;
	/** 打开 Obsidian 开发者工具；未暴露 Electron remote 时返回 false。 */
	openDeveloperTools?(): boolean;
	// 2026-12-13 惰性索引管理（宿主转发到 md-editor 模块）
	indexRuntime?(): Promise<IndexRuntimeSnapshot>;
	indexSetLazy?(enabled: boolean): Promise<boolean>;
	indexSetPaused?(paused: boolean): Promise<boolean>;
	indexClearQueue?(): Promise<boolean>;
	indexPaths?(paths: string[], recursive?: boolean): Promise<IndexJobResult>;
	indexAllMarkdown?(): Promise<IndexJobResult>;
}

/** 启动预算：单模块 onload 超过 150ms、宿主 onload 超过 3000ms 视为异常。 */
const MODULE_BUDGET_MS = 150;
const HOST_BUDGET_MS = 3000;

const STATE_LABELS: Record<ModuleDiagnosticRow["state"], string> = {
	live: "运行中",
	booting: "启动中",
	pending: "待启动",
	standalone: "让位独立版",
	failed: "启动失败",
	disabled: "已关闭",
	"safe-skip": "安全模式跳过",
	"mobile-skip": "移动端跳过",
};

function stamp(): string {
	return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

export default class DiagnosticsPlugin extends Plugin {
	private host(): DiagnosticsHost | null {
		const plugins = (this.app as unknown as {
			plugins?: { plugins?: Record<string, unknown> };
		}).plugins?.plugins;
		const host = plugins?.[this.manifest.id] as DiagnosticsHost | undefined;
		return host && typeof host.diagnosticsSnapshot === "function" ? host : null;
	}

	async onload(): Promise<void> {
		this.registerView(VIEW_DIAGNOSTICS, (leaf) => new DiagnosticsView(leaf, this));

		this.addRibbonIcon("activity", "运行情况", () => void this.open());

		this.addCommand({
			id: "open-module-diagnostics",
			name: "查看运行情况",
			callback: () => void this.open(),
		});

		this.addCommand({
			id: "copy-runtime-summary",
			name: "复制插件运行摘要",
			callback: () => void this.copyRuntimeSummary(),
		});

		this.addCommand({
			id: "export-all-module-data",
			name: "导出全部模块数据",
			callback: () => void this.exportAll(),
		});

		this.addCommand({
			id: "diagnostics-markdown-report",
			name: "生成模块体检报告",
			callback: () => void this.writeReport(),
		});
	}

	private async open(): Promise<void> {
		const leaf = this.app.workspace.getLeavesOfType(VIEW_DIAGNOSTICS)[0] ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_DIAGNOSTICS, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	/** 给面板按钮与命令面板共用的纯文本摘要。 */
	async copyRuntimeSummary(): Promise<void> {
		const host = this.host();
		if (!host) {
			new Notice("宿主实例不可用，无法复制运行摘要");
			return;
		}
		const runtime = host.runtimeSnapshot();
		const snap = host.diagnosticsSnapshot();
		const lines = [
			`MyObsidian ${snap.pluginId} v${snap.version}`,
			`模块：运行 ${snap.live}/${snap.enabled}，共 ${snap.total}，失败 ${runtime.failed}`,
			`内存：RSS ${formatBytes(runtime.memory.rssBytes)} · JS 堆 ${formatBytes(runtime.memory.jsHeapUsedBytes ?? 0)} / ${formatBytes(runtime.memory.jsHeapTotalBytes ?? 0)}`,
			`CPU：${formatPercent(runtime.cpuPercent)}`,
			`启动：宿主 onload ${snap.hostOnloadMs ?? "—"} ms · 已运行 ${formatDuration(runtime.uptimeMs)}`,
			`库：${formatCount(runtime.vaultFiles)} 文件 · ${formatCount(runtime.vaultMarkdown)} Markdown`,
			`数据片：${formatBytes(snap.dataBytes)} · 冲突 ${snap.conflicts.length}`,
			`安全模式：${snap.safeMode ? `是（${snap.safeModeReason ?? "手动"}）` : "否"}`,
		];
		try {
			await navigator.clipboard.writeText(lines.join("\n"));
			new Notice("运行摘要已复制");
		} catch (error) {
			console.error("[diagnostics] 复制运行摘要失败", error);
			new Notice("复制失败，详情见控制台");
		}
	}

	/** 导出成库内文件：`Diagnostics/模块数据-<时间>.json`。 */
	async exportAll(): Promise<void> {
		const host = this.host();
		if (!host) {
			new Notice("宿主实例不可用，无法导出");
			return;
		}
		const snap = host.diagnosticsSnapshot();
		const dump: Record<string, unknown> = {};
		for (const row of snap.rows) {
			dump[row.id] = host.moduleDataSlice(row.id);
		}
		const text = JSON.stringify(
			{ exportedAt: new Date().toISOString(), plugin: snap.pluginId, version: snap.version, modules: dump },
			null,
			2,
		);
		const path = await this.writeVaultFile(`模块数据-${stamp()}.json`, text);
		if (path) new Notice(`已导出全部模块数据：${path}`);
	}

	/** 人读的体检报告（Markdown），可直接贴到 issue 里。 */
	async writeReport(): Promise<void> {
		const host = this.host();
		if (!host) return;
		const snap = host.diagnosticsSnapshot();
		const runtime = host.runtimeSnapshot();
		const lines: string[] = [];
		lines.push(`# 模块体检报告`, "", `- 生成时间：${new Date().toLocaleString()}`, `- 版本：${snap.version}`, "");
		lines.push(
			`- 模块：${snap.live}/${snap.enabled}/${snap.total} 已启动 · 数据片 ${formatBytes(snap.dataBytes)} · 宿主 onload ${snap.hostOnloadMs ?? "?"} ms`,
			"",
		);
		lines.push(
			`## 运行情况`,
			"",
			`- 已运行：${formatDuration(runtime.uptimeMs)}`,
			`- 内存：RSS ${formatBytes(runtime.memory.rssBytes)} · JS 堆 ${formatBytes(runtime.memory.jsHeapUsedBytes ?? 0)} / ${formatBytes(runtime.memory.jsHeapTotalBytes ?? 0)} · external ${formatBytes(runtime.memory.externalBytes)}`,
			`- CPU：${formatPercent(runtime.cpuPercent)}`,
			`- 库规模：${formatCount(runtime.vaultFiles)} 文件 · ${formatCount(runtime.vaultMarkdown)} Markdown`,
			`- 模块：运行 ${runtime.live} · 失败 ${runtime.failed} · 待启动 ${runtime.pending} · 共 ${runtime.total}`,
			"",
		);
		if (snap.safeMode) {
			lines.push(`- 安全模式：${snap.safeModeReason ?? "手动"}，跳过 ${snap.safeModeSkipped} 个模块`, "");
		}
		if (snap.orphanSlices.length) {
			lines.push(`## 孤儿数据片`, "");
			for (const o of snap.orphanSlices) lines.push(`- ${o.id}：${formatBytes(o.bytes)} · ${o.keys} 键`);
			lines.push("");
		}
		if (snap.conflicts.length) {
			lines.push(`## 注册冲突`, "");
			for (const c of snap.conflicts) {
				lines.push(`- ${c.kind === "view" ? "视图类型" : "命令"} \`${c.key}\`：由 ${c.modules.join(" / ")} 同时注册`);
			}
			lines.push("");
		}
		const slow = snap.rows.filter((r) => (r.initMs ?? 0) >= 150).sort((a, b) => (b.initMs ?? 0) - (a.initMs ?? 0));
		if (slow.length) {
			lines.push(`## 启动耗时 ≥150ms`, "");
			for (const r of slow) lines.push(`- ${r.name}：${r.initMs} ms`);
			lines.push("");
		}
		const broken = snap.rows.filter((r) => r.state === "failed" || r.state === "standalone");
		if (broken.length) {
			lines.push(`## 未正常运行`, "");
			for (const r of broken) {
				lines.push(`- ${r.name}（${STATE_LABELS[r.state]}）${r.error ? `：${r.error}` : ""}`);
			}
			lines.push("");
		}
		lines.push(`## 全部模块`, "", "| # | 模块 | 状态 | onload | 视图 | 命令 | 数据 |", "| --- | --- | --- | --- | --- | --- | --- |");
		for (const r of snap.rows) {
			lines.push(
				`| ${r.order} | ${r.name} | ${STATE_LABELS[r.state]} | ${r.initMs ?? "-"} | ${r.viewTypes.length} | ${r.commands.length} | ${formatBytes(r.dataBytes)} |`,
			);
		}
		const path = await this.writeVaultFile(`模块体检-${stamp()}.md`, lines.join("\n"));
		if (path) new Notice(`已生成体检报告：${path}`);
	}

	/** 写一个库内文件到 `Diagnostics/`；面板与命令共用。 */
	async writeVaultFile(name: string, text: string): Promise<string | null> {
		const folder = "Diagnostics";
		try {
			const adapter = this.app.vault.adapter;
			if (!(await adapter.exists(folder))) await this.app.vault.createFolder(folder);
			const path = `${folder}/${name}`;
			await this.app.vault.create(path, text);
			return path;
		} catch (e) {
			console.error("[diagnostics] 写文件失败", e);
			new Notice(`写文件失败：${(e as Error).message}`);
			return null;
		}
	}
}

// ---------------------------------------------------------------- 视图

class DiagnosticsView extends ItemView {
	private query = "";
	private onlyIssues = false;
	private detailId: string | null = null;

	constructor(leaf: WorkspaceLeaf, private plugin: DiagnosticsPlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_DIAGNOSTICS;
	}
	getDisplayText(): string {
		return "运行情况";
	}
	getIcon(): string {
		return "activity";
	}

	async onOpen(): Promise<void> {
		this.render();
	}

	private host(): DiagnosticsHost | null {
		const plugins = (this.app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins?.plugins;
		const host = plugins?.[this.plugin.manifest.id] as DiagnosticsHost | undefined;
		return host && typeof host.diagnosticsSnapshot === "function" ? host : null;
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-diagnostics");
		const host = this.host();
		if (!host) {
			contentEl.createDiv({ cls: "myobs-diagnostics__empty", text: "宿主实例不可用。" });
			return;
		}
		const snap = host.diagnosticsSnapshot();
		const runtime = host.runtimeSnapshot();

		// ---- 概览条 ----
		const bar = contentEl.createDiv({ cls: "myobs-diagnostics__bar" });
		bar.createEl("h2", { text: "运行情况" });
		const stats = bar.createDiv({ cls: "myobs-diagnostics__stats" });
		stats.createSpan({ text: `运行 ${snap.live} · 启用 ${snap.enabled} · 共 ${snap.total}` });
		stats.createSpan({ text: `数据片 ${formatBytes(snap.dataBytes)}` });
		stats.createSpan({ text: `宿主 onload ${snap.hostOnloadMs ?? "?"} ms` });
		stats.createSpan({ text: snap.bootFinished ? "启动已完成" : "启动未完成" });
		const actions = bar.createDiv({ cls: "myobs-diagnostics__actions" });
		const add = (label: string, icon: string, cb: () => void) => {
			const b = actions.createEl("button", { text: label });
			b.type = "button";
			if (icon) b.setAttribute("data-icon", icon);
			b.addEventListener("click", cb);
		};
		add("刷新", "", () => this.render());
		add("导出全部", "", () => void this.plugin.exportAll());
		add("生成报告", "", () => void this.plugin.writeReport());

		// ---- 运行时概览 ----
		this.renderRuntimeCards(contentEl, snap, runtime);

		// ---- 运行操作 ----
		this.renderRuntimeOps(contentEl, snap, runtime, host);

		// ---- 索引管理（惰性索引 + 手动补索引） ----
		const indexBox = contentEl.createDiv({ cls: "myobs-diagnostics__indexmgr" });
		void this.renderIndexManager(indexBox, host);

		// ---- 启动瀑布 ----
		this.renderBootWaterfall(contentEl, snap, host);

		// ---- 安全模式横幅 ----
		if (snap.safeMode) {
			const safe = contentEl.createDiv({ cls: "myobs-diagnostics__safe" });
			const text = safe.createDiv({ cls: "myobs-diagnostics__safe-text" });
			text.createEl("strong", { text: "安全模式" });
			text.createSpan({
				text: `本次只加载核心模块，已跳过 ${snap.safeModeSkipped} 个（${snap.safeModeReason ?? "手动"}）。`,
			});
			const btn = safe.createEl("button", { text: "退出安全模式并重载", cls: "mod-cta" });
			btn.type = "button";
			btn.addEventListener("click", () => {
				if (typeof window.confirm === "function" && !window.confirm("退出安全模式并重载？未保存的编辑会丢失。")) return;
				void host.setSafeMode?.(false);
			});
			if (typeof host.rollbackLatestMaintenanceBackup === "function") {
				const rollback = safe.createEl("button", { text: "回滚上次更新" });
				rollback.type = "button";
				rollback.addEventListener("click", () => {
					if (
						typeof window.confirm === "function" &&
						!window.confirm("回滚维护中心的最近一份插件/配置基线？当前状态会先自动备份，回滚后需重启 Obsidian。")
					)
						return;
					void (async () => {
						try {
							const name = await host.rollbackLatestMaintenanceBackup?.();
							new Notice(
								name
									? `已回滚到 ${name}，请重启 Obsidian（或退出安全模式并重载）`
									: "没有可回滚的维护快照",
							);
						} catch (err) {
							new Notice(`回滚失败：${(err as Error).message}`);
						}
					})();
				});
			}
		}

		// ---- 数据治理 / 设置快照 ----
		void this.renderMaintenance(contentEl, snap, host);

		// ---- 冲突 ----
		if (snap.conflicts.length) {
			const box = contentEl.createDiv({ cls: "myobs-diagnostics__conflicts" });
			box.createEl("h3", { text: `注册冲突 ${snap.conflicts.length}` });
			for (const c of snap.conflicts) {
				box.createDiv({
					cls: "myobs-diagnostics__conflict",
					text: `${c.kind === "view" ? "视图" : "命令"} ${c.key} ← ${c.modules.join(" / ")}`,
				});
			}
		}

		// ---- 筛选 ----
		const filter = contentEl.createDiv({ cls: "myobs-diagnostics__filter" });
		const search = filter.createEl("input", { type: "text" });
		search.placeholder = "按模块名 / id / 命令搜索";
		search.value = this.query;
		search.addEventListener("input", () => {
			this.query = search.value;
			this.render();
			this.focusSearch();
		});
		const only = filter.createEl("label", { cls: "myobs-diagnostics__check" });
		const cb = only.createEl("input", { type: "checkbox" });
		cb.checked = this.onlyIssues;
		cb.addEventListener("change", () => {
			this.onlyIssues = cb.checked;
			this.render();
		});
		only.createSpan({ text: "只看异常（失败 / 让位 / 冲突 / 耗时≥150ms）" });

		// ---- 列表 ----
		const q = this.query.trim().toLowerCase();
		const rows = snap.rows
			.filter((r) => {
				if (this.onlyIssues && !this.isIssue(r, snap)) return false;
				if (!q) return true;
				return (
					r.id.toLowerCase().includes(q) ||
					r.name.toLowerCase().includes(q) ||
					r.commands.some((c) => c.toLowerCase().includes(q))
				);
			})
			.sort((a, b) => b.dataBytes - a.dataBytes);
		const table = contentEl.createDiv({ cls: "myobs-diagnostics__list" });
		table.createDiv({ cls: "myobs-diagnostics__head" }, (h) => {
			h.createSpan({ text: "#" });
			h.createSpan({ text: "模块" });
			h.createSpan({ text: "状态" });
			h.createSpan({ text: "onload" });
			h.createSpan({ text: "注册" });
			h.createSpan({ text: "数据" });
			h.createSpan({ text: "操作" });
		});
		for (const r of rows) {
			const row = table.createDiv({
				cls: "myobs-diagnostics__row" + (r.state === "failed" ? " is-bad" : ""),
			});
			row.createSpan({ cls: "myobs-diagnostics__order", text: String(r.order) });
			row.createSpan({ cls: "myobs-diagnostics__name", text: r.name });
			const st = row.createSpan({ cls: `myobs-diagnostics__state is-${r.state}`, text: STATE_LABELS[r.state] });
			if (r.error) st.title = r.error;
			row.createSpan({
				cls: "myobs-diagnostics__ms",
				text: r.initMs === null ? "-" : `${r.initMs} ms`,
			});
			row.createSpan({
				cls: "myobs-diagnostics__reg",
				text: `${r.viewTypes.length} 视图 / ${r.commands.length} 命令`,
			});
			row.createSpan({
				cls: "myobs-diagnostics__bytes",
				text: `${formatBytes(r.dataBytes)}${r.dataKeys ? ` · ${r.dataKeys} 键` : ""}`,
			});
			const ops = row.createDiv({ cls: "myobs-diagnostics__ops" });
			const mk = (label: string, cb: () => void) => {
				const b = ops.createEl("button", { text: label });
				b.type = "button";
				b.addEventListener("click", (ev) => {
					ev.stopPropagation();
					cb();
				});
			};
			mk("详情", () => {
				this.detailId = this.detailId === r.id ? null : r.id;
				this.render();
			});
			mk("导出", () => void this.exportOne(r));
			mk("导入", () => this.importOne(r));
			mk("重置", () => this.resetOne(r));
			row.addEventListener("click", () => {
				this.detailId = this.detailId === r.id ? null : r.id;
				this.render();
			});
			if (this.detailId === r.id) this.renderDetail(table, r, host);
		}
	}

	/**
	 * 数据治理 / 设置快照（2026-12-04）。
	 * 数据片 Top 5 定位膨胀；孤儿数据片可导出/清理；设置快照可手动创建、一键恢复。
	 * 快照恢复会整份覆盖 data.json，所以必须二次确认并 reload。
	 */
	private async renderMaintenance(
		hostEl: HTMLElement,
		snap: DiagnosticsSnapshot,
		host: DiagnosticsHost,
	): Promise<void> {
		const box = hostEl.createDiv({ cls: "myobs-diagnostics__maint" });
		const head = box.createDiv({ cls: "myobs-diagnostics__maint-head" });
		head.createEl("h3", { text: "数据治理" });
		head.createSpan({ cls: "myobs-diagnostics__hint", text: "数据片审计 · 孤儿数据 · 设置快照" });

		// 数据片 Top 5
		const top = snap.rows
			.filter((r) => r.dataBytes > 0)
			.sort((a, b) => b.dataBytes - a.dataBytes)
			.slice(0, 5);
		if (top.length) {
			const topBox = box.createDiv({ cls: "myobs-diagnostics__top" });
			topBox.createDiv({ cls: "myobs-diagnostics__subhead", text: "数据片 Top 5" });
			for (const r of top) {
				const line = topBox.createDiv({ cls: "myobs-diagnostics__topline" });
				line.createSpan({ cls: "myobs-diagnostics__topname", text: r.name });
				line.createSpan({ cls: "myobs-diagnostics__topmeta", text: `${formatBytes(r.dataBytes)} · ${r.dataKeys} 键` });
			}
		}

		// 孤儿数据片
		if (snap.orphanSlices.length) {
			const orphanBox = box.createDiv({ cls: "myobs-diagnostics__orphans" });
			orphanBox.createDiv({
				cls: "myobs-diagnostics__subhead",
				text: `孤儿数据片 ${snap.orphanSlices.length}（已归档到 _trash/plugin-data）`,
			});
			orphanBox.createDiv({
				cls: "myobs-diagnostics__hint",
				text: "这些模块已不在 descriptors 里；导出是最后一份完整数据，清理只移除 data.json 里的残片。",
			});
			for (const o of snap.orphanSlices) {
				const row = orphanBox.createDiv({ cls: "myobs-diagnostics__orphan" });
				row.createSpan({ cls: "myobs-diagnostics__orphan-name", text: o.id });
				row.createSpan({ cls: "myobs-diagnostics__orphan-meta", text: `${formatBytes(o.bytes)} · ${o.keys} 键` });
				const ops = row.createDiv({ cls: "myobs-diagnostics__ops" });
				const exportBtn = ops.createEl("button", { text: "导出" });
				exportBtn.type = "button";
				exportBtn.addEventListener("click", () => {
					const text = host.exportOrphanSlice?.(o.id);
					if (!text) {
						new Notice("导出失败：宿主没有这份数据");
						return;
					}
					void this.plugin
						.writeVaultFile(`孤儿数据-${o.id}-${stamp()}.json`, text)
						.then((path) => new Notice(path ? `已导出：${path}` : "导出失败，详情见控制台"));
				});
				const purgeBtn = ops.createEl("button", { text: "清理", cls: "mod-warning" });
				purgeBtn.type = "button";
				purgeBtn.addEventListener("click", () => {
					if (typeof window.confirm === "function" && !window.confirm(`清理孤儿数据片「${o.id}」？归档文件仍在 _trash，data.json 里的残片会删除。`)) return;
					void host.purgeOrphanSlice?.(o.id).then((ok) => {
						new Notice(ok ? "已清理" : "清理失败（可能已不存在）");
						this.render();
					});
				});
			}
		}

		// 设置快照
		const snapBox = box.createDiv({ cls: "myobs-diagnostics__snaps" });
		const snapHead = snapBox.createDiv({ cls: "myobs-diagnostics__snaphead" });
		snapHead.createDiv({ cls: "myobs-diagnostics__subhead", text: "设置快照" });
		const snapActions = snapHead.createDiv({ cls: "myobs-diagnostics__snapactions" });
		const createBtn = snapActions.createEl("button", { text: "立即快照" });
		createBtn.type = "button";
		createBtn.disabled = !host.createSettingsSnapshot;
		createBtn.addEventListener("click", () => {
			void host.createSettingsSnapshot?.("manual").then((name) => {
				new Notice(name ? `已创建设置快照：${name}` : "快照失败，详情见控制台");
				this.render();
			});
		});
		const listEl = snapBox.createDiv({ cls: "myobs-diagnostics__snaplist" });
		listEl.createDiv({ cls: "myobs-diagnostics__hint", text: "正在读取快照…" });
		if (!host.listSettingsSnapshots) {
			listEl.empty();
			listEl.createDiv({ cls: "myobs-diagnostics__hint", text: "当前宿主未提供设置快照接口。" });
			return;
		}
		let list: SettingsSnapshotInfo[] = [];
		try {
			list = await host.listSettingsSnapshots();
		} catch {
			list = [];
		}
		// 面板可能已经重渲染/销毁；只往仍挂在文档里的节点写。
		if (!listEl.isConnected) return;
		listEl.empty();
		if (!list.length) {
			listEl.createDiv({ cls: "myobs-diagnostics__hint", text: "还没有快照。可点「立即快照」，或等每日自动快照。" });
		} else {
			for (const s of list) {
				const row = listEl.createDiv({ cls: "myobs-diagnostics__snap" });
				const label = row.createDiv({ cls: "myobs-diagnostics__snapname" });
				label.createSpan({ text: s.name });
				label.createSpan({ cls: "myobs-diagnostics__snapmeta", text: `${formatBytes(s.bytes)} · ${new Date(s.mtime).toLocaleString()}` });
				const restore = row.createEl("button", { text: "恢复" });
				restore.type = "button";
				restore.disabled = !host.restoreSettingsSnapshot;
				restore.addEventListener("click", () => {
					if (
						typeof window.confirm === "function" &&
						!window.confirm(`恢复快照「${s.name}」？当前设置会被整份覆盖，随后 Obsidian 重载。`)
					)
						return;
					void host.restoreSettingsSnapshot?.(s.name).then((ok) => {
						if (!ok) {
							new Notice("恢复失败：快照损坏或写入失败，详情见控制台");
							return;
						}
						new Notice("设置已恢复，正在重载…");
						window.setTimeout(() => window.location.reload(), 300);
					});
				});
			}
		}
	}

	/**
	 * 运行时概览卡片（2026-12-13）：模块、内存、CPU、启动、库规模、数据片。
	 * 只读，不触发任何写盘；刷新由顶部「刷新」或状态栏轮询负责。
	 */
	private renderRuntimeCards(
		hostEl: HTMLElement,
		snap: DiagnosticsSnapshot,
		runtime: RuntimeSnapshot,
	): void {
		const box = hostEl.createDiv({ cls: "myobs-diagnostics__runtime" });
		const card = (label: string, value: string, meta: string, level: "ok" | "warn" | "bad" = "ok") => {
			const el = box.createDiv({ cls: `myobs-diagnostics__rtcard is-${level}` });
			el.createDiv({ cls: "myobs-diagnostics__rtlabel", text: label });
			el.createDiv({ cls: "myobs-diagnostics__rtvalue", text: value });
			el.createDiv({ cls: "myobs-diagnostics__rtmeta", text: meta });
		};
		const memoryLevel =
			runtime.memory.rssBytes >= 4 * 1024 ** 3
				? "bad"
				: runtime.memory.rssBytes >= 2.5 * 1024 ** 3
					? "warn"
					: "ok";
		card(
			"模块",
			`${runtime.live} / ${runtime.enabled}`,
			`共 ${runtime.total} · 失败 ${runtime.failed} · 待启动 ${runtime.pending}`,
			runtime.failed > 0 ? "bad" : "ok",
		);
		card(
			"内存 RSS",
			formatBytes(runtime.memory.rssBytes),
			`JS 堆 ${formatBytes(runtime.memory.jsHeapUsedBytes ?? 0)} · external ${formatBytes(runtime.memory.externalBytes)}`,
			memoryLevel,
		);
		card(
			"CPU",
			formatPercent(runtime.cpuPercent),
			"宿主进程 · 状态栏 3 秒采样",
			runtime.cpuPercent !== null && runtime.cpuPercent >= 80 ? "warn" : "ok",
		);
		card(
			"启动",
			runtime.hostOnloadMs === null ? "—" : `${runtime.hostOnloadMs} ms`,
			`已运行 ${formatDuration(runtime.uptimeMs)} · ${runtime.bootFinished ? "启动完成" : "启动未完成"}`,
			runtime.bootFinished ? "ok" : "warn",
		);
		card(
			"库规模",
			runtime.vaultScannedAt ? `${formatCount(runtime.vaultFiles)} 文件` : "扫描中",
			`${formatCount(runtime.vaultMarkdown)} Markdown · 30 秒缓存`,
		);
		card(
			"数据片",
			formatBytes(snap.dataBytes),
			`${snap.orphanSlices.length} 孤儿 · ${snap.conflicts.length} 注册冲突`,
			snap.conflicts.length > 0 ? "warn" : "ok",
		);
	}

	/**
	 * 运行操作区：把常用运维动作收在一处。带副作用的按钮都二次确认；
	 * 重载异常模块只碰 state=failed 的行，不碰正常模块。
	 */
	private renderRuntimeOps(
		hostEl: HTMLElement,
		snap: DiagnosticsSnapshot,
		runtime: RuntimeSnapshot,
		host: DiagnosticsHost,
	): void {
		const box = hostEl.createDiv({ cls: "myobs-diagnostics__runops" });
		const head = box.createDiv({ cls: "myobs-diagnostics__runops-head" });
		head.createEl("h3", { text: "运行操作" });
		head.createSpan({
			cls: "myobs-diagnostics__hint",
			text: "带副作用的动作会写盘 / 重载，已加二次确认",
		});
		const row = box.createDiv({ cls: "myobs-diagnostics__runops-actions" });
		const button = (label: string, cb: () => void, opts: { disabled?: boolean; title?: string; cta?: boolean; warning?: boolean } = {}) => {
			const el = row.createEl("button", { text: label, cls: opts.cta ? "mod-cta" : opts.warning ? "mod-warning" : undefined });
			el.type = "button";
			el.disabled = opts.disabled === true;
			if (opts.title) el.title = opts.title;
			el.addEventListener("click", cb);
		};

		button("刷新状态", () => this.render());
		button("复制摘要", () => void this.plugin.copyRuntimeSummary());
		button("导出报告", () => void this.plugin.writeReport(), { cta: true });

		const failedRows = snap.rows.filter((r) => r.state === "failed");
		button(
			failedRows.length ? `重载异常模块（${failedRows.length}）` : "重载异常模块",
			() => {
				if (!failedRows.length) {
					new Notice("没有启动失败的模块");
					return;
				}
				if (
					typeof window.confirm === "function" &&
					!window.confirm(`重载 ${failedRows.length} 个启动失败的模块？会先卸载再执行 onload，未保存的编辑可能丢失。`)
				)
					return;
				void (async () => {
					let ok = 0;
					for (const row of failedRows) {
						try {
							await host.reloadModule(row.id);
							ok++;
						} catch (error) {
							console.error(`[diagnostics] 重载 ${row.id} 失败`, error);
						}
					}
					new Notice(`已重载 ${ok}/${failedRows.length} 个异常模块`);
					this.render();
				})();
			},
			{
				disabled: failedRows.length === 0,
				title: failedRows.length
					? failedRows.map((r) => r.name).join(" / ")
					: "当前没有启动失败的模块",
			},
		);

		button("打开插件设置", () => {
			const setting = (this.app as unknown as {
				setting?: { open?: () => void; openTabById?: (id: string) => void };
			}).setting;
			setting?.open?.();
			setting?.openTabById?.(this.plugin.manifest.id);
		});

		button(
			"开发者工具",
			() => {
				const opened = host.openDeveloperTools?.() === true;
				if (!opened) new Notice("当前 Obsidian 未暴露 Electron remote，无法打开开发者工具");
			},
			{
				disabled: !host.openDeveloperTools,
				title: host.openDeveloperTools ? "在独立窗口打开 DevTools" : "宿主未提供该接口",
			},
		);

		button(
			runtime.safeMode ? "退出安全模式" : "进入安全模式",
			() => {
				const next = !runtime.safeMode;
				if (
					typeof window.confirm === "function" &&
					!window.confirm(
						next
							? "进入安全模式并重载？只会加载核心模块，未保存的编辑会丢失。"
							: "退出安全模式并重载？所有模块会重新加载，未保存的编辑会丢失。",
					)
				)
					return;
				void host.setSafeMode?.(next);
			},
			{ warning: runtime.safeMode },
		);

		const hint = box.createDiv({ cls: "myobs-diagnostics__hint" });
		hint.setText(
			`状态采样于 ${new Date(runtime.at).toLocaleTimeString()} · 状态栏常驻显示运行模块数与 RSS，点击状态栏可回到本面板。`,
		);
	}

	/**
	 * 索引管理（2026-12-13 用户）：惰性索引开关、进度、队列控制，以及
	 * 「索引当前文件 / 补索引全部 Markdown」。状态来自宿主转发的 md-editor
	 * 快照；本面板不直接读内核。
	 */
	private async renderIndexManager(box: HTMLElement, host: DiagnosticsHost): Promise<void> {
		box.empty();
		let snapshot = emptyIndexSnapshot();
		try {
			snapshot = (await host.indexRuntime?.()) ?? snapshot;
		} catch {
			/* 内核忙：保留空快照，面板仍可操作 */
		}
		if (!box.isConnected) return;
		const head = box.createDiv({ cls: "myobs-diagnostics__indexmgr-head" });
		head.createEl("h3", { text: "索引管理" });
		head.createSpan({
			cls: "myobs-diagnostics__hint",
			text: "惰性索引：启动不扫全库，Markdown 分批补；打开文件与右键菜单可插队",
		});

		const toggle = box.createEl("label", { cls: "myobs-diagnostics__indextoggle" });
		const cb = toggle.createEl("input", { type: "checkbox" });
		cb.checked = snapshot.lazy;
		cb.disabled = !snapshot.supported || !host.indexSetLazy;
		cb.addEventListener("change", () => {
			const want = cb.checked;
			cb.disabled = true;
			void (async () => {
				try {
					await host.indexSetLazy?.(want);
					new Notice(want ? "已开启惰性索引：Markdown 开始分批补索引" : "已关闭惰性索引：下次启动恢复全量同步");
				} catch (error) {
					new Notice(`切换惰性索引失败：${(error as Error).message}`);
				}
				await this.renderIndexManager(box, host);
			})();
		});
		const label = toggle.createSpan();
		label.createEl("strong", { text: "惰性索引" });
		label.createSpan({
			text: snapshot.supported
				? "（启动只排 Markdown 队列，不再逐个 stat 整个库）"
				: "（桌面端且开启 SQLite 索引后可用）",
		});

		const stats = box.createDiv({ cls: "myobs-diagnostics__indexstats" });
		const card = (labelText: string, value: string, meta: string) => {
			const el = stats.createDiv({ cls: "myobs-diagnostics__indexcard" });
			el.createDiv({ cls: "myobs-diagnostics__indexlabel", text: labelText });
			el.createDiv({ cls: "myobs-diagnostics__indexvalue", text: value });
			el.createDiv({ cls: "myobs-diagnostics__indexmeta", text: meta });
		};
		card("内核", snapshot.kernelRunning ? "运行中" : "未运行", snapshot.enabled ? "SQLite 索引已启用" : "SQLite 索引已关闭");
		card("已索引文件", formatCount(snapshot.indexedFiles), `库内 Markdown ${formatCount(snapshot.vaultMarkdown)}`);
		card("索引块", formatCount(snapshot.indexedBlocks), snapshot.lazy ? "惰性模式" : "全量模式");
		card(
			"待补队列",
			formatCount(snapshot.queuePending),
			snapshot.active ? "正在写入内核…" : snapshot.paused ? "已暂停" : "空闲",
		);

		if (snapshot.queueTotal > 0 || snapshot.active) {
			const progress = box.createDiv({ cls: "myobs-diagnostics__indexprogress" });
			const track = progress.createDiv({ cls: "myobs-diagnostics__indextrack" });
			const total = Math.max(1, snapshot.queueTotal);
			const done = Math.min(total, snapshot.queueProcessed);
			const fill = track.createDiv({ cls: "myobs-diagnostics__indexfill" });
			fill.style.width = `${Math.round((done / total) * 100)}%`;
			progress.createSpan({
				text: `本轮 ${formatCount(done)} / ${formatCount(snapshot.queueTotal)} · 待处理 ${formatCount(snapshot.queuePending)}`,
			});
			if (snapshot.currentLabel) {
				progress.createSpan({ cls: "myobs-diagnostics__indexcurrent", text: snapshot.currentLabel });
			}
		}

		const actions = box.createDiv({ cls: "myobs-diagnostics__runops-actions" });
		const button = (labelText: string, cb: () => void, opts: { disabled?: boolean; title?: string; cta?: boolean } = {}) => {
			const el = actions.createEl("button", { text: labelText, cls: opts.cta ? "mod-cta" : undefined });
			el.type = "button";
			el.disabled = opts.disabled === true;
			if (opts.title) el.title = opts.title;
			el.addEventListener("click", cb);
		};
		button("刷新", () => void this.renderIndexManager(box, host));
		button(
			"索引当前文件",
			() => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md") {
					new Notice("当前没有打开 Markdown 文件");
					return;
				}
				const job = host.indexPaths?.([file.path], false);
				if (!job) {
					new Notice("索引模块未运行");
					return;
				}
				void job
					.then((r) => new Notice(`索引完成：${r?.files ?? 0} 个文件 · ${r?.ms ?? 0}ms`))
					.catch((error) => new Notice(`索引失败：${(error as Error).message}`));
			},
			{ disabled: !snapshot.kernelRunning || !host.indexPaths, title: "立即索引当前打开的 Markdown" },
		);
		button(
			"补索引全部 Markdown",
			() => {
				const job = host.indexAllMarkdown?.();
				if (!job) {
					new Notice("索引模块未运行");
					return;
				}
				void job
					.then((r) => {
						new Notice(`补索引完成：${r?.files ?? 0} 个文件 · ${r?.ms ?? 0}ms`);
						void this.renderIndexManager(box, host);
					})
					.catch((error) => new Notice(`补索引失败：${(error as Error).message}`));
			},
			{ disabled: !snapshot.kernelRunning || !host.indexAllMarkdown, cta: true },
		);
		button(snapshot.paused ? "继续队列" : "暂停队列", () => {
			const job = host.indexSetPaused?.(!snapshot.paused);
			if (job) void job.then(() => this.renderIndexManager(box, host));
		}, { disabled: !snapshot.lazy || !host.indexSetPaused });
		button("清空队列", () => {
			const job = host.indexClearQueue?.();
			if (job) void job.then(() => this.renderIndexManager(box, host));
		}, { disabled: !snapshot.lazy || snapshot.queuePending === 0 || !host.indexClearQueue });

		const meta = box.createDiv({ cls: "myobs-diagnostics__hint" });
		meta.setText(
			snapshot.lastFinishedAt
				? `最近完成 ${new Date(snapshot.lastFinishedAt).toLocaleTimeString()}${snapshot.lastError ? ` · 最近错误：${snapshot.lastError}` : ""}`
				: snapshot.lastError
					? `最近错误：${snapshot.lastError}`
					: "尚未执行索引任务",
		);
	}

	/**
	 * 启动瀑布：宿主 onload 一根总条，下面列出耗时最高的模块。
	 * 超过预算标红，并给一个「停用」按钮（写 enabled=false 后立即卸载）。
	 */
	private renderBootWaterfall(hostEl: HTMLElement, snap: DiagnosticsSnapshot, host: DiagnosticsHost): void {
		const withMs = snap.rows
			.filter((r) => typeof r.initMs === "number" && (r.initMs ?? 0) > 0)
			.sort((a, b) => (b.initMs ?? 0) - (a.initMs ?? 0))
			.slice(0, 12);
		const hostMs = snap.hostOnloadMs ?? 0;
		const box = hostEl.createDiv({ cls: "myobs-diagnostics__boot" });
		const head = box.createDiv({ cls: "myobs-diagnostics__boot-head" });
		head.createEl("h3", { text: "启动耗时" });
		head.createSpan({
			cls: "myobs-diagnostics__hint",
			text: `预算：单模块 < ${MODULE_BUDGET_MS} ms · 宿主 < ${HOST_BUDGET_MS} ms`,
		});
		const scale = Math.max(hostMs, ...withMs.map((r) => r.initMs ?? 0), MODULE_BUDGET_MS);

		const bar = (label: string, ms: number, bad: boolean, extra?: HTMLElement) => {
			const row = box.createDiv({ cls: "myobs-diagnostics__boot-row" + (bad ? " is-over" : "") });
			row.createSpan({ cls: "myobs-diagnostics__boot-name", text: label });
			const track = row.createDiv({ cls: "myobs-diagnostics__boot-track" });
			const fill = track.createDiv({ cls: "myobs-diagnostics__boot-fill" });
			fill.style.width = `${Math.min(100, Math.round((ms / scale) * 100))}%`;
			row.createSpan({ cls: "myobs-diagnostics__boot-ms", text: `${Math.round(ms)} ms` });
			if (extra) row.appendChild(extra);
			return row;
		};
		bar("宿主 onload", hostMs, hostMs >= HOST_BUDGET_MS);
		for (const r of withMs) {
			const over = (r.initMs ?? 0) >= MODULE_BUDGET_MS;
			const btn = document.createElement("button");
			btn.type = "button";
			btn.textContent = "停用";
			btn.className = "myobs-diagnostics__boot-disable";
			btn.title = "写入 enabled=false 并立即卸载；下次启动不再加载";
			btn.addEventListener("click", () => {
				if (!host.disableModule) {
					new Notice("宿主未提供停用接口（需要重启后生效）");
					return;
				}
				if (typeof window.confirm === "function" && !window.confirm(`停用「${r.name}」？模块会立即卸载，重启后也不再加载。`)) return;
				void host.disableModule(r.id).then((ok) => {
					new Notice(ok ? `已停用 ${r.name}` : `停用 ${r.name} 失败`);
					this.render();
				});
			});
			bar(r.name, r.initMs ?? 0, over, btn);
		}
	}

	private focusSearch(): void {
		window.setTimeout(() => {
			// 重绘后把焦点还给搜索框（输入不丢字）。
			const el = this.contentEl.querySelector<HTMLInputElement>(".myobs-diagnostics__filter input[type=text]");
			el?.focus();
		}, 0);
	}

	private isIssue(r: ModuleDiagnosticRow, snap: DiagnosticsSnapshot): boolean {
		if (r.state === "failed" || r.state === "standalone") return true;
		if ((r.initMs ?? 0) >= 150) return true;
		const involved = snap.conflicts.some((c) => c.modules.includes(r.id));
		return involved;
	}

	private renderDetail(hostEl: HTMLElement, r: ModuleDiagnosticRow, host: DiagnosticsHost): void {
		const box = hostEl.createDiv({ cls: "myobs-diagnostics__detail" });
		const left = box.createDiv({ cls: "myobs-diagnostics__detail-meta" });
		left.createDiv({ text: `id：${r.id}` });
		left.createDiv({ text: `启动顺序：${r.order}${r.desktopOnly ? " · 桌面专用" : ""}` });
		if (r.subPages.length) left.createDiv({ text: `附属设置页：${r.subPages.join(" / ")}` });
		if (r.standaloneId) left.createDiv({ text: `独立版 id：${r.standaloneId}` });
		if (r.viewTypes.length) left.createDiv({ text: `视图：${r.viewTypes.join(" / ")}` });
		if (r.commands.length) left.createDiv({ text: `命令：${r.commands.join(" / ")}` });
		if (r.error) left.createDiv({ cls: "myobs-diagnostics__error", text: `错误：${r.error}` });
		const pre = box.createEl("pre", { cls: "myobs-diagnostics__json" });
		const data = host.moduleDataSlice(r.id);
		const json = JSON.stringify(data, null, 2) ?? "{}";
		pre.setText(json.length > 4000 ? json.slice(0, 4000) + "\n…（已截断，导出可见全文）" : json);
	}

	private async exportOne(r: ModuleDiagnosticRow): Promise<void> {
		const host = this.host();
		if (!host) return;
		const text = JSON.stringify(host.moduleDataSlice(r.id), null, 2);
		const path = await this.plugin.writeVaultFile(`模块数据-${r.id}-${stamp()}.json`, text);
		if (path) new Notice(`已导出 ${r.name}：${path}`);
	}

	private importOne(r: ModuleDiagnosticRow): void {
		const host = this.host();
		if (!host) return;
		new ImportModal(this.app, r, host, () => this.render()).open();
	}

	private async resetOne(r: ModuleDiagnosticRow): Promise<void> {
		const host = this.host();
		if (!host) return;
		const ok = typeof window.confirm === "function" ? window.confirm(`把「${r.name}」的数据片重置为空对象？模块会重新启动一次。`) : true;
		if (!ok) return;
		await host.setModuleData(r.id, {}, true);
		new Notice(`已重置 ${r.name} 并重新启动`);
		this.render();
	}
}

// ---------------------------------------------------------------- 导入弹窗

class ImportModal extends Modal {
	private textEl!: HTMLTextAreaElement;
	private previewEl!: HTMLElement;
	private parsed: unknown = null;
	private preview: DataPreview | null = null;

	constructor(
		app: import("obsidian").App,
		private row: ModuleDiagnosticRow,
		private host: DiagnosticsHost,
		private onDone: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("myobs-diagnostics__import");
		contentEl.createEl("h2", { text: `导入数据：${this.row.name}` });
		contentEl.createEl("p", {
			text: "粘贴该模块的 JSON 对象。先「预演」看键级差异，确认后再写入。",
			cls: "myobs-diagnostics__hint",
		});
		this.textEl = contentEl.createEl("textarea");
		this.textEl.placeholder = JSON.stringify(this.host.moduleDataSlice(this.row.id), null, 2);
		this.previewEl = contentEl.createDiv({ cls: "myobs-diagnostics__preview" });
		const bar = contentEl.createDiv({ cls: "myobs-diagnostics__import-bar" });
		const previewBtn = bar.createEl("button", { text: "预演" });
		previewBtn.type = "button";
		previewBtn.addEventListener("click", () => this.runPreview());
		const applyBtn = bar.createEl("button", { text: "写入并重载", cls: "mod-cta" });
		applyBtn.type = "button";
		applyBtn.addEventListener("click", () => void this.apply());
		const cancel = bar.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
	}

	private runPreview(): boolean {
		this.preview = this.host.previewModuleData(this.row.id, this.textEl.value);
		this.previewEl.empty();
		if (!this.preview.ok) {
			this.previewEl.createDiv({ cls: "myobs-diagnostics__error", text: this.preview.error ?? "解析失败" });
			// 保留原始输入，允许改正后重试。
			try {
				this.parsed = JSON.parse(this.textEl.value);
			} catch {
				this.parsed = null;
			}
			return false;
		}
		this.parsed = JSON.parse(this.textEl.value);
		const p = this.preview;
		this.previewEl.createDiv({
			text: `体积 ${formatBytes(p.oldBytes)} → ${formatBytes(p.newBytes)}`,
		});
		for (const k of p.addedKeys) this.previewEl.createDiv({ cls: "is-add", text: `+ 新增键 ${k}` });
		for (const k of p.removedKeys) this.previewEl.createDiv({ cls: "is-del", text: `- 删除键 ${k}` });
		for (const k of p.typeChangedKeys) this.previewEl.createDiv({ cls: "is-type", text: `~ 类型变化 ${k}` });
		if (!p.addedKeys.length && !p.removedKeys.length && !p.typeChangedKeys.length) {
			this.previewEl.createDiv({ text: "键结构未变化（只是值不同）" });
		}
		return true;
	}

	private async apply(): Promise<void> {
		if (!this.runPreview() || !this.preview?.ok || this.parsed === null) {
			new Notice("先修正 JSON 再写入");
			return;
		}
		await this.host.setModuleData(this.row.id, this.parsed, true);
		new Notice(`已写入 ${this.row.name} 并重新启动模块`);
		this.onDone();
		this.close();
	}
}
