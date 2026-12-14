/**
 * 块链接文件位置面板：把「哪些笔记登记了 .tinelink、每条还在不在」列成表。
 *
 * 检查逻辑和打开链接文件时用的是同一份 `blockLinkFiles`：属性里的位置在库内
 * 就查库、是库外绝对路径就查磁盘，查不了标「无法检查」，不误报失效。
 */
import { Modal, Notice, TFile, normalizePath } from "obsidian";
import type { App } from "obsidian";
import type TineOutlinePlugin from "./main";
import {
	collectBlockLinkRows,
	linkBaseName,
	linkDirName,
	removeBlockLinkAt,
	revealVaultPath,
	type BlockLinkRow,
	type LinkLocationState,
} from "./blockLinkFiles";

type Filter = "all" | "missing" | "ok";

const FILTERS: { key: Filter; label: string }[] = [
	{ key: "all", label: "全部" },
	{ key: "missing", label: "仅失效" },
	{ key: "ok", label: "仅正常" },
];

function shortPageTitle(pagePath: string): string {
	const base = String(pagePath ?? "").split("/").pop() || pagePath;
	return base.replace(/\.(md|markdown)$/i, "");
}

function pageFolder(pagePath: string): string {
	const parts = String(pagePath ?? "").split("/");
	parts.pop();
	return parts.join("/") || "库根";
}

export class BlockLinkFilesModal extends Modal {
	private readonly plugin: TineOutlinePlugin;
	private rows: BlockLinkRow[] = [];
	private filter: Filter = "all";
	private keyword = "";
	private readonly expanded = new Set<string>();
	private scanning = false;
	private listEl!: HTMLElement;
	private statsEl!: HTMLElement;
	private filtersEl!: HTMLElement;
	private searchEl!: HTMLInputElement;
	private rescanBtn!: HTMLButtonElement;

	constructor(app: App, plugin: TineOutlinePlugin) {
		super(app);
		this.plugin = plugin;
	}

