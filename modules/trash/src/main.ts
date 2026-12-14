/**
 * 回收站（2026-12-04）。
 *
 * 巡检修复和冲突合并都把文件移进 `_trash/<来源>/<时间>/`，但之前只能去资源
 * 管理器里翻。这里把归档列出来：看占用、预览、还原到原路径、删除，以及按
 * 保留天数清理。清单格式与 vault-lint 的 `undo.json` 一致，所以旧归档也能识别
 * （没有清单的只能预览/删除，不能自动还原）。
 */
import { ItemView, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import {
	isExpired,
	parseManifest,
	parseStamp,
	sourceLabel,
	summarizeManifest,
	type UndoManifest,
} from "./trashModel";

export const VIEW_TRASH = "myobsidian-trash";

const ROOT = "_trash";

interface TrashData {
	retentionDays: number;
}

interface TrashEntry {
	dir: string;
	source: string;
	stamp: string;
	at: number;
	manifest: UndoManifest | null;
	files: string[];
	payloadFiles: string[];
	bytes: number;
	restored: boolean;
	restorable: boolean;
}

function formatBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function formatTime(at: number): string {
	if (!at) return "时间未知";
	const d = new Date(at);
	const pad = (v: number) => String(v).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default class TrashPlugin extends Plugin {
	data: TrashData = { retentionDays: 30 };

	async onload(): Promise<void> {
		const raw = (await this.loadData()) as Partial<TrashData> | null;
		const days = Number(raw?.retentionDays);
		this.data.retentionDays = Number.isFinite(days) && days > 0 ? Math.min(3650, Math.round(days)) : 30;

		this.registerView(VIEW_TRASH, (leaf) => new TrashView(leaf, this));
		this.addRibbonIcon("trash-2", "回收站", () => void this.open());
		this.addCommand({ id: "open-trash", name: "打开回收站", callback: () => void this.open() });
	}

	async save(): Promise<void> {
		await this.saveData(this.data);
	}

	private async open(): Promise<void> {
		const leaf = this.app.workspace.getLeavesOfType(VIEW_TRASH)[0] ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TRASH, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	private async listFiles(dir: string): Promise<string[]> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(dir))) return [];
		let listing: { files: string[]; folders: string[] };
		try {
			listing = await adapter.list(dir);
		} catch {
			return [];
		}
		const out = [...listing.files];
		for (const sub of listing.folders) out.push(...(await this.listFiles(sub)));
		return out;
	}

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
					/* 并发/已存在 */
				}
			}
		}
	}

	async scan(): Promise<TrashEntry[]> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(ROOT))) return [];
		let sources: string[] = [];
		try {
			sources = (await adapter.list(ROOT)).folders ?? [];
		} catch {
			return [];
		}
		const out: TrashEntry[] = [];
		for (const source of sources) {
			let dirs: string[] = [];
			try {
				dirs = (await adapter.list(source)).folders ?? [];
			} catch {
				continue;
			}
			for (const dir of dirs) {
				const stamp = dir.split("/").pop() ?? dir;
				const files = await this.listFiles(dir);
				const payloadFiles = files.filter((f) => {
					const name = f.split("/").pop() ?? f;
					return name !== "undo.json" && name !== "undo.done.json";
				});
				let bytes = 0;
				for (const f of files) {
					try {
						const st = await adapter.stat(f);
						bytes += st?.size ?? 0;
					} catch {
						/* 文件刚好被清理 */
					}
				}
				let manifest: UndoManifest | null = null;
				const manifestPath = `${dir}/undo.json`;
				if (await adapter.exists(manifestPath)) {
					try {
						manifest = parseManifest(JSON.parse(await adapter.read(manifestPath)));
					} catch {
						manifest = null;
					}
				}
				const restored = await adapter.exists(`${dir}/undo.done.json`);
				const summary = summarizeManifest(manifest);
				const at = summary.at ?? parseStamp(stamp) ?? 0;
				out.push({
					dir,
					source: source.split("/").pop() ?? source,
					stamp,
					at,
					manifest,
					files,
					payloadFiles,
					bytes,
					restored,
					restorable: !restored && !!manifest && summary.moves + summary.created > 0,
				});
			}
		}
		return out.sort((a, b) => b.at - a.at || b.dir.localeCompare(a.dir));
	}

	async restore(entry: TrashEntry): Promise<{ restored: number; removed: number; skipped: number } | null> {
		if (!entry.manifest) return null;
		const adapter = this.app.vault.adapter;
		const summary = summarizeManifest(entry.manifest);
		let restored = 0;
		let removed = 0;
		let skipped = 0;
		for (const move of entry.manifest.moves ?? []) {
			if (/^([A-Za-z]:[\\/]|\/)/.test(move.from)) {
				// 库外文件（局域网同步的库外共享根）：按绝对路径原路搬回。
				try {
					const fs = await import("node:fs");
					const path = await import("node:path");
					const adapterAny = adapter as unknown as { getBasePath?: () => string; basePath?: string };
					const base = adapterAny.getBasePath?.() ?? adapterAny.basePath ?? "";
					const source = path.join(base, move.to);
					if (!fs.existsSync(source)) {
						skipped++;
						continue;
					}
					if (fs.existsSync(move.from)) {
						skipped++;
						continue;
					}
					fs.mkdirSync(path.dirname(move.from), { recursive: true });
					fs.renameSync(source, move.from);
					restored++;
				} catch (e) {
					console.warn("[trash] restore external failed", move.from, e);
					skipped++;
				}
				continue;
			}
			if (!(await adapter.exists(move.to))) {
				skipped++;
				continue;
			}
			if (await adapter.exists(move.from)) {
				// 不覆盖用户后来新建的同名文件
				skipped++;
				continue;
			}
			const slash = move.from.lastIndexOf("/");
			if (slash > 0) await this.mkdirp(move.from.slice(0, slash));
			try {
				await adapter.rename(move.to, move.from);
				restored++;
			} catch (e) {
				console.warn("[trash] restore failed", move.from, e);
				skipped++;
			}
		}
		for (const path of entry.manifest.created ?? []) {
			const f = this.app.vault.getAbstractFileByPath(path);
			if (f instanceof TFile) {
				try {
					await this.app.vault.delete(f, true);
					removed++;
				} catch (e) {
					console.warn("[trash] delete created failed", path, e);
					skipped++;
				}
			}
		}
		// 只有全部处理成功才收尾；有跳过时保留清单，用户处理冲突后可再点还原。
		if (summary.moves + summary.created > 0 && skipped === 0) {
			await adapter.rename(`${entry.dir}/undo.json`, `${entry.dir}/undo.done.json`).catch(() => {});
		}
		return { restored, removed, skipped };
	}

	async purge(entry: TrashEntry): Promise<boolean> {
		try {
			await this.app.vault.adapter.rmdir(entry.dir, true);
			return true;
		} catch (e) {
			console.warn("[trash] purge failed", entry.dir, e);
			return false;
		}
	}
}

