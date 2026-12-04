/**
 * 待处理中心（2026-12-04）。
 *
 * 各模块已经在产出「需要人看一眼」的东西，但散在不同面板：巡检的几百条、
 * 冲突副本、启动失败/超预算的模块。这里只做聚合与忽略，不复制它们的能力：
 *   - 模块类来自宿主 diagnosticsSnapshot（失败 / onload ≥150ms）；
 *   - 同步冲突来自 time-machine 的 scanConflicts（Dropbox/Syncthing/iCloud/手动）；
 *   - 库问题来自 vault-lint 最近一次扫描结果（规则级汇总，不逐条刷屏）。
 *
 * 「处理」= 跳到对应面板/文件；「忽略」按 7 / 30 天记在本地数据片里。
 */
import { ItemView, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { activeItems, groupByKind, pruneIgnored, TRIAGE_KIND_LABELS, type IgnoreMap, type TriageItem } from "./items";
import { RULE_LABELS, RULE_ORDER, type LintResult } from "../../vault-lint/src/lint";

export const VIEW_TRIAGE = "myobsidian-triage";

const HOST_ID = "obsidian-my-obsidian";
const SLOW_MS = 150;

interface TriageData {
	ignored: IgnoreMap;
	lastLintAt: number;
}

interface DiagnosticsRowLike {
	id: string;
	name: string;
	state: string;
	initMs: number | null;
	error?: string;
}

interface HostLike {
	diagnosticsSnapshot?(): { rows: DiagnosticsRowLike[]; live: number; total: number };
	moduleInstance?(id: string): unknown;
}

function fmtUntil(ms: number): string {
	const d = new Date(ms);
	const pad = (v: number) => String(v).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default class TriagePlugin extends Plugin {
	data: TriageData = { ignored: {}, lastLintAt: 0 };
	/** 本次会话是否刚扫过库；重启后 lastLintAt 还在，但结果缓存没了。 */
	lintFresh = false;

	async onload(): Promise<void> {
		const raw = (await this.loadData()) as Partial<TriageData> | null;
		this.data = {
			ignored: raw?.ignored && typeof raw.ignored === "object" ? (raw.ignored as IgnoreMap) : {},
			lastLintAt: typeof raw?.lastLintAt === "number" ? raw.lastLintAt : 0,
		};
		this.data.ignored = pruneIgnored(this.data.ignored);

		this.registerView(VIEW_TRIAGE, (leaf) => new TriageView(leaf, this));
		this.addRibbonIcon("list-checks", "待处理", () => void this.open());
		this.addCommand({ id: "open-triage", name: "打开待处理中心", callback: () => void this.open() });
		this.addCommand({
			id: "triage-scan-lint",
			name: "待处理：扫描库问题",
			callback: () => void this.scanLint(true).then(() => this.open()),
		});
	}

	async save(): Promise<void> {
		await this.saveData(this.data);
	}

	private async open(): Promise<void> {
		const leaf = this.app.workspace.getLeavesOfType(VIEW_TRIAGE)[0] ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TRIAGE, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	private host(): HostLike | null {
		const plugins = (this.app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins?.plugins;
		return (plugins?.[HOST_ID] as HostLike | undefined) ?? null;
	}

	private moduleApi<T>(id: string): T | null {
		const api = this.host()?.moduleInstance?.(id);
		return (api as T | undefined) ?? null;
	}

	/** 跑一遍巡检并缓存结果；面板与命令共用。 */
	async scanLint(notify = false): Promise<LintResult | null> {
		const lint = this.moduleApi<{ scan(): Promise<LintResult | null> }>("vault-lint");
		if (!lint) {
			new Notice("库巡检模块未启用");
			return null;
		}
		new Notice("正在扫描全库…");
		const result = await lint.scan();
		if (result) {
			this.data.lastLintAt = Date.now();
			this.lintFresh = true;
			await this.save();
			if (notify) new Notice(`扫描完成：${result.issues.length} 个问题`);
		}
		return result;
	}

	async collect(): Promise<TriageItem[]> {
		const items: TriageItem[] = [];

		// 1) 模块：启动失败 / 加载慢
		const snap = this.host()?.diagnosticsSnapshot?.();
		for (const row of snap?.rows ?? []) {
			if (row.state === "failed") {
				items.push({
					key: `module:${row.id}`,
					kind: "module",
					title: `${row.name} 启动失败`,
					detail: row.error ?? "没有错误信息，打开体检面板看详情",
					module: "diagnostics",
				});
			} else if (typeof row.initMs === "number" && row.initMs >= SLOW_MS) {
				items.push({
					key: `slow:${row.id}`,
					kind: "slow",
					title: `${row.name} 加载 ${row.initMs} ms`,
					detail: `超过 ${SLOW_MS} ms 预算，可在体检面板里停用或观察`,
					module: "diagnostics",
				});
			}
		}

		// 2) 同步冲突副本
		const tm = this.moduleApi<{ scanConflicts(): Array<{ path: string; originalPath: string; vendor: string; hint: string }> }>(
			"time-machine",
		);
		if (tm) {
			const conflicts = tm.scanConflicts();
			for (const c of conflicts.slice(0, 50)) {
				items.push({
					key: `conflict:${c.path}`,
					kind: "conflict",
					title: `${c.path.split("/").pop() ?? c.path}`,
					detail: `${c.vendor}：正本 ${c.originalPath}${c.hint ? ` · ${c.hint}` : ""}`,
					module: "time-machine",
					path: c.path,
				});
			}
			if (conflicts.length > 50) {
				items.push({
					key: "conflict:more",
					kind: "conflict",
					title: `还有 ${conflicts.length - 50} 个冲突副本`,
					detail: "打开版本中心逐个处理或批量忽略",
					module: "time-machine",
				});
			}
		}

		// 3) 库问题：最近一次检结果的规则级汇总
		const lint = this.moduleApi<{ lastResult?: LintResult | null }>("vault-lint");
		const result = lint?.lastResult ?? null;
		if (result) {
			for (const rule of RULE_ORDER) {
				const list = result.issues.filter((i) => i.rule === rule);
				if (!list.length) continue;
				items.push({
					key: `lint:${rule}`,
					kind: "lint",
					title: `${RULE_LABELS[rule]} ${list.length} 条`,
					detail: list
						.slice(0, 3)
						.map((i) => i.path)
						.join(" · ") + (list.length > 3 ? " …" : ""),
					module: "vault-lint",
					path: list[0]?.path,
				});
			}
		}

		// 4) 保养计划失败：不静默，进待处理
		const maint = this.moduleApi<{ data?: { planLastResult?: string; planLastAt?: number } }>("maintenance");
		const planResult = maint?.data?.planLastResult ?? "";
		if (planResult.includes("失败")) {
			items.push({
				key: "maintenance:plan",
				kind: "maintenance",
				title: "定期保养失败",
				detail: `${planResult}${maint?.data?.planLastAt ? ` · ${new Date(maint.data.planLastAt).toLocaleString()}` : ""}`,
				module: "maintenance",
			});
		}

		return items;
	}

	async ignore(key: string, days: number): Promise<void> {
		this.data.ignored[key] = Date.now() + days * 24 * 60 * 60 * 1000;
		this.data.ignored = pruneIgnored(this.data.ignored);
		await this.save();
	}
}

// ---------------------------------------------------------------- 视图

class TriageView extends ItemView {
	private items: TriageItem[] = [];
	private loading = false;
	private error = "";

	constructor(leaf: WorkspaceLeaf, private plugin: TriagePlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TRIAGE;
	}
	getDisplayText(): string {
		return "待处理";
	}
	getIcon(): string {
		return "list-checks";
	}

	async onOpen(): Promise<void> {
		await this.refresh();
	}

	private async refresh(): Promise<void> {
		if (this.loading) return;
		this.loading = true;
		this.error = "";
		this.render();
		try {
			this.items = await this.plugin.collect();
		} catch (e) {
			this.error = `收集失败：${(e as Error).message}`;
		} finally {
			this.loading = false;
			this.render();
		}
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-triage");

		const bar = contentEl.createDiv({ cls: "myobs-triage__bar" });
		bar.createEl("h2", { text: "待处理" });
		const shown = activeItems(this.items, this.plugin.data.ignored);
		const stats = bar.createDiv({ cls: "myobs-triage__stats" });
		stats.createSpan({ text: `待处理 ${shown.length}` });
		stats.createSpan({
			text: this.plugin.data.lastLintAt
				? `巡检 ${fmtUntil(this.plugin.data.lastLintAt)}${this.plugin.lintFresh ? "" : "（需重扫）"}`
				: "巡检 未扫描",
		});
		const actions = bar.createDiv({ cls: "myobs-triage__actions" });
		const add = (label: string, cb: () => void, cta = false) => {
			const b = actions.createEl("button", { text: label, cls: cta ? "mod-cta" : "" });
			b.type = "button";
			b.addEventListener("click", cb);
		};
		add("刷新", () => void this.refresh());
		add("扫描库问题", () => {
			void this.plugin.scanLint(true).then(() => this.refresh());
		});
		add("打开库巡检", () => void this.openCommand("open-vault-lint"));
		add("打开体检", () => void this.openCommand("open-module-diagnostics"));

		if (this.error) contentEl.createDiv({ cls: "myobs-triage__error", text: this.error });
		if (this.loading) {
			contentEl.createDiv({ cls: "myobs-triage__empty", text: "正在收集…" });
			return;
		}
		if (!shown.length) {
			contentEl.createDiv({
				cls: "myobs-triage__empty",
				text: "现在没有需要处理的事情。巡检结果需要先点「扫描库问题」。",
			});
			return;
		}

		for (const group of groupByKind(shown)) {
			const sec = contentEl.createDiv({ cls: "myobs-triage__group" });
			sec.createEl("h3", { text: `${TRIAGE_KIND_LABELS[group.kind]} ${group.items.length}` });
			for (const item of group.items) {
				const row = sec.createDiv({ cls: "myobs-triage__row" });
				const body = row.createDiv({ cls: "myobs-triage__body" });
				const title = body.createDiv({ cls: "myobs-triage__title", text: item.title });
				title.title = item.detail;
				body.createDiv({ cls: "myobs-triage__detail", text: item.detail });
				const ops = row.createDiv({ cls: "myobs-triage__ops" });
				const handle = ops.createEl("button", { text: "处理" });
				handle.type = "button";
				handle.addEventListener("click", () => void this.handle(item));
				const ig7 = ops.createEl("button", { text: "忽略 7 天" });
				ig7.type = "button";
				ig7.addEventListener("click", () => {
					void this.plugin.ignore(item.key, 7).then(() => this.render());
				});
				const ig30 = ops.createEl("button", { text: "忽略 30 天" });
				ig30.type = "button";
				ig30.addEventListener("click", () => {
					void this.plugin.ignore(item.key, 30).then(() => this.render());
				});
			}
		}
	}

	private async openCommand(id: string): Promise<void> {
		const full = `${HOST_ID}:${id}`;
		const commands = (this.app as unknown as { commands?: { executeCommandById?: (id: string) => boolean } }).commands;
		commands?.executeCommandById?.(full);
	}

	private async handle(item: TriageItem): Promise<void> {
		if (item.path) {
			const f = this.app.vault.getAbstractFileByPath(item.path);
			if (f instanceof TFile) {
				await this.app.workspace.getLeaf("tab").openFile(f);
				return;
			}
		}
		if (item.module === "diagnostics") await this.openCommand("open-module-diagnostics");
		else if (item.module === "time-machine") await this.openCommand("time-machine-conflicts");
		else await this.openCommand("open-vault-lint");
	}
}