	onOpen(): void {
		this.modalEl.addClass("tine-bl-modal");
		this.setTitle("块链接文件位置");
		this.contentEl.empty();
		this.contentEl.addClass("tine-bl-content");

		const head = this.contentEl.createDiv({ cls: "tine-bl-head" });
		this.statsEl = head.createDiv({ cls: "tine-bl-stats", text: "正在扫描…" });
		const headActions = head.createDiv({ cls: "tine-bl-head-actions" });
		this.rescanBtn = headActions.createEl("button", { cls: "mod-cta", text: "重新扫描" });
		this.rescanBtn.addEventListener("click", () => void this.scan());
		const closeBtn = headActions.createEl("button", { text: "关闭" });
		closeBtn.addEventListener("click", () => this.close());

		const toolbar = this.contentEl.createDiv({ cls: "tine-bl-toolbar" });
		this.filtersEl = toolbar.createDiv({ cls: "tine-bl-filters" });
		for (const entry of FILTERS) {
			const button = this.filtersEl.createEl("button", {
				text: entry.label,
				cls: entry.key === this.filter ? "is-active" : "",
			});
			button.dataset.filter = entry.key;
			button.addEventListener("click", () => {
				if (this.filter === entry.key) return;
				this.filter = entry.key;
				for (const el of Array.from(this.filtersEl.querySelectorAll<HTMLElement>("[data-filter]"))) {
					el.toggleClass("is-active", el.dataset.filter === this.filter);
				}
				this.render();
			});
		}
		this.searchEl = toolbar.createEl("input", {
			cls: "tine-bl-search",
			attr: { type: "text", placeholder: "按笔记名、路径筛选…" },
		});
		this.searchEl.addEventListener("input", () => {
			this.keyword = this.searchEl.value;
			this.render();
		});

		this.listEl = this.contentEl.createDiv({ cls: "tine-bl-list" });
		void this.scan();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async scan(): Promise<void> {
		if (this.scanning) return;
		this.scanning = true;
		this.rescanBtn.disabled = true;
		this.listEl.empty();
		this.listEl.createDiv({ cls: "tine-bl-empty", text: "正在扫描全库属性并检查链接文件…" });
		try {
			this.rows = collectBlockLinkRows(this.app);
			this.render();
		} catch (error) {
			this.listEl.empty();
			this.listEl.createDiv({
				cls: "tine-bl-empty",
				text: `扫描失败：${(error as Error)?.message ?? String(error)}`,
			});
		} finally {
			this.scanning = false;
			this.rescanBtn.disabled = false;
		}
	}

	private matches(row: BlockLinkRow): boolean {
		if (this.filter === "missing" && row.missing === 0) return false;
		if (this.filter === "ok" && row.missing > 0) return false;
		const keyword = this.keyword.trim().toLowerCase();
		if (!keyword) return true;
		if (row.pagePath.toLowerCase().includes(keyword)) return true;
		return row.items.some((item) => item.locator.toLowerCase().includes(keyword));
	}

	private render(): void {
		const rows = this.rows.filter((row) => this.matches(row));
		const totalLinks = this.rows.reduce((sum, row) => sum + row.items.length, 0);
		const missingLinks = this.rows.reduce((sum, row) => sum + row.missing, 0);
		const badPages = this.rows.filter((row) => row.missing > 0).length;
		this.statsEl.setText(
			this.rows.length
				? `共 ${this.rows.length} 篇笔记 · ${totalLinks} 条链接文件 · ${
						missingLinks ? `${missingLinks} 条失效（${badPages} 篇）` : "全部存在"
					}`
				: "还没有任何笔记登记过块链接文件",
		);
		this.listEl.empty();
		if (!rows.length) {
			this.listEl.createDiv({
				cls: "tine-bl-empty",
				text: this.rows.length ? "当前筛选下没有匹配项" : "用命令「Tine：为当前页生成块链接文件」生成一个试试",
			});
			return;
		}
		for (const row of rows) this.renderRow(row);
	}

	private renderRow(row: BlockLinkRow): void {
		const expanded = this.expanded.has(row.pagePath);
		const wrap = this.listEl.createDiv({
			cls: `tine-bl-row${expanded ? " is-expanded" : ""}${row.missing ? " is-bad" : ""}`,
		});

		const main = wrap.createDiv({ cls: "tine-bl-main" });
		const titleLine = main.createDiv({ cls: "tine-bl-title" });
		titleLine.createSpan({ cls: "tine-bl-caret", text: expanded ? "▾" : "▸" });
		titleLine.createSpan({ text: shortPageTitle(row.pagePath) });
		main.createDiv({
			cls: "tine-bl-meta",
			text: `${pageFolder(row.pagePath)} · ${row.items.length} 条链接`,
		});

		const state = row.missing === 0
			? { key: "ok", text: "全部存在" }
			: { key: "bad", text: `${row.missing}/${row.items.length} 失效` };
		wrap.createDiv({ cls: `tine-bl-state is-${state.key}`, text: state.text });
		wrap.createDiv({ cls: "tine-bl-time", text: row.updated || "—" });

		const ops = wrap.createDiv({ cls: "tine-bl-ops" });
		const openBtn = ops.createEl("button", { text: "打开笔记" });
		openBtn.addEventListener("click", (event) => {
			event.stopPropagation();
			void this.openPage(row);
		});
		const copyBtn = ops.createEl("button", { text: "复制路径" });
		copyBtn.addEventListener("click", (event) => {
			event.stopPropagation();
			void this.copyPaths(row);
		});

		wrap.addEventListener("click", (event) => {
			if ((event.target as HTMLElement).closest(".tine-bl-ops")) return;
			if (this.expanded.has(row.pagePath)) this.expanded.delete(row.pagePath);
			else this.expanded.add(row.pagePath);
			this.render();
		});

		if (!expanded) return;
		const detail = this.listEl.createDiv({ cls: "tine-bl-detail" });
		for (const item of row.items) {
			const line = detail.createDiv({
				cls: `tine-bl-link${item.state === "missing" ? " is-bad" : ""}`,
			});
			line.title = item.state === "missing"
				? `${item.locator}\n链接文件已不存在`
				: item.state === "unknown"
					? `${item.locator}\n这台设备上无法检查（库外路径）`
					: `${item.locator}\n点击在资源管理器中定位`;
			line.createSpan({ cls: "tine-bl-dot" }).dataset.state = item.state;
			line.createSpan({ cls: "tine-bl-link-name", text: linkBaseName(item.locator) });
			line.createSpan({ cls: "tine-bl-link-dir", text: linkDirName(item.locator) || "库根" });
			if (item.state === "missing") {
				line.createSpan({ cls: "tine-bl-badge", text: "文件不存在" });
			} else if (item.state === "unknown") {
				line.createSpan({ cls: "tine-bl-badge is-unknown", text: "无法检查" });
			}
			const linkOps = line.createDiv({ cls: "tine-bl-link-ops" });
			const revealBtn = linkOps.createEl("button", { text: "定位" });
			revealBtn.addEventListener("click", (event) => {
				event.stopPropagation();
				this.reveal(item.locator, item.state);
			});
			const removeBtn = linkOps.createEl("button", { text: "移除记录" });
			removeBtn.addEventListener("click", (event) => {
				event.stopPropagation();
				void this.remove(row.pagePath, item.locator);
			});
			line.addEventListener("click", () => this.reveal(item.locator, item.state));
		}
	}

	private async openPage(row: BlockLinkRow): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(row.pagePath));
		if (!(file instanceof TFile)) {
			new Notice(`笔记已不存在：${row.pagePath}`, 5000);
			return;
		}
		await this.plugin.openFile(file);
	}

	private async copyPaths(row: BlockLinkRow): Promise<void> {
		try {
			await navigator.clipboard.writeText(row.items.map((item) => item.locator).join("\n"));
			new Notice(`已复制 ${row.items.length} 条链接路径`, 2500);
		} catch {
			new Notice("复制失败", 3000);
		}
	}

	private reveal(locator: string, state: LinkLocationState): void {
		if (state === "unknown") {
			new Notice(`库外路径，只能在桌面端定位：${locator}`, 5000);
			return;
		}
		if (state === "missing") {
			new Notice(`链接文件已不存在：${locator}`, 6000);
			const dir = linkDirName(locator);
			if (dir && !revealVaultPath(this.app, dir)) {
				new Notice("所在目录也已经不在了", 4000);
			}
			return;
		}
		if (!revealVaultPath(this.app, locator)) {
			new Notice("这台设备打不开资源管理器（移动端）", 4000);
		}
	}

	private async remove(pagePath: string, locator: string): Promise<void> {
		try {
			const removed = await removeBlockLinkAt(this.app, pagePath, locator);
			if (!removed) {
				new Notice("属性里已经没有这条记录了", 3000);
			} else {
				new Notice(`已从属性里移除：${linkBaseName(locator)}`, 3000);
				await this.plugin.adoptBlockLinkProps(pagePath);
			}
			this.rows = collectBlockLinkRows(this.app);
			this.render();
		} catch (error) {
			new Notice(`移除失败：${(error as Error)?.message ?? String(error)}`, 5000);
		}
	}
}