// ---------------------------------------------------------------- 视图

class TrashView extends ItemView {
	private entries: TrashEntry[] = [];
	private loading = false;
	private error = "";

	constructor(leaf: WorkspaceLeaf, private plugin: TrashPlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TRASH;
	}
	getDisplayText(): string {
		return "回收站";
	}
	getIcon(): string {
		return "trash-2";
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
			this.entries = await this.plugin.scan();
		} catch (e) {
			this.error = `扫描回收站失败：${(e as Error).message}`;
		} finally {
			this.loading = false;
			this.render();
		}
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-trash");

		const totalBytes = this.entries.reduce((n, e) => n + e.bytes, 0);
		const bar = contentEl.createDiv({ cls: "myobs-trash__bar" });
		bar.createEl("h2", { text: "回收站" });
		const stats = bar.createDiv({ cls: "myobs-trash__stats" });
		stats.createSpan({ text: `${this.entries.length} 个归档` });
		stats.createSpan({ text: formatBytes(totalBytes) });
		const actions = bar.createDiv({ cls: "myobs-trash__actions" });
		const add = (label: string, cb: () => void, cta = false) => {
			const b = actions.createEl("button", { text: label, cls: cta ? "mod-cta" : "" });
			b.type = "button";
			b.addEventListener("click", cb);
		};
		add("刷新", () => void this.refresh());
		const keepWrap = actions.createDiv({ cls: "myobs-trash__keep" });
		keepWrap.createSpan({ text: "保留" });
		const keep = keepWrap.createEl("input", { type: "number" });
		keep.value = String(this.plugin.data.retentionDays);
		keep.min = "1";
		keep.max = "3650";
		keep.addEventListener("change", () => {
			const n = Math.round(Number(keep.value));
			this.plugin.data.retentionDays = Number.isFinite(n) && n > 0 ? Math.min(3650, n) : 30;
			keep.value = String(this.plugin.data.retentionDays);
			void this.plugin.save();
		});
		keepWrap.createSpan({ text: "天" });
		add("清理过期", () => void this.purgeExpired());

