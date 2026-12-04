/**
 * 库巡检面板（2026-12-04）。
 *
 * 规则本身在 lint.ts（纯函数、有单测）；这里只负责把库读成 NoteInfo/FileInfo、
 * 跑一遍规则、按规则分组展示，并把结果导出成可保存的 Markdown 报告。
 *
 * 全库扫描是显式动作（按钮/命令），不在启动时做：55k 文件的库读一遍正文要几秒，
 * 不该占用启动预算。
 */
import { ItemView, Modal, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import {
	DEFAULT_LINT_OPTIONS,
	RULE_LABELS,
	RULE_ORDER,
	runLint,
	type FileInfo,
	type LintIssue,
	type LintOptions,
	type LintResult,
	type NoteInfo,
} from "./lint";

export const VIEW_VAULT_LINT = "myobsidian-vault-lint";

interface LintSettings {
	staleDays: number;
	requiredKeys: string[];
	maxNotes: number;
}

const DEFAULT_SETTINGS: LintSettings = {
	staleDays: DEFAULT_LINT_OPTIONS.staleDays,
	requiredKeys: [],
	maxNotes: 8000,
};

function stamp(): string {
	return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
}

/** 可自动修的三类问题；其余（重名/陈旧/缺字段/标签）保留人工判断。 */
type FixKind = "broken-link" | "empty-note" | "orphan-attachment";

interface UndoManifest {
	at: string;
	moves: Array<{ from: string; to: string }>;
	created: string[];
}

const TRASH_ROOT = "_trash/vault-lint";

export default class VaultLintPlugin extends Plugin {
	settings: LintSettings = { ...DEFAULT_SETTINGS };
	/** 最近一次扫描结果（待处理中心直接读，不再重新扫一遍）。 */
	lastResult: LintResult | null = null;

	async onload(): Promise<void> {
		const raw = (await this.loadData()) as Partial<LintSettings> | null;
		this.settings = {
			staleDays: typeof raw?.staleDays === "number" ? raw.staleDays : DEFAULT_SETTINGS.staleDays,
			requiredKeys: Array.isArray(raw?.requiredKeys)
				? raw.requiredKeys.filter((k): k is string => typeof k === "string" && !!k.trim())
				: [],
			maxNotes: typeof raw?.maxNotes === "number" ? raw.maxNotes : DEFAULT_SETTINGS.maxNotes,
		};

		this.registerView(VIEW_VAULT_LINT, (leaf) => new VaultLintView(leaf, this));
		this.addRibbonIcon("shield-check", "库巡检", () => void this.open());
		this.addCommand({
			id: "open-vault-lint",
			name: "打开库巡检",
			callback: () => void this.open(),
		});
		this.addCommand({
			id: "vault-lint-report",
			name: "库巡检并生成报告",
			callback: () => void this.writeReport(),
		});
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	private async open(): Promise<void> {
		const leaf = this.app.workspace.getLeavesOfType(VIEW_VAULT_LINT)[0] ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_VAULT_LINT, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	/** 读全库 → 跑规则。面板与命令共用，返回 null 表示被取消。 */
	async scan(): Promise<LintResult | null> {
		const inTrash = (path: string) => path.startsWith("_trash/") || path.startsWith(".trash/");
		const mdFiles = this.app.vault.getMarkdownFiles().filter((f) => !inTrash(f.path));
		const limited = mdFiles.slice(0, this.settings.maxNotes);
		if (mdFiles.length > limited.length) {
			new Notice(`笔记超过 ${this.settings.maxNotes} 个，本次只扫前 ${this.settings.maxNotes} 个（可在面板设置里调大）`);
		}
		const notes: NoteInfo[] = [];
		for (const f of limited) {
			let content = "";
			try {
				content = await this.app.vault.cachedRead(f);
			} catch {
				continue;
			}
			notes.push({
				path: f.path,
				name: f.name,
				basename: f.basename,
				content,
				mtime: f.stat?.mtime ?? 0,
			});
		}
		const attachments: FileInfo[] = this.app.vault
			.getFiles()
			.filter((f) => f.extension !== "md" && !inTrash(f.path))
			.map((f) => ({ path: f.path, name: f.name, basename: f.basename, extension: f.extension }));
		const options: LintOptions = {
			staleDays: this.settings.staleDays,
			requiredKeys: this.settings.requiredKeys,
			emptyThreshold: DEFAULT_LINT_OPTIONS.emptyThreshold,
		};
		const result = runLint(notes, attachments, options);
		this.lastResult = result;
		return result;
	}

	async writeReport(): Promise<void> {
		const result = await this.scan();
		if (!result) return;
		const lines: string[] = [];
		lines.push(`# 库巡检报告`, "", `- 生成时间：${new Date().toLocaleString()}`, `- 扫描笔记 ${result.scannedNotes} · 附件 ${result.scannedAttachments}`, "");
		lines.push(`| 规则 | 条数 |`, `| --- | --- |`);
		for (const rule of RULE_ORDER) lines.push(`| ${RULE_LABELS[rule]} | ${result.counts[rule]} |`);
		lines.push("");
		for (const rule of RULE_ORDER) {
			const list = result.issues.filter((i) => i.rule === rule);
			if (!list.length) continue;
			lines.push(`## ${RULE_LABELS[rule]}（${list.length}）`, "");
			for (const i of list.slice(0, 300)) lines.push(`- \`${i.path}\` — ${i.detail}`);
			if (list.length > 300) lines.push(`- ……另有 ${list.length - 300} 条，见面板`);
			lines.push("");
		}
		try {
			const folder = "Diagnostics";
			if (!(await this.app.vault.adapter.exists(folder))) await this.app.vault.createFolder(folder);
			const path = `${folder}/库巡检-${stamp()}.md`;
			await this.app.vault.create(path, lines.join("\n"));
			new Notice(`已生成库巡检报告：${path}`);
		} catch (e) {
			new Notice(`写报告失败：${(e as Error).message}`);
		}
	}

	// ------------------------------------------------------------ 修复 / 撤销

	private async mkdirp(path: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const parts = path.split("/").filter(Boolean);
		let cur = "";
		for (const part of parts) {
			cur = cur ? `${cur}/${part}` : part;
			if (!(await adapter.exists(cur))) {
				try {
					await adapter.mkdir(cur);
				} catch {
					/* 并发/已存在：忽略 */
				}
			}
		}
	}

	/** 修复三类安全项：补建断链目标、空笔记移入回收目录、孤立附件移入回收目录。 */
	async applyFixes(kinds: FixKind[], result: LintResult): Promise<number> {
		const dir = `${TRASH_ROOT}/${stamp()}`;
		await this.mkdirp(`${dir}/files`);
		const manifest: UndoManifest = { at: new Date().toISOString(), moves: [], created: [] };
		let done = 0;

		const moveToTrash = async (path: string) => {
			const target = `${dir}/files/${path}`;
			await this.mkdirp(target.slice(0, target.lastIndexOf("/")));
			try {
				await this.app.vault.adapter.rename(path, target);
				manifest.moves.push({ from: path, to: target });
				done++;
			} catch (e) {
				console.warn("[vault-lint] 移动失败", path, e);
			}
		};

		if (kinds.includes("empty-note")) {
			for (const issue of result.issues.filter((i) => i.rule === "empty-note")) {
				await moveToTrash(issue.path);
			}
		}
		if (kinds.includes("orphan-attachment")) {
			for (const issue of result.issues.filter((i) => i.rule === "orphan-attachment")) {
				await moveToTrash(issue.path);
			}
		}
		if (kinds.includes("broken-link")) {
			const seen = new Set<string>();
			for (const issue of result.issues.filter((i) => i.rule === "broken-link")) {
				const target = issue.related?.[0]?.trim();
				if (!target || seen.has(target)) continue;
				// 带扩展名的多半是图片/PDF，不自动补建
				if (/\.[a-z0-9]{1,6}$/i.test(target)) continue;
				const slash = issue.path.lastIndexOf("/");
				const folder = slash >= 0 ? issue.path.slice(0, slash) : "";
				const clean = target.replace(/^\/+/, "");
				const path = `${folder ? `${folder}/` : ""}${clean}${clean.endsWith(".md") ? "" : ".md"}`;
				if (this.app.vault.getAbstractFileByPath(path)) continue;
				seen.add(target);
				try {
					await this.app.vault.create(path, `# ${clean.split("/").pop() ?? clean}\n\n`);
					manifest.created.push(path);
					done++;
				} catch (e) {
					console.warn("[vault-lint] 补建失败", path, e);
				}
			}
		}

		if (done > 0) {
			await this.app.vault.adapter.write(`${dir}/undo.json`, JSON.stringify(manifest, null, 2));
		}
		return done;
	}

	/** 撤销最近一次修复：把移走的文件放回、删掉补建的笔记。 */
	async undoLastFix(): Promise<{ restored: number; removed: number } | null> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(TRASH_ROOT))) return null;
		const folders = (await adapter.list(TRASH_ROOT)).folders ?? [];
		const candidates = folders
			.map((f) => f.split("/").pop() ?? "")
			.filter(Boolean)
			.sort()
			.reverse();
		for (const name of candidates) {
			const manifestPath = `${TRASH_ROOT}/${name}/undo.json`;
			if (!(await adapter.exists(manifestPath))) continue;
			const raw = JSON.parse(await adapter.read(manifestPath)) as UndoManifest;
			let restored = 0;
			let removed = 0;
			for (const move of raw.moves ?? []) {
				if (!(await adapter.exists(move.to))) continue;
				await this.mkdirp(move.from.slice(0, move.from.lastIndexOf("/")));
				try {
					await adapter.rename(move.to, move.from);
					restored++;
				} catch (e) {
					console.warn("[vault-lint] 还原失败", move.from, e);
				}
			}
			for (const path of raw.created ?? []) {
				const f = this.app.vault.getAbstractFileByPath(path);
				if (f instanceof TFile) {
					await this.app.vault.delete(f, true);
					removed++;
				}
			}
			// 标记已撤销，避免重复点
			await adapter.rename(manifestPath, `${TRASH_ROOT}/${name}/undo.done.json`).catch(() => {});
			return { restored, removed };
		}
		return null;
	}
}

