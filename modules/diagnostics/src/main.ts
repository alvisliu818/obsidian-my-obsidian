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
} from "../../../src/diagnosticsTypes";

export const VIEW_DIAGNOSTICS = "myobsidian-diagnostics";

/** 宿主实例（与模块同一个 app.plugins 表，只是取到的是宿主插件对象）。 */
interface DiagnosticsHost {
	diagnosticsSnapshot(): DiagnosticsSnapshot;
	moduleDataSlice(id: string): unknown;
	previewModuleData(id: string, text: string): DataPreview;
	setModuleData(id: string, data: unknown, reload?: boolean): Promise<boolean>;
	reloadModule(id: string): Promise<void>;
	/** 停用并从内存卸载该模块（下次启动不再加载）。 */
	disableModule?(id: string): Promise<boolean>;
	loadedModuleIds(): string[];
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
	"mobile-skip": "移动端跳过",
};

function formatBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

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

		this.addRibbonIcon("stethoscope", "模块体检", () => void this.open());

		this.addCommand({
			id: "open-module-diagnostics",
			name: "打开模块体检",
			callback: () => void this.open(),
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
		const lines: string[] = [];
		lines.push(`# 模块体检报告`, "", `- 生成时间：${new Date().toLocaleString()}`, `- 版本：${snap.version}`, "");
		lines.push(
			`- 模块：${snap.live}/${snap.enabled}/${snap.total} 已启动 · 数据片 ${formatBytes(snap.dataBytes)} · 宿主 onload ${snap.hostOnloadMs ?? "?"} ms`,
			"",
		);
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
		return "模块体检";
	}
	getIcon(): string {
		return "stethoscope";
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

		// ---- 概览条 ----
		const bar = contentEl.createDiv({ cls: "myobs-diagnostics__bar" });
		bar.createEl("h2", { text: "模块体检" });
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

		// ---- 启动瀑布 ----
		this.renderBootWaterfall(contentEl, snap, host);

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