		if (this.error) contentEl.createDiv({ cls: "myobs-trash__error", text: this.error });
		if (this.loading) {
			contentEl.createDiv({ cls: "myobs-trash__empty", text: "正在扫描回收站…" });
			return;
		}
		if (!this.entries.length) {
			contentEl.createDiv({ cls: "myobs-trash__empty", text: "回收站是空的。" });
			return;
		}

		const list = contentEl.createDiv({ cls: "myobs-trash__list" });
		for (const e of this.entries) {
			const row = list.createDiv({ cls: "myobs-trash__row" + (e.restored ? " is-done" : "") });
			const main = row.createDiv({ cls: "myobs-trash__body" });
			const head = main.createDiv({ cls: "myobs-trash__head" });
			head.createSpan({ cls: `myobs-trash__badge is-${e.source}`, text: sourceLabel(e.source) });
			head.createSpan({ cls: "myobs-trash__time", text: formatTime(e.at) });
			head.createSpan({
				cls: "myobs-trash__meta",
				text: `${e.payloadFiles.length} 个文件 · ${formatBytes(e.bytes)}`,
			});
			main.createDiv({ cls: "myobs-trash__path", text: e.dir });
			const note = e.restored
				? "已还原"
				: !e.manifest
					? "旧归档，没有清单（只能预览或删除）"
					: `${summarizeManifest(e.manifest).moves} 项移动 · ${summarizeManifest(e.manifest).created} 项补建`;
			main.createDiv({ cls: "myobs-trash__note", text: note });
			const ops = row.createDiv({ cls: "myobs-trash__ops" });
			const preview = ops.createEl("button", { text: "预览" });
			preview.type = "button";
			preview.disabled = e.payloadFiles.length === 0;
			preview.addEventListener("click", () => void this.preview(e));
			const restore = ops.createEl("button", { text: "还原" });
			restore.type = "button";
			restore.disabled = !e.restorable;
			restore.addEventListener("click", () => void this.restore(e));
			const del = ops.createEl("button", { text: "删除", cls: "mod-warning" });
			del.type = "button";
			del.addEventListener("click", () => void this.purge(e));
		}
	}

	private async preview(entry: TrashEntry): Promise<void> {
		const path = entry.payloadFiles[0];
		if (!path) return;
		const f = this.app.vault.getAbstractFileByPath(path);
		if (f instanceof TFile) await this.app.workspace.getLeaf("tab").openFile(f);
		else new Notice("文件已不存在");
	}

	private async restore(entry: TrashEntry): Promise<void> {
		if (typeof window.confirm === "function" && !window.confirm(`还原「${entry.dir}」中的文件？已存在的同名文件不会被覆盖。`)) return;
		const r = await this.plugin.restore(entry);
		if (!r) {
			new Notice("没有可用的还原清单");
			return;
		}
		new Notice(`已还原 ${r.restored} 个文件${r.removed ? `，删除 ${r.removed} 个补建笔记` : ""}${r.skipped ? `，跳过 ${r.skipped} 项` : ""}`);
		await this.refresh();
	}

	private async purge(entry: TrashEntry): Promise<void> {
		if (typeof window.confirm === "function" && !window.confirm(`永久删除「${entry.dir}」？此操作不可撤销。`)) return;
		const ok = await this.plugin.purge(entry);
		new Notice(ok ? "已删除归档" : "删除失败，详情见控制台");
		await this.refresh();
	}

	private async purgeExpired(): Promise<void> {
		const days = this.plugin.data.retentionDays;
		const targets = this.entries.filter((e) => isExpired(e.at, days));
		if (!targets.length) {
			new Notice(`没有超过 ${days} 天的归档`);
			return;
		}
		if (
			typeof window.confirm === "function" &&
			!window.confirm(`删除 ${targets.length} 个超过 ${days} 天的归档？此操作不可撤销。`)
		)
			return;
		let done = 0;
		for (const e of targets) if (await this.plugin.purge(e)) done++;
		new Notice(`已清理 ${done}/${targets.length} 个归档`);
		await this.refresh();
	}
}