// ---------------------------------------------------------------- 修复弹窗

interface FixOption {
	kind: FixKind;
	label: string;
	count: number;
	hint: string;
}

class FixModal extends Modal {
	private chosen = new Set<FixKind>(["empty-note", "orphan-attachment"]);

	constructor(
		app: import("obsidian").App,
		private plugin: VaultLintPlugin,
		private result: LintResult,
		private onDone: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("myobs-lint__fix");
		contentEl.createEl("h2", { text: "修复库问题" });
		contentEl.createEl("p", {
			cls: "myobs-lint__hint",
			text: "只处理能安全自动修的三类；重名、陈旧、缺字段、标签写法仍需人工判断。执行前不会有弹窗二次确认，但所有改动都能用「撤销上次修复」还原。",
		});
		const count = (k: FixKind) => this.result.issues.filter((i) => i.rule === k).length;
		const options: FixOption[] = [
			{
				kind: "empty-note",
				label: "空笔记移入回收目录",
				count: count("empty-note"),
				hint: `移动到 ${TRASH_ROOT}/<时间>/files/，可撤销`,
			},
			{
				kind: "orphan-attachment",
				label: "孤立附件移入回收目录",
				count: count("orphan-attachment"),
				hint: "没有任何笔记引用的附件；先确认不需要再执行",
			},
			{
				kind: "broken-link",
				label: "补建断链目标",
				count: count("broken-link"),
				hint: "在来源笔记同目录创建同名空笔记；带扩展名的链接跳过",
			},
		];
		for (const opt of options) {
			const row = contentEl.createDiv({ cls: "myobs-lint__fix-row" });
			const cb = row.createEl("input", { type: "checkbox" });
			cb.checked = this.chosen.has(opt.kind);
			cb.disabled = opt.count === 0;
			cb.addEventListener("change", () => {
				if (cb.checked) this.chosen.add(opt.kind);
				else this.chosen.delete(opt.kind);
			});
			row.createSpan({ cls: "myobs-lint__fix-label", text: `${opt.label}（${opt.count}）` });
			row.createSpan({ cls: "myobs-lint__hint", text: opt.hint });
		}
		const bar = contentEl.createDiv({ cls: "myobs-lint__fix-bar" });
		const apply = bar.createEl("button", { text: "执行修复", cls: "mod-cta" });
		apply.type = "button";
		apply.addEventListener("click", () => void this.apply());
		const cancel = bar.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
	}

