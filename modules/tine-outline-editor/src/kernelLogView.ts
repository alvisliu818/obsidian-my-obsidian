/**
 * Tine 内核日志流页面。
 *
 * 两路来源合并成一条时间线：
 * - `kernel`：内核主动事件（PageHost 的 page-mail、图/开库事件）走 SSE，实时到达；
 * - `log`：插件自己写的 `kernel-selftest.log`（启动、开库、暖机、链接文件…），
 *   页面按 4 秒轮询追加新行。
 *
 * 只显示，不改内核行为；暂停后不再追加（已经收到的不丢）。
 */
import { ItemView, type WorkspaceLeaf } from "obsidian";
import { onKernelEvent } from "./kernelRegistry";
import type TineOutlinePlugin from "./main";

export const VIEW_TYPE_TINE_KERNEL_LOG = "tine-kernel-log-view";

interface LogRow {
	at: string;
	channel: "kernel" | "log";
	text: string;
}

const MAX_ROWS = 800;

export class TineKernelLogView extends ItemView {
	private readonly plugin: TineOutlinePlugin;
	private rows: LogRow[] = [];
	private paused = false;
	private closed = false;
	private unsubscribe: (() => void) | null = null;
	private timer: number | null = null;
	private seenLogLines = 0;
	private listEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private pauseButton: HTMLButtonElement | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: TineOutlinePlugin) {
		super(leaf);
		this.plugin = plugin;
		this.navigation = false;
	}

	getViewType(): string {
		return VIEW_TYPE_TINE_KERNEL_LOG;
	}

	getDisplayText(): string {
		return "Tine 内核日志流";
	}

	getIcon(): string {
		return "activity";
	}

	async onOpen(): Promise<void> {
		this.closed = false;
		this.rows = [];
		this.seenLogLines = 0;
		const root = this.contentEl;
		root.empty();
		root.addClass("tine-klog");

		const head = root.createDiv({ cls: "tine-klog-head" });
		head.createDiv({ cls: "tine-klog-title", text: "Tine 内核日志流" });
		this.statusEl = head.createDiv({ cls: "tine-klog-status", text: "内核未启动" });
		const actions = head.createDiv({ cls: "tine-klog-actions" });

		this.pauseButton = actions.createEl("button", { text: "暂停" });
		this.pauseButton.addEventListener("click", () => this.togglePause());

		const clear = actions.createEl("button", { text: "清空显示" });
		clear.addEventListener("click", () => {
			this.rows = [];
			this.listEl?.empty();
		});

		const openFile = actions.createEl("button", { text: "打开日志文件" });
		openFile.addEventListener("click", () => this.openLogFile());

		const refresh = actions.createEl("button", { text: "刷新" });
		refresh.addEventListener("click", () => this.pullLogTail(true));

		this.listEl = root.createDiv({ cls: "tine-klog-list" });

		this.unsubscribe = onKernelEvent((event) => {
			this.append({
				at: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
				channel: "kernel",
				text: this.describeEvent(event),
			});
		});
		this.pullLogTail(true);
		this.timer = window.setInterval(() => this.pullLogTail(false), 4000);
		this.updateStatus();
	}

	async onClose(): Promise<void> {
		this.closed = true;
		this.unsubscribe?.();
		this.unsubscribe = null;
		if (this.timer !== null) {
			window.clearInterval(this.timer);
			this.timer = null;
		}
	}

	private describeEvent(event: Record<string, unknown>): string {
		try {
			const text = JSON.stringify(event);
			return text.length > 400 ? `${text.slice(0, 400)}…` : text;
		} catch {
			return String(event);
		}
	}

	private togglePause(): void {
		this.paused = !this.paused;
		if (this.pauseButton) this.pauseButton.textContent = this.paused ? "继续" : "暂停";
		this.updateStatus();
	}

	private updateStatus(): void {
		if (!this.statusEl) return;
		const running = this.plugin.kernelRunning();
		const state = running ? "内核运行中" : "内核未启动";
		this.statusEl.setText(this.paused ? `${state} · 已暂停` : state);
		this.statusEl.toggleClass("is-paused", this.paused);
		this.statusEl.toggleClass("is-running", running);
	}

	private openLogFile(): void {
		const path = this.plugin.kernelLogPath();
		try {
			const req = (window as unknown as { require?: (id: string) => unknown }).require;
			if (typeof req !== "function") throw new Error("no node");
			const shell = (req("electron") as { shell?: { openPath?: (target: string) => void } } | null)?.shell;
			if (!shell?.openPath) throw new Error("no shell");
			shell.openPath(path);
		} catch {
			this.append({
				at: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
				channel: "log",
				text: `无法打开日志文件：${path}`,
			});
		}
	}

	private pullLogTail(force: boolean): void {
		if (this.closed) return;
		if (this.paused && !force) return;
		let lines: string[] = [];
		try {
			lines = this.plugin.readKernelLogTail(400);
		} catch {
			return;
		}
		if (!lines.length) return;
		// 首轮显示尾部；之后只追加新行，避免整个列表反复重建。
		const fresh = this.seenLogLines === 0 ? lines.slice(-120) : lines.slice(this.seenLogLines);
		this.seenLogLines = lines.length;
		for (const line of fresh) {
			const split = /^(\S+)\s(.*)$/.exec(line);
			const raw = split ? split[1] : "";
			const body = split ? split[2] : line;
			const at = /^\d{4}-\d{2}-\d{2}T/.test(raw)
				? new Date(raw).toLocaleTimeString("zh-CN", { hour12: false })
				: raw || "";
			this.append({ at, channel: "log", text: body });
		}
		this.updateStatus();
	}

	private append(row: LogRow): void {
		this.rows.push(row);
		if (this.rows.length > MAX_ROWS) this.rows.splice(0, this.rows.length - MAX_ROWS);
		const list = this.listEl;
		if (!list) return;
		const nearBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 40;
		const line = list.createDiv({ cls: `tine-klog-row is-${row.channel}` });
		line.createSpan({ cls: "tine-klog-time", text: row.at || "—" });
		line.createSpan({ cls: "tine-klog-text", text: row.text });
		while (list.childElementCount > MAX_ROWS) list.firstElementChild?.remove();
		if (nearBottom) list.scrollTop = list.scrollHeight;
	}
}