/**
 * Obsidian 消息（2026-12-04）。
 *
 * 通过 MutationObserver 监听 Obsidian 的 Notice 弹窗 DOM，把插件提示、错误、
 * 同步状态、任务提醒等消息落到本模块数据片，并在独立面板里按日期查看。
 *
 * 为什么不直接包 Notice 构造函数：各模块在 import 时已经拿到 obsidian 的
 * Notice 引用，后改全局无法拦截；监听 body 下的 `.notice` 节点对内置与第三方
 * 模块都有效，也不依赖它们的实现。
 */
import { Plugin, type WorkspaceLeaf } from "obsidian";
import {
	addMessage,
	clearMessages,
	DEFAULT_MESSAGES_DATA,
	MESSAGES_VIEW_TYPE,
	markAllRead,
	markRead,
	removeMessage,
	sanitizeMessagesData,
	unreadCount,
	type MessageEntry,
	type ObsidianMessagesData,
	type ObsidianMessagesSettings,
} from "./model";
import { ObsidianMessagesView } from "./views/messagesView";
import { ObsidianMessagesSettingTab } from "./ui/settingsTab";

export default class ObsidianMessagesPlugin extends Plugin {
	data: ObsidianMessagesData = DEFAULT_MESSAGES_DATA;

	private observer: MutationObserver | null = null;
	private seen = new WeakSet<Element>();
	private saveTimer: number | null = null;
	private listeners = new Set<() => void>();

	async onload(): Promise<void> {
		this.data = sanitizeMessagesData(await this.loadData());
		this.addSettingTab(new ObsidianMessagesSettingTab(this.app, this));
		this.registerView(MESSAGES_VIEW_TYPE, (leaf) => new ObsidianMessagesView(leaf, this));
		this.startObserver();

		this.addRibbonIcon("message-square", "Obsidian 消息", () => void this.open());
		this.addCommand({
			id: "open-obsidian-messages",
			name: "打开 Obsidian 消息",
			callback: () => void this.open(),
		});
	}

	async onunload(): Promise<void> {
		this.observer?.disconnect();
		this.observer = null;
		this.listeners.clear();
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		await this.saveData(this.data);
	}

	get entries(): MessageEntry[] {
		return this.data.entries;
	}

	get messageSettings(): ObsidianMessagesSettings {
		return this.data.settings;
	}

	unreadCount(): number {
		return unreadCount(this.data);
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** 公开给其他模块的入口；当前主要由 Notice DOM 观察器调用。 */
	record(text: string): void {
		if (!addMessage(this.data, text)) return;
		this.changed();
	}

	markRead(id: string): void {
		if (markRead(this.data, id)) this.changed();
	}

	markAllRead(): void {
		if (markAllRead(this.data)) this.changed();
	}

	removeMessage(id: string): void {
		if (removeMessage(this.data, id)) this.changed();
	}

	clearMessages(): void {
		if (clearMessages(this.data)) this.changed();
	}

	trimToLimit(): void {
		const max = this.data.settings.maxEntries;
		if (this.data.entries.length > max) {
			this.data.entries.length = max;
			this.changed();
		}
	}

	scheduleSave(): void {
		if (this.saveTimer !== null) return;
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.saveData(this.data);
		}, 350);
	}

	async open(): Promise<void> {
		const leaf: WorkspaceLeaf =
			this.app.workspace.getLeavesOfType(MESSAGES_VIEW_TYPE)[0] ??
			this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: MESSAGES_VIEW_TYPE, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	private changed(): void {
		this.scheduleSave();
		for (const listener of this.listeners) listener();
	}

	private startObserver(): void {
		if (this.observer || typeof document === "undefined" || !document.body) return;
		const root = document.body;
		this.observer = new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) this.captureNode(node);
			}
		});
		this.observer.observe(root, { childList: true, subtree: true });
		for (const el of root.querySelectorAll(".notice")) {
			if (el instanceof HTMLElement) this.captureNotice(el);
		}
	}

	private captureNode(node: Node): void {
		if (!(node instanceof HTMLElement)) return;
		if (node.classList.contains("notice")) {
			this.captureNotice(node);
			return;
		}
		for (const el of node.querySelectorAll(".notice")) {
			if (el instanceof HTMLElement) this.captureNotice(el);
		}
	}

	private captureNotice(el: HTMLElement): void {
		if (this.seen.has(el)) return;
		this.seen.add(el);
		// Notice 构造后通常会立刻填充 .notice-message；延后一拍读取，避免空文本。
		window.setTimeout(() => {
			const messageEl = el.querySelector(".notice-message") ?? el;
			const text = (messageEl.textContent ?? "").replace(/\s+/g, " ").trim();
			// 空壳 Notice 或只剩关闭按钮时不记。
			if (text && text !== "×") this.record(text);
		}, 0);
	}
}