	private async apply(): Promise<void> {
		const kinds = [...this.chosen];
		if (!kinds.length) {
			new Notice("没有选中任何修复项");
			return;
		}
		const total = kinds.reduce(
			(n, k) => n + this.result.issues.filter((i) => i.rule === k).length,
			0,
		);
		if (total === 0) return;
		this.close();
		new Notice("正在修复…");
		const done = await this.plugin.applyFixes(kinds, this.result);
		new Notice(`修复完成：处理 ${done} 项（可「撤销上次修复」还原）`);
		this.onDone();
	}
}


class VaultLintView extends ItemView {
	private result: LintResult | null = null;
	private ruleFilter: string | null = null;
	private scanning = false;
	private error = "";

	constructor(leaf: WorkspaceLeaf, private plugin: VaultLintPlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_VAULT_LINT;
	}
	getDisplayText(): string {
		return "库巡检";
	}
	getIcon(): string {
		return "shield-check";
	}

	async onOpen(): Promise<void> {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-lint");

		const bar = contentEl.createDiv({ cls: "myobs-lint__bar" });
		bar.createEl("h2", { text: "库巡检" });
		const actions = bar.createDiv({ cls: "myobs-lint__actions" });
		const btn = actions.createEl("button", { text: this.scanning ? "扫描中…" : "开始扫描", cls: "mod-cta" });
		btn.type = "button";
		btn.disabled = this.scanning;
		btn.addEventListener("click", () => void this.scan());
		const rep = actions.createEl("button", { text: "导出报告" });
		rep.type = "button";
		rep.addEventListener("click", () => void this.plugin.writeReport());
		const fix = actions.createEl("button", { text: "修复…" });
		fix.type = "button";
		fix.disabled = !this.result;
		fix.addEventListener("click", () => {
			if (this.result) new FixModal(this.app, this.plugin, this.result, () => void this.scan()).open();
		});
		const undo = actions.createEl("button", { text: "撤销上次修复" });
		undo.type = "button";
		undo.addEventListener("click", () => {
			void this.plugin.undoLastFix().then((r) => {
				if (!r) {
					new Notice("没有可撤销的修复记录");
					return;
				}
				new Notice(`已撤销：放回 ${r.restored} 个文件，删除 ${r.removed} 个补建笔记`);
				void this.scan();
			});
		});
		const set = actions.createEl("button", { text: "设置" });
		set.type = "button";
		set.addEventListener("click", () => this.renderSettings(contentEl));

		if (this.error) contentEl.createDiv({ cls: "myobs-lint__error", text: this.error });
		if (!this.result) {
			contentEl.createDiv({
				cls: "myobs-lint__empty",
				text: this.scanning ? "正在读取全库…" : "点「开始扫描」跑一遍规则：断链 / 重名 / 空笔记 / 陈旧 / 缺字段 / 标签写法 / 孤立附件。",
			});
			return;
		}

		const r = this.result;
		const sum = contentEl.createDiv({ cls: "myobs-lint__summary" });
		sum.createSpan({ text: `笔记 ${r.scannedNotes} · 附件 ${r.scannedAttachments}` });
		sum.createSpan({ text: `问题 ${r.issues.length}` });
		const chips = contentEl.createDiv({ cls: "myobs-lint__chips" });
		const chip = (label: string, count: number, value: string | null) => {
			const b = chips.createEl("button", {
				text: `${label} ${count}`,
				cls: "myobs-lint__chip" + (this.ruleFilter === value ? " is-active" : ""),
			});
			b.type = "button";
			b.addEventListener("click", () => {
				this.ruleFilter = this.ruleFilter === value ? null : value;
				this.render();
			});
		};
		chip("全部", r.issues.length, null);
		for (const rule of RULE_ORDER) chip(RULE_LABELS[rule], r.counts[rule], rule);

		const list = contentEl.createDiv({ cls: "myobs-lint__list" });
		const issues: LintIssue[] = this.ruleFilter
			? r.issues.filter((i) => i.rule === this.ruleFilter)
			: r.issues;
		if (!issues.length) {
			list.createDiv({ cls: "myobs-lint__empty", text: "这一类没有问题。" });
			return;
		}
		for (const issue of issues.slice(0, 500)) {
			const row = list.createDiv({ cls: "myobs-lint__row" });
			const tag = row.createSpan({ cls: "myobs-lint__tag", text: RULE_LABELS[issue.rule] });
			tag.dataset.rule = issue.rule;
			const path = row.createEl("a", { cls: "myobs-lint__path", text: issue.path });
			path.addEventListener("click", (ev) => {
				ev.preventDefault();
				const file = this.app.vault.getAbstractFileByPath(issue.path);
				if (file instanceof TFile) void this.app.workspace.getLeaf("tab").openFile(file);
			});
			row.createSpan({ cls: "myobs-lint__detail", text: issue.detail });
		}
		if (issues.length > 500) {
			list.createDiv({ cls: "myobs-lint__more", text: `只显示前 500 条（共 ${issues.length} 条），完整清单见「导出报告」` });
		}
	}

	private renderSettings(host: HTMLElement): void {
		const panel = host.createDiv({ cls: "myobs-lint__settings" });
		panel.createEl("h3", { text: "扫描设置" });
		const row1 = panel.createDiv({ cls: "myobs-lint__setting" });
		row1.createSpan({ text: "陈旧阈值（天）" });
		const days = row1.createEl("input", { type: "number" });
		days.value = String(this.plugin.settings.staleDays);
		days.addEventListener("change", () => {
			const n = Number(days.value);
			if (Number.isFinite(n) && n > 0) {
				this.plugin.settings.staleDays = Math.round(n);
				void this.plugin.saveSettings();
			}
		});
		const row2 = panel.createDiv({ cls: "myobs-lint__setting" });
		row2.createSpan({ text: "必需 frontmatter 字段（逗号分隔，空=不检查）" });
		const keys = row2.createEl("input", { type: "text" });
		keys.value = this.plugin.settings.requiredKeys.join(", ");
		keys.addEventListener("change", () => {
			this.plugin.settings.requiredKeys = keys.value
				.split(",")
				.map((k) => k.trim())
				.filter(Boolean);
			void this.plugin.saveSettings();
		});
		const row3 = panel.createDiv({ cls: "myobs-lint__setting" });
		row3.createSpan({ text: "单次最多扫描笔记数" });
		const cap = row3.createEl("input", { type: "number" });
		cap.value = String(this.plugin.settings.maxNotes);
		cap.addEventListener("change", () => {
			const n = Number(cap.value);
			if (Number.isFinite(n) && n > 0) {
				this.plugin.settings.maxNotes = Math.round(n);
				void this.plugin.saveSettings();
			}
		});
	}

	private async scan(): Promise<void> {
		if (this.scanning) return;
		this.scanning = true;
		this.error = "";
		this.render();
		try {
			this.result = await this.plugin.scan();
		} catch (e) {
			this.error = `扫描失败：${(e as Error).message}`;
		} finally {
			this.scanning = false;
			this.render();
		}
	}
}
